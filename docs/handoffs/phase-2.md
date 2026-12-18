# Phase 2 handoff

Status: complete

Summary: Added the Markdown renderer, restored the plan's JSON + Markdown default
outputs, and implemented `repospectra init`, `repospectra validate`, and the
expanded `scan` CLI (`--format`, `--out`, `--stdout`, `--timestamp`, `--check`,
`--strict`, `--max-files`, `--max-file-bytes`). `scan` stays deterministic and
offline; `--check` renders in memory and never writes. No Phase 3 detectors,
fidelity fields, lockfile resolution, redaction engine, or non-Node ecosystems
were added.

Files added/changed:

- `src/render/markdown.ts` (new) — deterministic Markdown renderer
  (`format: "markdown"`, `extension: ".md"`).
- `src/render/index.ts` (changed, orchestrator-authorized) — registers
  `markdownRenderer`.
- `src/manifest/validate.ts` (new) — strict schema + referential/path validation
  (`validateManifest`, `ManifestValidationError`,
  `ManifestValidationIssue`).
- `src/config.ts` (changed, orchestrator-authorized) — default output files now
  `[json repospectra.json, markdown repospectra.md]`; exported
  `createDefaultConfig()` / `DefaultConfig` used by `init`.
- `src/cli.ts` (changed, orchestrator-authorized) — implemented `init` and
  `validate`, scan option parsing/validation, effective-output resolution,
  `--format`/`--out`/`--stdout`/`--check`, limit overrides, updated help, exit
  codes, and `--strict` no-op flag.
- `tests/cli.test.ts` (changed) — replaced the Phase 1 "not implemented" stub
  expectations with `init`/`validate` behavior tests; updated default output and
  `--out` tests; added tests for `--format`, `--out` conflicts, `--stdout`
  semantics, `--check` (fresh/stale/missing/out), limit overrides, `--strict`,
  determinism, help, and error exits.
- `tests/config.test.ts` (changed) — default config test now expects JSON +
  Markdown output files.
- `tests/markdown.test.ts` (new) — golden Markdown for `node-pnpm-monorepo`,
  determinism/trailing newline, no absolute paths or script command values,
  runtime-dependency cap/truncation note, `generatedAt` behavior, and JSON
  renderer determinism snapshot.
- `tests/validate.test.ts` (new) — unit tests for valid manifests, unknown keys,
  duplicate component ids, dangling edges, and absolute path-like fields.
- `docs/plan.md` (changed) — Phase 2 checkboxes checked; progress log row set to
  `complete (2026-12-17)`, agent `render`, handoff `docs/handoffs/phase-2.md`.
- `docs/handoffs/phase-2.md` (new) — this handoff.

Public interfaces:

- `src/render/markdown.ts`: `markdownRenderer: Renderer` (`format: "markdown"`,
  `extension: ".md"`, `render(manifest): string`). Registered in
  `src/render/index.ts`; `listFormats()` now returns `["json", "markdown"]`.
- `src/manifest/validate.ts`:
  - `interface ManifestValidationIssue { path: string; message: string }`
  - `class ManifestValidationError extends Error { readonly issues: ManifestValidationIssue[] }`
  - `validateManifest(value: unknown): Manifest` — parses with
    `ManifestSchema` (strict), then rejects duplicate component ids, dangling
    graph edges, and absolute path-like fields (`repository.root`,
    component `id`/`path`, `entrypoints`, `docs.readme`, `env[].source`,
    `routes[].source`, `database.tables[].source`). Throws
    `ManifestValidationError` with structured issues.
- `src/config.ts`: `DEFAULT_OUTPUT_FILES` is now JSON + Markdown (still private);
  `interface DefaultConfig` and `createDefaultConfig(): DefaultConfig` exported.
- CLI:
  - `repospectra scan [dir] [--config <file>] [--format <list>] [--out <path>]
    [--stdout] [--timestamp] [--strict] [--check] [--max-files N]
    [--max-file-bytes N]`
  - `repospectra init [dir] [--force]`
  - `repospectra validate <file>`
  - `--help` accepts `-h`; `scan --help`/`init --help`/`validate --help` print
    the full help text and exit 0.
  - `validate` confirmation goes to stdout:
    `repospectra: <file> is a valid manifest (schemaVersion 1).`
  - `init` confirmation goes to stdout: `repospectra: wrote <path>`; all errors
    and warnings go to stderr.

Decisions:

- Markdown structure: one `# <system.name>` title (fallback `system.id`); a
  `## System` summary (id, description if non-null, repository name/root and git
  branch/head/remote if present, component count, languages, package managers,
  build systems, frameworks, databases, generatedAt only when present); one
  `## Component: <name> (<id>)` section per component sorted by id; one
  `## Graph` section at the end (`No graph edges.` when empty). Trailing newline;
  blocks joined by a blank line.
- Markdown component fields: kind, ecosystem, language, path, entrypoints (if
  any), frameworks (if any), route count always plus route list (method/path,
  source, framework, confidence), database engine/orm/migrations/table count and
  table names (if database non-null), env var names with `(sensitive)` marker
  (if any), config keys/profiles/basePath parts that are non-empty, script
  **names only** (command values stay in JSON to avoid leaking secrets before
  Phase 3 redaction), docs readme path if non-null.
- Markdown dependency rule: runtime dependencies capped at the first 10 (sorted
  by name); excess is shown as `and N more (see JSON)`. Internal workspace
  dependencies are all listed (sorted). Dev dependencies are omitted from
  Markdown except a count line `- **Dev dependencies:** N (see JSON)`. Full lists
  remain in JSON.
- Markdown omits empty optional fields (frameworks, package managers, databases,
  entrypoints, env, config, scripts, docs) rather than printing "none"; route
  count is always shown and database details are shown whenever `database` is
  non-null.
- JSON renderer is unchanged (canonical key order, 2-space indent, trailing
  newline). Markdown consumes the validated manifest as-is (builder/validate
  guarantee relative paths); the renderer adds no timestamps beyond
  `manifest.generatedAt`.
- Default output restored per plan Section 9: `repospectra.json` +
  `repospectra.md` under `output.dir` (`"."`).
- `--format`: comma-separated (whitespace trimmed, empty pieces ignored),
  repeated `--format` flags append; formats are deduped preserving first
  occurrence. Effective outputs keep request order. For each requested format the
  configured output path for that format is used when present, otherwise
  `repospectra<renderer.extension>` under `output.dir`. Without `--format`, the
  config's `output.files` are used in config order (JSON then Markdown by
  default). Unknown requested format is a `ConfigError` (exit 2) listing
  registered formats. Two effective outputs mapping to the same relative path is
  a `ConfigError` (exit 2).
- `--out <path>`: resolves relative to the scan root (not `output.dir`, matching
  Phase 1), rejects escapes (exit 1). Requires exactly one effective output;
  otherwise it is a usage error (exit 1) naming the selected formats (so `--out`
  alone under the default two-output config errors; use `--format <one>`).
- `--stdout`: prints each effective render to stdout concatenated in effective
  order with no separators (`--stdout` alone prints JSON then Markdown under the
  default config; use `--format json` for pure JSON). Suppresses all file writes.
  Combining `--stdout` with `--out` or with `--check` is a usage error (exit 1)
  rather than silently preferring one.
- `--check`: renders in memory and compares exact bytes to each effective
  output; never writes. Missing file -> stderr `repospectra: missing output:
  <relative path>`; differing content -> `repospectra: stale output: <relative
  path>`. Exit 1 if any output is missing/stale, 0 if all match. `--check --out
  <path>` checks that single path (with `--format` selecting the format).
  Comparison is content-based (no mtime dependence).
- `--max-files N` / `--max-file-bytes N`: must be decimal positive safe integers
  (else usage error exit 1); override `config.limits` for that run only (index,
  detector context, and builder). `--max-files` overrides apply after config
  validation; a `FileLimitError` remains a fatal exit 1.
- `--strict`: recognized and accepted as a no-op for Phase 2 (no warning, no
  behavior change); Phase 3 implements low-confidence filtering.
- `validate <file>`: file path resolves relative to cwd; must be JSON; uses
  `validateManifest`. Valid -> stdout confirmation, exit 0. Malformed JSON,
  unreadable/missing file, schema failure, duplicate ids, dangling edges, or
  absolute paths -> stderr diagnostics (one line per issue:
  `  - <path>: <message>`), exit 2. Missing file argument, unknown options, or
  more than one file -> usage error on stderr, exit 1. Config files are not
  accepted because the manifest schema is strict and requires manifest fields.
- `init [dir] [--force]`: target directory defaults to `.`, must exist and be a
  directory (else exit 1). Writes `<dir>/repospectra.config.json` with
  `createDefaultConfig()` formatted with tabs and a trailing newline: `output.dir
  "."`, output files `[json repospectra.json, markdown repospectra.md]`, all
  detectors `true`, `ignore: []`, limits `{maxFiles: 20000, maxFileBytes:
  262144}`, `system` omitted. Existing file without `--force` -> stderr error,
  exit 1, file untouched; `--force` overwrites. `init` never scans or executes
  anything.
