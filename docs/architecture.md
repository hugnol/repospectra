# Architecture

`repospectra` is a standalone, offline CLI that turns a repository into a
deterministic manifest. It is organized around explicit boundaries: detectors
read the repository, the manifest builder owns schema-shaped aggregation, and
renderers format the validated manifest.

## Pipeline

```text
scan root
  -> load and validate config (repospectra.config.json or --config)
  -> file index (git ls-files -co --exclude-standard, fallback denied walker)
       include allowlist + ignore globs + limits + safe relative paths
  -> git metadata (read-only local git, no network, no dirty flag)
  -> DetectorContext (files, git, read/readJson, warn, redact, limits, flags)
  -> ecosystem detectors from the registry (sorted by id: go, java, node,
       python, rust) each gated by config.detectors.<id>
  -> universal Helm chart enrichment when config.detectors.config is enabled
  -> universal docs enrichment when config.detectors.docs is enabled
  -> ManifestBuilder (dedupe, sort, aggregate, validate schema)
  -> optional --strict filtering of low-confidence heuristic routes/env names
  -> renderer registry (json, markdown, chunks)
  -> files on disk, --stdout, or in-memory --check comparison
```

Warnings and diagnostics are written to stderr; they never appear in the
manifest. Scanned repositories are never executed and no network access is
performed.

## Module layout

| Path                                                | Responsibility                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/cli.ts`                                        | Argument parsing, command dispatch (`scan`, `init`, `hook`, `validate`), `--stack` ecosystem overrides, effective-output resolution, detector orchestration, Helm/docs enrichment, `--strict`, `--check`, writing/printing, exit codes.                                                                                                                                      |
| `src/config.ts`                                     | Strict zod config schema, defaults, `loadConfig`, format validation, output path resolution inside the scan root, `createDefaultConfig` for `init` (including stack presets).                                                                                                                                                                                                |
| `src/stacks.ts`                                     | Ecosystem stack names, `--stack` list parsing/validation, and ecosystem-only detector override mapping; shared extractor flags are preserved.                                                                                                                                                                                                                                |
| `src/hooks.ts`                                      | Managed pre-commit hook rendering, Git hooks-directory resolution (`core.hooksPath` aware), atomic install, safe overwrite refusal, and managed-only uninstall.                                                                                                                                                                                                              |
| `src/manifest/schema.ts`                            | Manifest schema v1 (strict zod objects) and inferred TypeScript types; owns all manifest shapes.                                                                                                                                                                                                                                                                             |
| `src/manifest/builder.ts`                           | Deterministic component/system/graph normalization, identity/description precedence, aggregation, schema parse, absolute-path assertion.                                                                                                                                                                                                                                     |
| `src/manifest/validate.ts`                          | Structural + referential validation for `validate` and tests: schema, duplicate component ids, dangling edges, absolute path-like fields.                                                                                                                                                                                                                                    |
| `src/detect/files.ts`                               | File index (git listing or fallback walker), include/ignore filtering, `maxFiles`, safe reads (`null` for binary/symlink), deny-list enforcement, `FileTooLargeError`/`FileLimitError`/`DeniedFileError`.                                                                                                                                                                    |
| `src/detect/git.ts`                                 | Injectable `GitClient`, read-only local git metadata (`remote`, `head`, `branch`; no `dirty`), remote normalization.                                                                                                                                                                                                                                                         |
| `src/detect/registry.ts`                            | `DetectorContext`, `DetectionResult`, `DetectionSystemHints`, `EcosystemDetector` contract, registry, `DetectorFlags`; registers all ecosystem detectors.                                                                                                                                                                                                                    |
| `src/detect/pipeline.ts`                            | Shared `runDetection(context)` pipeline: ordered registry execution gated by detector flags, universal Helm and docs enrichment, and system-hint merging; used by both the CLI and the golden test.                                                                                                                                                                          |
| `src/detect/docs.ts`                                | Universal docs detector: README candidate selection, owned docs file list, root README first-paragraph description extraction/redaction/capping (`formatDescription`).                                                                                                                                                                                                       |
| `src/detect/helm.ts`                                | Universal Helm chart enrichment: `Chart.yaml` detection, `values.yaml` flattened config keys, chart template `env:` declared names, `helm` framework/build-system hint; no template rendering or value emission.                                                                                                                                                             |
| `src/detect/ownership.ts`                           | Deepest-component path ownership helpers used by sub-extractors.                                                                                                                                                                                                                                                                                                             |
| `src/detect/ecosystems/{node,java,python,go,rust}/` | Per-ecosystem detectors and sub-extractors (manifests, workspaces, frameworks, routes, env, database, config, Spring); `python/airflow/` statically parses DAGs, assets, plugins, and connections.                                                                                                                                                                           |
| `src/render/index.ts`                               | `Renderer` contract and registry; registers JSON and Markdown.                                                                                                                                                                                                                                                                                                               |
| `src/render/json.ts`                                | Canonical JSON renderer (stable key order, 2-space indent, trailing newline).                                                                                                                                                                                                                                                                                                |
| `src/render/markdown.ts`                            | Concise deterministic Markdown renderer (top runtime deps only, script names only, capped docs display).                                                                                                                                                                                                                                                                     |
| `src/render/chunks.ts`                              | Deterministic NDJSON renderer: a leading `system` record plus one flattened, self-contained `component` record per line, reusing the JSON renderer's canonical key order.                                                                                                                                                                                                    |
| `src/util/`                                         | `deny.ts` (deny list + env key sources), `redact.ts` (bounded redactor + sensitive name classification), `glob.ts` (glob compile/match, include/ignore validation and evaluation), `limits.ts` (default limits), `paths.ts` (POSIX paths, absolute checks, inside-root resolution), `yaml.ts` (YAML key flattening), `route-prefix.ts` (shared router mount prefix joining). |

Shared boundaries: `src/manifest/` owns schema and assembly; `src/detect/` owns
filesystem/git access and never renders; `src/render/` formats manifests and
never scans; `src/config.ts` owns config parsing and fails fast.

## Detector contract

```ts
interface DetectorContext {
	root: string;
	files: FileIndex; // collected relative POSIX paths + read helpers
	git: GitClient; // injectable; tests use a fake
	read(path: string): Promise<string | null>;
	readJson<T = unknown>(path: string): Promise<T | null>;
	warn(message: string): void;
	redact(value: string): string;
	limits: { maxFiles: number; maxFileBytes: number };
	detectors: DetectorFlags; // node|java|python|airflow|go|rust|routes|database|config|docs
}

