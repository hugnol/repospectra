# Phase 1 handoff

Status: complete

Summary: Built the Phase 1 core of repospectra: strict zod manifest schema v1,
deterministic manifest builder, fail-fast config loading, git-aware file index
with fallback walker, injectable git metadata client, Node/pnpm detector with
workspace discovery/catalog resolution/internal edges, renderer registry with a
JSON renderer, and the minimal `scan` CLI. JSON output is byte-deterministic;
no dependencies were added and scanned repositories are never executed.

Files added/changed:

- `src/manifest/schema.ts` (new) — zod v4 manifest schemas + inferred types.
- `src/manifest/builder.ts` (new) — deterministic assembly/sorting/validation.
- `src/config.ts` (new) — config schema, loading, path validation, format check.
- `src/detect/files.ts` (new) — git file listing, fallback walker, file index.
- `src/detect/git.ts` (new) — injectable git client + remote normalization.
- `src/detect/registry.ts` (new) — detector contracts/registry; registers node.
- `src/detect/ecosystems/node/index.ts` (new) — node detector orchestration.
- `src/detect/ecosystems/node/package-json.ts` (new) — package.json parsing,
  kind rules, entrypoints, language, scripts.
- `src/detect/ecosystems/node/workspaces.ts` (new) — workspace discovery,
  pnpm catalog parsing, package-manager/build-system inference.
- `src/render/index.ts` (new) — renderer contract/registry; registers JSON.
- `src/render/json.ts` (new) — canonical-key-order JSON renderer.
- `src/util/glob.ts`, `src/util/limits.ts`, `src/util/paths.ts` (new) — glob
  matching/ignore evaluation, default limits, safe relative path resolution.
- `src/cli.ts` (changed) — hand-rolled `scan` CLI; `init`/`validate` stubs kept.
- `tests/support.ts` (new) — CLI/temp helpers.
- `tests/builder.test.ts`, `tests/config.test.ts`, `tests/files.test.ts`,
  `tests/git.test.ts`, `tests/node.test.ts` (new).
- `tests/cli.test.ts` (changed) — kept existing help/version tests; added scan
  stdout/determinism/timestamp/config errors/output tests.
- `tests/fixtures/node-single/{package.json,src/index.ts}` (new).
- `tests/fixtures/node-pnpm-monorepo/{package.json,pnpm-workspace.yaml,turbo.json,apps/server/package.json,apps/server/src/index.ts,packages/config/package.json,packages/config/src/index.ts,packages/db/package.json,packages/db/src/index.ts}`
  (new).
- `docs/plan.md` (changed) — Phase 1 boxes checked and progress log updated.
- `docs/handoffs/phase-1.md` (new) — this handoff.

Public interfaces:

- `src/manifest/schema.ts`:
  - `SCHEMA_VERSION` (`1`), zod schemas `BasisSchema`, `ConfidenceSchema`,
    `ComponentKindSchema`, `DependencySchema`, `FrameworkSchema`,
    `EnvVarSchema`, `RouteSchema`, `TableSchema`, `DatabaseInfoSchema`,
    `ConfigInfoSchema`, `DocsInfoSchema`, `DependenciesSchema`,
    `ComponentSchema`, `LanguageStatSchema`, `SystemDatabaseSchema`,
    `SystemInfoSchema`, `VcsSchema`, `RepositorySchema`, `GraphEdgeSchema`,
    `GraphSchema`, `GeneratorSchema`, `ManifestSchema`.
  - Inferred types: `Basis`, `Confidence`, `ComponentKind`, `Dependency`,
    `Framework`, `EnvVar`, `Route`, `Table`, `DatabaseInfo`, `ConfigInfo`,
    `DocsInfo`, `Dependencies`, `Component`, `LanguageStat`, `SystemDatabase`,
    `SystemInfo`, `VcsInfo`, `Repository`, `GraphEdge`, `Graph`, `Generator`,
    `Manifest`. All objects are `.strict()`.