- Exit codes: `0` success (including valid `validate`, fresh `--check`, `--help`,
  `--version`); `1` usage errors, fatal scan/render/file-limit errors, stale or
  missing `--check` outputs, and `init` refusal/missing directory; `2` invalid
  config, unknown format, malformed/unreadable/invalid manifest in `validate`.
- `scan` default output writing order is config order (JSON then Markdown).
- Fixed in Phase 2: `--out` keeps scan-root-relative resolution even when
  `output.dir` is configured (Phase 1 behavior preserved), while config-derived
  outputs resolve under `output.dir`.
- No new dependencies. `DetectorContext.redact` remains an identity function and
  no deny-list/redaction engine was added (Phase 3).

Verification:

- `pnpm test` — passed: 78 tests, 13 suites, 78 pass, 0 fail.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm lint` — passed (`biome check .`, 54 files checked).
- `pnpm build` — passed (`dist/cli.js`, 72.02 kB, gzip 17.95 kB, executable).
- `node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --stdout` — exit 0;
  5827 bytes: JSON manifest followed directly by Markdown (`# @fixture/monorepo`
  starts the Markdown portion); no stderr.
- `node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --format markdown
  --stdout` — exit 0; starts with `# @fixture/monorepo`, trailing newline.
- Temp copy smoke: `node dist/cli.js scan <tmp>` created `repospectra.json` and
  `repospectra.md`; `node dist/cli.js validate <tmp>/repospectra.json` printed
  `repospectra: <tmp>/repospectra.json is a valid manifest (schemaVersion 1).`
  exit 0; `scan <tmp> --check` exit 0; rewriting `repospectra.md` then
  `--check` exit 1 with `repospectra: stale output: repospectra.md` and content
  preserved.
- Temp `init` smoke: missing directory exit 1; `init <tmp>/init-here` wrote the
  default config, exit 0; second `init` without `--force` exited 1 with
  `already exists; use --force to overwrite`; `validate` on the generated config
  exited 2 (config files are not manifests).
- `node dist/cli.js --help` lists `scan`, `init`, `validate`, and all scan/init
  flags.
- No generated `repospectra.*` or config files left under `tests/fixtures/` or
  the repo root.

Known limitations:

- `--strict` is a no-op until Phase 3.
- Markdown script command values, script redaction, and secret-shape redaction
  are not implemented (Phase 3); only script names are rendered.
- `validate` does not enforce array ordering or uniqueness of dependency names;
  it checks schema, duplicate component ids, dangling edges, and absolute
  path-like fields. It cannot detect absolute-path-like values inside free-form
  fields such as `scripts` values or `system.name`.
- Markdown route list, env list, and table list are uncapped (only runtime
  dependencies are capped at 10). Large manifests produce large Markdown.
- `--check` with `--timestamp` is inherently stale-sensitive because
  `generatedAt` changes between renders; use `--check` without `--timestamp`.
- `--stdout` with multiple formats concatenates without a separator; the result
  is not a single parseable JSON document (use `--format json` for that).
- `init` success message may show a `../..` relative path when the target is
  outside the current directory's subtree.
- `scan`/`validate`/`init` still have no top-level catch for unexpected
  filesystem errors outside the handled paths (same style as Phase 1).

Next phase needs:

- Read `AGENTS.md`, `docs/plan.md`, this handoff, and Phase 1 handoff. Phase 3
  owns fidelity fields (`basis`/`confidence`), `--strict` filtering of
  low-confidence heuristic findings (`--strict` is parsed and passed through as a
  no-op today), lockfile resolution, env/route/database/docs extractors, and the
  redaction/deny-list engine. Replace the identity `redact` wired in
  `src/cli.ts` with the real redactor; individual renderers (JSON and Markdown)
  already consume schema fields, so new fields need schema/renderer updates in
  the appropriate phase. `validateManifest` already validates the current
  schema and should be extended if Phase 3 adds referential checks. Keep default
  config output files (JSON + Markdown) and the exit-code contract (0/1/2).
- `createDefaultConfig()` is the single source of truth for `init`; update it if
  new config keys are added. `DEFAULT_OUTPUT_FILES` remains private to
  `config.ts`.
- Shared files (`src/manifest/schema.ts`, `src/detect/registry.ts`,
  `src/render/index.ts`, `docs/plan.md`) remain orchestrator-owned; Phase 2 was
  authorized to register the Markdown renderer, restore default outputs, and
  edit `src/cli.ts`/`src/manifest/**` for validation.

Proposed interface change: none.