interface EcosystemDetector {
	id: string;
	markers: string[];
	detect(context: DetectorContext): Promise<DetectionResult>;
}

interface DetectionResult {
	components: Component[];
	edges: GraphEdge[];
	system?: DetectionSystemHints;
}

interface DetectionSystemHints {
	rootPackageName?: string | null;
	packageManagers?: string[];
	buildSystems?: string[];
	frameworks?: Framework[];
	databases?: SystemDatabase[];
	description?: string | null;
}
```

- Detectors are pure with respect to inputs: no writes, no execution, no
  network. Tests inject a fake `GitClient` and fixed inputs.
- `read`/`readJson` return `null` for symlinks and binary files (NUL bytes);
  deny-listed paths throw `DeniedFileError`. Files above `maxFileBytes` throw
  `FileTooLargeError`, which callers treat as fatal for essential files or warn
  and skip for optional ones.
- Malformed essential files (`package.json`, root `pom.xml`, root
  `pyproject.toml`, root `go.mod`, root `Cargo.toml`, and similar) are fatal;
  unreadable/malformed optional nested or auxiliary files warn and are skipped.
- Flags: each ecosystem detector runs only when its `config.detectors.<id>` flag
  is true. Airflow extraction runs inside Python only when both `python` and
  `airflow` are true; Python stack selection controls both. `routes`, `database`,
  and `config` gate the corresponding sub-extractors (routes, database
  info/tables, env names and Spring config);
  `config` also gates post-detector Helm chart enrichment. `docs` gates the
  post-detector docs enrichment.
- Ownership: every file belongs to the deepest component directory containing
  it (`"."` is the root component), so root-level extractors do not
  double-count files owned by nested components. Component ids/paths are
  repository-relative POSIX directories.
- All ecosystem detectors emit `docs: { readme: null, files: [] }`; the CLI docs
  step fills it when `docs` is enabled.

### Registry

`src/detect/registry.ts` registers the ecosystem detectors and `listDetectors()`
returns them sorted by id (`go`, `java`, `node`, `python`, `rust`). The shared
pipeline (`src/detect/pipeline.ts`) runs them in that deterministic order and
merges `DetectionSystemHints`:
`rootPackageName` takes the last non-null hint, `description` takes the first
non-null docs description, and `packageManagers`/`buildSystems`/`frameworks`/
`databases` concatenate in order for builder dedupe/sort. There are no runtime
third-party plugins in v1.

## Builder normalization and ordering

`buildManifest` assembles the final manifest and parses it through
`ManifestSchema`; it then asserts no absolute paths. It is the only module that
chooses manifest array order and dedupe rules:

- Components: contributions for the same component id/path from multiple
  ecosystems are merged instead of discarded. The primary contribution is
  chosen deterministically by product source-file count for the component's
  deepest-owned files, then language/kind strength and detector order; its
  ecosystem/language/name/runtime win, while entrypoints, scripts, dependencies,
  frameworks, env, config, routes, database facts, docs, and Airflow facts are
  unioned. A
  fallback root component (`id: "."`, `kind: "unknown"`, `ecosystem: "unknown"`)
  is synthesized when no detector emitted one. Components sort by `id`.
- Per component: entrypoints are unique/sorted; script keys sort
  lexicographically; dependencies dedupe by name (first occurrence wins) then
  sort by name within `runtime`, `dev`, `internal`; frameworks dedupe by
  `name`/`version`/`basis` and sort by name, version, basis; env dedupes by name
  keeping the highest-precedence `basis` (`declared` < `config` < `resolved` <
  `heuristic`) then source/confidence and sorts by name; routes dedupe by
  path/method/source/framework and sort by path, method, source, framework;
  tables dedupe by name with basis priority then source; config keys/profiles
  are unique/sorted; docs files are unique/sorted. Airflow DAGs merge by ID;
  tasks by ID, dependencies by from/to, assets by name/URI/group (plus `via` for
  consumed assets), plugins by name, and connections by ID. Producer task IDs
  union, and every Airflow array has deterministic sort/dedupe rules.
- Graph: edges pointing at missing component ids are dropped; remaining edges
  dedupe by from/to/type and sort by from, to, type.
- System: `id` precedence is config `system.id` → normalized git remote → root
  package name → scan directory name; `name` is config `system.name` → root
  package name → directory name; `description` is config
  `system.description` → docs hint (root README first paragraph) → `null`, with
  config and README descriptions redacted and capped through `formatDescription`
  (280 characters). Languages count extensions from the collected file index
  using a fixed extension map. Runtimes aggregate unique
  `name`/`version`/`basis` tuples from components (omitted when empty).
  Package managers and build systems are unique/sorted hints. Frameworks
  aggregate components then hints, keeping the first occurrence per name and
  sorting by name. Databases aggregate distinct `engine`/`orm` pairs from
  components then hints and sort by engine then orm.
- `generatedAt` is included only when the CLI passes `--timestamp`.
- `repository.root` is always `"."`; `repository.name` is the scan directory
  basename; `repository.vcs` is the injectable git metadata or `null`.

## Renderer registry

`Renderer` is `{ format: string; extension: string; render(manifest): string }`.
Renderers are registered in `src/render/index.ts`; `listFormats()` returns
sorted registered formats (`chunks`, `json`, `markdown`). Renderers never scan and consume
the validated manifest as-is.

- **JSON** (`json.ts`): canonical key ordering for known manifest objects (schema
  order; unknown keys and free-form maps such as `scripts` fall back to
  alphabetical), 2-space indentation, trailing newline. Arrays keep the
  builder's order.
- **Markdown** (`markdown.ts`): one `# <system.name>` title, `## System`, one
  `## Component: <name> (<id>)` section per component sorted by id, and
  `## Graph`. Blocks are separated by blank lines with a single trailing
  newline. Runtime dependencies are capped at the first 10 sorted entries with
  `and N more (see JSON)`; internal deps are listed in full; dev deps show only
  a count. Script command values are never rendered (names only). Docs paths are
  capped at 10 with a remainder note. Routes, env, table, and Airflow DAG/asset
  lists are uncapped.