- `src/manifest/builder.ts`: `BuildManifestOptions`, `buildManifest(options): Manifest`
  (parses through `ManifestSchema`, sorts/dedupes, aggregates `system`, drops
  dangling edges, rejects absolute path-like fields with an Error).
- `src/config.ts`: `CONFIG_FILENAME`, `DETECTOR_NAMES`, `DetectorName`,
  `OutputFile`, `ResolvedConfig`, `ConfigError`, `LoadConfigOptions`,
  `loadConfig(options): Promise<ResolvedConfig>`,
  `assertKnownFormats(config, formats)`, `resolveOutputPath(config, relativePath)`.
- `src/detect/files.ts`: `FileIndex` (`root`, `paths`, `limits`, `has`,
  `readText`, `readJson`), `FileTooLargeError`, `FileLimitError`,
  `CreateFileIndexOptions`, `createFileIndex(options): Promise<FileIndex>`.
- `src/detect/git.ts`: `GitMetadata`, `GitClient`, `normalizeRemote(remote)`,
  `createGitClient(root)`.
- `src/detect/registry.ts`: `DetectorContext`, `DetectionSystemHints`,
  `DetectionResult`, `EcosystemDetector`, `registerDetector`, `getDetector`,
  `listDetectors`; node detector registered at import time.
- `src/detect/ecosystems/node/index.ts`: `nodeDetector` (`id: "node"`,
  markers `package.json`, `pnpm-workspace.yaml`).
- `src/detect/ecosystems/node/package-json.ts`: `PackageJson`, `compareStrings`,
  `isRecord`, `asString`, `asStringRecord`, `readPackageJson`,
  `classifyComponentKind`, `collectEntrypoints`, `isUnder`, `detectLanguage`,
  `sortedScripts`.
- `src/detect/ecosystems/node/workspaces.ts`: `PnpmWorkspaceConfig`,
  `NodeDiscovery`, `readPnpmWorkspace`, `expandWorkspaceDirs`, `discoverNode`.
- `src/render/index.ts`: `Renderer`, `registerRenderer`, `getRenderer`,
  `listFormats`; JSON registered at import time.
- `src/render/json.ts`: `jsonRenderer` (`format: "json"`, `extension: ".json"`).
- `src/util/glob.ts`: `compileGlob`, `matchesGlob`, `isIgnored`.
- `src/util/paths.ts`: `PathOutsideRootError`, `toPosixPath`,
  `isAbsolutePath`, `resolveInsideRoot`.
- `src/util/limits.ts`: `DEFAULT_LIMITS`, `ScanLimits`.
- CLI: `repospectra scan [dir] [--config <file>] [--out <path>] [--stdout] [--timestamp]`;
  `init`/`validate` remain not-implemented stubs (exit 1).

Decisions:

- Phase 1 default output is JSON-only (`output.dir: "."`, one file
  `{format:"json", path:"repospectra.json"}`). Plan Section 9's JSON+Markdown
  default should be restored in Phase 2 when the Markdown renderer exists
  (change `DEFAULT_OUTPUT_FILES` in `src/config.ts`).
- Single-package root refinement (orchestrator-authorized): a root component is
  `workspace-root` only when at least one workspace package directory is
  discovered; a single-package root is classified by the normal kind rules.
  If the root `package.json` is missing but workspace packages exist, a root
  component is synthesized (`kind: "workspace-root"`, `ecosystem: "node"`).
  If neither a root package nor workspace packages exist, the node detector
  returns no components and the builder synthesizes a fallback root component
  (`kind: "unknown"`, `ecosystem: "unknown"`) so the manifest always has id `"."`.
- Node kind precedence: workspace-root (only when workspaces exist) → tool
  (`bin` present with no server signals) → application (`scripts.start`, or
  server framework dep `hono`/`express`/`fastify`/`koa`/`@nestjs/core`/`next`,
  or `scripts.dev` with `react`/`vue`/`svelte`/`solid-js`/`vite`) → library
  (`main`/`module`/`exports`/`types`) → unknown.
