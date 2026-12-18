# Phase 3b handoff

Status: complete (2026-12-18)

Summary: Added config-fed predefined system metadata and collection scope.
`config.system.description` now competes in the documented precedence chain
(config -> root README first paragraph -> null), is redacted with the same
engine, and is capped with the same 280-character ellipsis logic as README
descriptions. Optional `config.include` globs form a repo-relative allowlist
applied at file-index time; `ignore` still wins and retains its ordered
negation semantics. Config validation rejects absolute paths and `..` path
segments in both `include` and `ignore` fail-fast as invalid config (exit 2).
The generated `init` config was left unchanged because it already loads with
the new optional fields.

Files added:

- `docs/handoffs/phase-3b.md` — this handoff.

Files changed:

- `src/config.ts` — added optional `system.description` (non-empty string),
  optional `include: string[]`, `ResolvedConfig.include` defaulting to `[]`,
  glob validation via `globPatternError` on both `include` and `ignore`, and
  no-config defaults including `include: []`.
- `src/util/glob.ts` — added `globPatternError(pattern)` validation helper and
  `isIncluded(path, patterns)` allowlist predicate; existing `matchesGlob` /
  `isIgnored` semantics unchanged.
- `src/detect/files.ts` — added `CreateFileIndexOptions.include` and filtered
  indexed paths with `isIncluded(...) && !isIgnored(...)` before `maxFiles`.
- `src/detect/docs.ts` — extracted exported `DESCRIPTION_LIMIT` and
  `formatDescription(text, redact)` helper; README extraction now uses it.
- `src/manifest/builder.ts` — config `system.description` takes precedence over
  README/hint descriptions and is formatted with `formatDescription` + real
  `redact`, so direct builder use matches CLI scans.
- `src/cli.ts` — passes `config.include` to `createFileIndex`.
- `tests/config.test.ts` — default `include` is empty; accepts
  `system.description`/`include`/ignore negation; rejects absolute and `..`
  patterns for both fields.
- `tests/files.test.ts` — include allowlist, ignore-over-include precedence, and
  empty-include behavior.
- `tests/builder.test.ts` — direct builder config description precedence,
  redaction, capping, and short-description passthrough.
- `tests/cli.test.ts` — generic directory with config `system.id`/`name`/
  `description`, no README, docs disabled; scoped include/ignore scan;
  invalid glob config exit 2.
- `docs/plan.md` — Phase 3b checkboxes checked; progress row set to
  `complete (2026-12-18)`.

Public interfaces:

- `ResolvedConfig.system: { id?: string; name?: string; description?: string }`.
- `ResolvedConfig.include: string[]` (always present after `loadConfig`,
  default `[]`).
- `CreateFileIndexOptions.include?: readonly string[]`.
- `globPatternError(pattern: string): string | null` and
  `isIncluded(path: string, patterns: readonly string[]): boolean` exported
  from `src/util/glob.ts`.
- `DESCRIPTION_LIMIT` (`280`) and
  `formatDescription(text: string, redact: (value: string) => string): string`
  exported from `src/detect/docs.ts`.
- `createDefaultConfig()` / `DefaultConfig` unchanged (still omits optional
  `system` and `include`).

Decisions:

- `system.description` precedence is resolved in the manifest builder: explicit
  config description -> system hints from the docs detector -> `null`. Applying
  the config value in the builder ensures it works with docs disabled and keeps
  CLI scans and direct builder tests identical.
- Config descriptions are redacted and capped through the same
  `formatDescription` helper as README-derived descriptions; README-specific
  Markdown stripping/paragraph selection is not applied to user-supplied text.
- `include` is applied at file-index time (after safe-path normalization and
  git existence filtering, before the `maxFiles` limit and before detector
  visibility). `ignore` is evaluated after include and therefore always wins.
- Glob validation strips one leading ignore negation (`!`) before checking
  patterns, normalizes backslashes, and rejects POSIX/Windows absolute paths
  and any `..` path segment. Valid `./`-prefixed patterns and existing ignore
  negation remain supported.
- Include evaluation is a pure allowlist: empty/omitted includes admit all
  paths; non-empty includes require at least one match. Existing ignore
  negation is unchanged; include has no `!` semantics.
- Existing glob segment semantics are preserved: patterns without `/` match any
  path segment at any depth (so `package.json` includes nested package manifests
  too; use `./package.json` to target only the repo root).
- Generated default config remains minimal; schema defaults supply `include: []`
  and omitted `system` fields, so `repospectra init` output loads unchanged.

Verification:

- `pnpm format` — ran and fixed 3 files.
- `pnpm test` — 104 tests, 16 suites, 104 pass, 0 fail.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm lint` — passed (`biome check .`, 101 files).
- `pnpm build` — passed (`dist/cli.js`, 117.64 kB, gzip 29.65 kB).
- Built-CLI smoke under `/tmp/opencode`:
  - Generic repo with config `system.id`/`name`/`description`, no README, docs
    disabled: exit 0, config identity emitted, description redacted/capped at
    <=280 chars with ellipsis; output manifest passed
    `node dist/cli.js validate` (schemaVersion 1).
  - Scoped repo with `include`/`ignore`: only `.` and `packages/keep`
    components, one included TypeScript file, ignored README/docs/package
    excluded.
  - Config with `../escape/**` include: exit 2 with `Invalid config` on stderr.
  - Temporary directories removed; no generated `repospectra.*` files left in
    the repo root or fixtures.

Known limitations:

- `include` does not support negation semantics; `!` is only interpreted by
  `ignore` (pre-existing behavior).
- Patterns without `/` match any path segment (existing glob semantics); root
  files should be targeted with `./<name>` or a path containing `/`.
- Config `system.description` is redacted and capped but not Markdown-stripped
  or whitespace-collapsed; it is emitted as configured after redaction/capping.
- Direct builder config descriptions use the repository's real `redact`
  function; a custom detector-context redactor is not injected into
  `buildManifest`.
- Include filtering affects detector-visible files and language aggregation;
  config loading itself still reads the explicit/default config file even when
  that path is outside `include`.
- Fixtures remain excluded from `tsconfig` typecheck but linted by Biome.

Next phase needs (Phase 4a — Java / Spring Boot):

- Read `AGENTS.md`, `docs/plan.md`, this handoff, and the Phase 3 handoff.
- `config.include` is already applied by the CLI file index; keep direct
  `createFileIndex` test helpers passing `include: config.include` when testing
  config-driven scope.
- Config identity and `system.description` precedence are handled in
  `buildManifest`; Java/Spring detectors need not duplicate it. Emit any
  README-like description only via the existing system hints contract, and
  reuse `formatDescription`/`context.redact` for free text.
- Continue using `DetectorContext.detectors` gating and `createFileIndex`
  deny-list protections; do not read denied files or `.env*` values.
- Keep `createDefaultConfig()` unchanged unless a new required default is truly
  needed; optional config fields should default in `loadConfig`/schema.

Proposed interface change: none.