- **Chunks** (`chunks.ts`): newline-delimited JSON for streaming/RAG consumers.
  Line 1 is a `system` record carrying `repository`, `system`, and `graph.edges`;
  each following line is one flattened, self-contained `component` record. Every
  record repeats `type` and `schemaVersion` so lines can be processed or filtered
  independently, and key ordering matches the JSON renderer via the shared
  `sortValue`. Components keep the builder's sorted order, so output is
  byte-for-byte deterministic.
- Effective output resolution lives in `src/cli.ts`: without `--format`, config
  `output.files` are used in config order; with `--format`, requested formats
  keep request order, using the configured path for that format (under
  `output.dir`) or `repospectra<extension>`, and duplicate paths are a
  `ConfigError`. `--out` requires exactly one output and is scan-root relative.
  `--stdout` prints each effective render concatenated in order and suppresses
  writes; `--check` compares exact rendered bytes with files on disk without
  writing.

## Config resolution and collection scope

- Config file: default `<scanRoot>/repospectra.config.json`; if absent, built-in
  defaults are used. `--config <file>` resolves relative to the current working
  directory, must exist, and its failure to load is a `ConfigError` (exit `2`).
- Schema: strict zod objects; unknown keys fail fast. Defaults: output dir `.`
  with `repospectra.json` and `repospectra.md`; all detector flags `true`;
  `include: []`, `ignore: []`; `limits: { maxFiles: 20000, maxFileBytes:
  1048576 }`; optional `system` omits id/name/description.