- Dependencies: runtime = `dependencies` + `optionalDependencies` +
  `peerDependencies` (first-seen wins for duplicates); dev = `devDependencies`
  excluding runtime names. `catalog:` resolves from pnpm-workspace.yaml default
  `catalog`; `catalog:<name>` from `catalogs`. Unresolved references warn on
  stderr and keep the raw specifier. Deps matching any workspace package name
  move to `dependencies.internal` and emit a `workspace` edge; self-deps stay
  runtime.
- Entrypoints: `main`/`module`/`types`, `bin` string/map values, recursive
  string values in `exports` that look like file paths, plus existing
  `src/index.ts`/`src/index.js`/`src/main.ts` under the component. Leading
  `./` is stripped for consistency; values are relative to the component dir
  and sorted/deduped.
- Language: per component, any TS extension (`.ts`, `.tsx`, `.mts`, `.cts`) →
  `typescript`; else any JS extension (`.js`, `.jsx`, `.mjs`, `.cjs`) →
  `javascript`; else null. `system.languages` counts file-index extensions
  using a fixed mapping (see `LANGUAGE_BY_EXTENSION` in builder.ts).
- System-level metadata extension: `DetectionResult` (shared registry, initial
  ownership authorized in this phase) has an optional `system?: DetectionSystemHints`
  carrying `rootPackageName`, `packageManagers`, `buildSystems`, `frameworks`,
  `databases`. Builder merges packageManagers/buildSystems, aggregates
  frameworks/databases from components, and uses `rootPackageName` for system
  id/name precedence: `config.system.id` → normalized git remote →
  root package name → scan root directory name. `system.name`: config →
  root package name → dir name. `system.description` is null in Phase 1.
  The plan's `DetectionResult` only listed components/edges; no further
  interface change is requested.
- Config path policy: default config is `<scanRoot>/repospectra.config.json`.
  `--config <file>` resolves relative to cwd and must exist. Output `dir` and
  file paths resolve relative to the scan root (with `output.dir` prefix);
  `--out` resolves relative to the scan root. Absolute paths and `..` escapes
  are rejected. `--stdout` suppresses all file writes (and wins if combined
  with `--out`); `--out` replaces configured outputs with a single JSON file.
- File index: `git ls-files -z -co --exclude-standard` with `LC_ALL=C`; paths
  are relative to the scan root even in a repo subdirectory. Tracked entries
  missing from disk are filtered. Fallback walker (non-repo or git failure)
  skips `node_modules`, `.git`, `dist`, `build`, `target`, `vendor`, `.next`,
  `.turbo`, `coverage`, `.cache`, and skips all symlinks. `readText` returns
  null for symlinks and files containing NUL bytes; files over `maxFileBytes`
  throw `FileTooLargeError`. Exceeding `maxFiles` after ignore filtering throws
  `FileLimitError` (fatal exit 1) rather than truncating.
- Glob semantics: `*` within a segment, `**` across segments, `?` one char,
  trailing `/` means directory contents. Patterns containing `/` match the full
  relative path; patterns without `/` match any path segment (so `dist` and
  `*.log` work at any depth). Ignore patterns evaluate in order, later match
  wins, `!` re-includes.
- JSON renderer ordering: canonical schema key order for known objects via a
  context-aware key-order map; free-form maps such as `scripts` are sorted
  alphabetically; arrays keep builder order (builder sorts/dedupes them).
  2-space indent + trailing newline.
- Exit codes: `0` success; `1` usage/fatal scan/render errors, malformed
  package.json/pnpm-workspace.yaml, file limit errors; `2` config errors
  (bad JSON, schema/unknown key, path escape, missing explicit config) and
  unknown output format (message lists registered formats). `init`/`validate`
  still exit `1` as not-implemented stubs.
- Git: no shell; `git rev-parse --is-inside-work-tree`, `rev-parse HEAD`,
  `rev-parse --abbrev-ref HEAD`, `remote get-url origin`; no network. Unborn
  repos with no commits (or non-repos) yield `vcs: null` because no head exists.
  Remote normalization strips protocol, userinfo, scp `:`, `.git`, slashes
  (e.g. `git@github.com:owner/repo.git` → `github.com/owner/repo`).
- `--timestamp` sets `generatedAt` (ISO UTC); otherwise the field is omitted
  for deterministic output. Warnings go to stderr only.
- No new dependencies; `redact` in `DetectorContext` is an identity function in
  Phase 1 (no redaction/deny-list engine yet).

Verification:

- `pnpm test` — passed: 44 tests, 8 suites, 44 pass, 0 fail.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm lint` — passed (`biome check .`, 48 files checked).
- `pnpm build` — passed (`dist/cli.js`, 52.77 kB, executable).
- `node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --stdout` — exit 0;
  inspected output: `schemaVersion: 1`, root `.` `workspace-root`, components
  `[".", "apps/server", "packages/config", "packages/db"]`, catalog-resolved
  `hono@^5.0.0`, `zod@^4.0.0`, `vitest@^3.0.0`, internal `@fixture/db` and edge
  `apps/server -> packages/db` (`workspace`), `packageManagers: ["pnpm@12.29.0"]`,
  `buildSystems: ["turbo"]`, no absolute paths.
- `node dist/cli.js scan . --stdout` — smoke exit 0; root `.` classified `tool`,
  languages `typescript`, package manager `pnpm@12.29.0`, `vcs: null` (repo has
  no commits yet).
- Tests use `--stdout` or temp directories and clean up; no generated
  `repospectra.json`/`.md` left under `tests/fixtures/`.

Known limitations:

- No Markdown renderer, `init`, `validate`, `--format`, `--check`, or `--strict`
  yet (Phase 2/3); only JSON output exists.
- Frameworks, env, config, routes, database, and docs fields are placeholders
  (empty/null) pending Phase 3/4; no resolved lockfile versions, no README
  summary, no redaction engine or `.env` deny-list wiring yet.
- Unborn git repos (no HEAD) report `vcs: null` rather than a fake head.
- Node detection trusts declared specifiers plus pnpm catalogs; it does not
  parse `pnpm-lock.yaml`, workspace package protocol semantics, or pnpm
  workspace negation patterns.
- Entrypoint file-like filtering and component kind/language classification are
  heuristic; `scripts` values are not absolute-path checked or redacted.
- Fallback walker deny list is fixed; nested repositories beyond `.git` skip are
  not specially excluded.
- `--out` combined with `--stdout` silently prefers stdout.

Next phase needs:

- Phase 2 owner: read `AGENTS.md`, `docs/plan.md` (Sections 8, 9, 11, 12 Phase 2),
  and this handoff. Add `src/render/markdown.ts` and register it in
  `src/render/index.ts` (shared/orchestrator-owned; propose interface changes).
- Once Markdown is registered, update `DEFAULT_OUTPUT_FILES` in `src/config.ts`
  from JSON-only to `[json repospectra.json, markdown repospectra.md]` per plan
  Section 9; keep Phase 1 default behavior documented in this handoff until then.
- Implement `--format`, `--check`, `init`, and `validate`; `validate` should use
  `ManifestSchema` from `src/manifest/schema.ts` and exit 2 on invalid input.
  `init` must not overwrite without `--force`. `--check` renders in memory and
  exits 1 when files differ.
- Extend CLI help and keep existing `--help`/`--version` behavior and exit-code
  contract (0 success, 1 fatal/stale, 2 invalid config/manifest). Shared files
  (`src/manifest/schema.ts`, `src/manifest/builder.ts`, `src/detect/registry.ts`,
  `src/render/index.ts`, `docs/plan.md`) remain orchestrator-owned for changes.
- Later detector phases should emit system-level facts via
  `DetectionResult.system` (`DetectionSystemHints`) so the builder can aggregate
  `system.frameworks`/`databases` and package/build metadata. Phase 3 should
  replace the identity `redact` wired in `src/cli.ts` when the redaction engine
  lands.

Proposed interface change: none (blocked items: none).