- Paths: config output `dir` and file paths must resolve inside the scan root
  (`resolveInsideRoot`); absolute paths and `..` escapes are invalid. `--out` is
  also validated inside the scan root. Emitted paths are POSIX relative paths.
- Collection: `include` is an allowlist applied at file-index time before
  `maxFiles`; omitted/empty includes admit all paths. `ignore` is evaluated after
  include and always wins; ignore supports ordered `!` re-inclusion. Glob
  validation rejects absolute patterns and `..` segments for both fields (strip
  one leading `!` for ignore and a leading `./`).
- Limits: CLI `--max-files` / `--max-file-bytes` override config limits after
  config validation for that run only. Exceeding `maxFiles` is fatal
  (`FileLimitError`); the index is never truncated.
- Unknown formats in config `output.files` are `ConfigError` (exit `2`); unknown
  `--format` values are also exit `2` listing registered formats.

## Security boundaries

- **No execution:** scanned repositories are never executed; no build tools,
  package scripts, or interpreters from the scanned repo run.
- **No network:** git metadata uses only local read-only commands; no fetch,
  remote queries, or HTTP calls.
- **Git subprocesses:** `execFile("git", args)` with `LC_ALL=C`, no shell,
  bounded buffers, and read-only commands (`rev-parse`, `remote get-url
  origin`). Remote URLs strip protocol, userinfo, scp colon, and `.git`;
  credentials in remote URLs are never emitted.
- **File collection:** prefers `git ls-files -z -co --exclude-standard` relative
  to the scan root; fallback walker skips common build/dependency directories and
  all symlinks. Reads reject paths outside the root, symlinks, and binaries.
- **Deny list:** enforced at `FileIndex.readText`/`readJson` so denied files
  cannot be read even by a buggy detector. Denied: `.env` and `.env.*` except
  `.env.schema`/`.env.example`; `.npmrc`, `.pypirc`; `.pem`, `.key`, `.p12`,
  `.jks`, `.keystore`; basenames starting `id_rsa`, `credentials`, `secrets`.
- **Keys and names only:** env key sources and config files yield names/keys,
  never values. `.env` values are never read.
- **Redaction:** free-text/derived strings pass through bounded redaction
  (PEM blocks, sensitive assignments, URL credentials, common token shapes,
  home paths, emails) with a 100,000-character input cap.
- **Manifest safeguards:** strict schema rejects unknown keys; builder and
  validator reject/flag absolute path-like fields; duplicate component ids and
  dangling edges fail validation; warnings stay on stderr.

## Determinism

Output is a pure function of the collected files, config, and git metadata:
static reads only, no clock unless `--timestamp`, no execution, no network, and
no random IDs. Sorting/dedupe rules live in one place (the builder), JSON key
order is canonical, Markdown ordering is stable, and redaction tokens are fixed.
Git metadata reports `type`, normalized `remote`, `head`, and `branch` but no
`dirty` state or timestamps; non-repos and unborn repos yield `vcs: null`.
Warnings never affect manifest content. See
[`manifest-schema.md`](manifest-schema.md) for field-level rules and
[`detectors.md`](detectors.md) for detector behavior.
