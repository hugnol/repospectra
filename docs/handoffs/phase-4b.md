# Phase 4b handoff

Status: complete (2026-12-18)

Summary: Implemented and registered the Python, Go, and Rust ecosystem
detectors. Each detector provides manifest components, declared dependencies
and workspace/internal graph edges, runtime versions, curated framework
fingerprints, static route extraction, environment-variable names, and SQL
migration/ORM table facts with provenance and no leaked values. Three parallel
subagents were launched for Python/Go/Rust; all hit the workspace free usage
limit before writing code, so the main session implemented, tested, and
verified all three directly. Implementation followed the same detector
conventions as the Node and Java phases.

## Files added

### Python (`src/detect/ecosystems/python/`)

- `common.ts` — path helpers, noise/test filters, SQL comment stripping and
  `CREATE TABLE` extraction.
- `manifest.ts` — `pyproject.toml` parser (PEP 621 `[project]`, Poetry
  `[tool.poetry]`, uv `[tool.uv.workspace]` / `[tool.uv.sources]`,
  `[project.scripts]`/Poetry scripts, `requirements*.txt`), workspace member
  expansion, local path/workspace source resolution, internal edges, runtime
  `.python-version` inheritance, requirements ownership.
- `frameworks.ts` — curated framework fingerprints (`fastapi`, `flask`,
  `django`, `starlette`, `uvicorn`, `gunicorn`, `hypercorn`, `pydantic`,
  `celery`, `pytest`, `ruff`, `black`, `mypy`), Python runtime, SQLAlchemy/
  SQLModel/Peewee/Tortoise/Django ORM signals, driver-based engine inference.
- `routes.ts` — FastAPI/Flask decorator extractor (`@app.get(...)`,
  `@router.post(...)`, Flask `@app.route(..., methods=[...])`), static
  `APIRouter(prefix=...)` / `Blueprint(url_prefix=...)` composition, comment
  and docstring masking, receiver-to-framework mapping.
- `env.ts` — `.env.schema`/`.env.example` declared names plus
  `os.getenv`/`os.environ.get`/`os.environ[...]` heuristic names.
- `database.ts` — SQLAlchemy `__tablename__` extraction, Alembic/migration SQL
  table extraction, Alembic marker.
- `index.ts` — `detectPython(context)` / `pythonDetector` (`id: "python"`).
- `tests/fixtures/python-uv/` — uv workspace fixture (PEP 621 root + `packages/api`
  FastAPI/SQLAlchemy/Alembic app + `packages/core` pydantic library, declared
  env keys, heuristic env usage, test/venv decoys, denied sentinel files).
- `tests/python.test.ts` — fixture acceptance/no-leak, determinism, strict
  filtering, malformed root/nested manifests, Flask/requirements/Poetry
  coverage, detector flag gating.

### Go (`src/detect/ecosystems/go/`)

- `common.ts` — path/noise/test helpers, SQL table extraction.
- `manifest.ts` — `go.mod` parser (`module`, `go`, `toolchain`, `require`
  direct/indirect, `replace` local/module) and `go.work` parser (`go`, `use`,
  `replace`); workspace member/use edges; local-path replacements and
  same-workspace module requires become internal dependencies with edges;
  `go.work` replacements override `go.mod`; malformed root `go.mod` fatal,
  nested manifests/`go.work` warn and skip.
- `frameworks.ts` — `gin`, `echo`, `chi`, `fiber`, `gorilla-mux` fingerprints,
  Go runtime (`toolchain`/`go`), GORM/Ent/Bun ORM detection, driver-based
  engine inference (pgx/lib/pq, mysql drivers, sqlite drivers, mssql, mongo,
  redis), migration tool markers (`golang-migrate`, `goose`, `sql`).
- `routes.ts` — gin/echo/chi/fiber router method calls with static
  `.Group("/prefix")` composition, gorilla `.HandleFunc(...).Methods(...)`, and
  net/http `HandleFunc("GET /path")`/method-less patterns, with comment masking.
- `env.ts` — `.env.schema`/`.env.example` declared names plus
  `os.Getenv`/`os.LookupEnv` heuristics.
- `database.ts` — migration SQL `CREATE TABLE` extraction.
- `index.ts` — `detectGo(context)` / `goDetector` (`id: "go"`), `package main`
  and `func main()` entrypoint detection.
- `tests/fixtures/go-mod/` — Go module fixture (gin routes with groups and
  dynamic constant, GORM/Postgres/pgx deps, local `replace` internal module,
  SQL migration, declared/heuristic env, test/testdata decoys, denied sentinels).
- `tests/go.test.ts` — fixture acceptance/no-leak, determinism, strict,
  malformed root/nested/`go.work`, `go.work` use/replace/workspace resolution,
  chi/fiber/gorilla/net/http route coverage, flag gating.

### Rust (`src/detect/ecosystems/rust/`)

- `common.ts` — path/noise/test helpers, SQL table extraction.
- `cargo.ts` — `Cargo.toml` parser (`[package]`, `[workspace] members` glob
  expansion, `[workspace.package]` inheritance, `[workspace.dependencies]`,
  `workspace = true`, path dependencies, dev/build dependencies, bin targets,
  `rust-toolchain[.toml]` fallback), component/synthesized root handling,
  local path/workspace internal deps and edges, entrypoint candidates.
  Malformed root `Cargo.toml` fatal, nested warn and skip.
- `frameworks.ts` — curated crate fingerprints (`axum`, `actix-web`, `rocket`,
  `warp`, `tide`, `tonic`, `tower`, `tower-http`, `tokio`, `leptos`, `yew`,
  `dioxus`), Rust runtime, Diesel/SeaORM/sqlx ORM detection, driver/feature
  engine inference.
- `routes.ts` — axum `.route("/path", get(...))` extraction, actix-web/Rocket
  `#[get("/path")]`-style and actix `#[route(..., method = ...)]` macros,
  comment masking and `#[cfg(test)]` truncation.
- `env.ts` — `.env.schema`/`.env.example` declarations plus
  `std::env::var`/`env::var_os`/`env!`/`option_env!` heuristics.
- `database.ts` — SQL migration and Diesel `table!` schema extraction.
- `index.ts` — `detectRust(context)` / `rustDetector` (`id: "rust"`).
- `tests/fixtures/rust-workspace/` — Cargo workspace fixture (root workspace +
  `crates/app` axum/sqlx/Postgres app + `crates/shared` library, toolchain
  file, migrations, declared/heuristic env, `cfg(test)`/integration decoys,
  denied sentinels).
- `tests/rust.test.ts` — fixture acceptance/no-leak, determinism, strict,
  malformed root/nested manifests, actix-web/Rocket/Diesel coverage, flag gating.

### Shared files changed

- `src/detect/registry.ts` — registers `goDetector` and `pythonDetector` in
  addition to `rustDetector` (ordered `go`, `java`, `node`, `python`, `rust`).
- `docs/plan.md` — Phase 4b checkboxes checked; progress row set to
  `complete (2026-12-18)`.
- `docs/handoffs/phase-4b.md` — this handoff.

No schema, renderer, CLI, config, or builder changes were required in this
phase.

## Public interfaces

- `pythonDetector: EcosystemDetector` (`id: "python"`), `detectPython(context)`.
  Exports: `parsePython`, `parseRequirement`, `normalizePackageName`,
  `detectFrameworks`, `detectRuntime`, `inferOrm`, `inferDatabaseEngine`,
  `scanRoutes`, `maskPython`, `detectEnv`, `extractSqlAlchemyTables`,
  `extractSqlMigrationTables`, `isSqlMigration`, `buildDatabaseInfo`,
  `migrationTool`.
- `goDetector: EcosystemDetector` (`id: "go"`), `detectGo(context)`.
  Exports: `parseGo`, `parseGoModText`, `parseGoWorkText`, `parseGoReplaceLine`,
  `isLocalReplacement`, `detectFrameworks`, `detectRuntime`, `inferOrm`,
  `inferDatabaseEngine`, `migrationTool`, `scanRoutes`, `maskGoComments`,
  `detectEnv`, `isMigrationSql`, `extractMigrationTables`, `buildDatabaseInfo`.
- `rustDetector: EcosystemDetector` (`id: "rust"`), `detectRust(context)`.
  Exports: `parseCargo`, `allDependencies`, `dependencyCrateName`,
  `detectFrameworks`, `detectRuntime`, `inferOrm`, `inferDatabaseEngine`,
  `scanRoutes`, `maskRustComments`, `detectEnv`, `isMigrationSql`,
  `isDieselSchemaFile`, `extractDieselTables`, `buildDatabaseInfo`,
  `migrationTool`.

## Decisions

- Provenance: all declared/workspace-resolved dependencies, frameworks, and
  runtime facts use `basis: "declared"`. Routes, env heuristics, and tables use
  `basis: "heuristic"`; heuristic env requires `confidence` and uses
  `"medium"`. Static route literals are `medium`; dynamic/constant/dynamic
  group paths are `low`, normalized to `:dynamic` (with static group/router
  prefix preserved).
- Component identity: POSIX relative directories (`"."` root); workspace roots
  aggregate member edges; a synthetic root component is added when manifests
  live only in subdirectories or when sources exist without a build manifest.
  Root is always emitted by builder; detectors emit synthetic root explicitly
  when needed for workspace aggregation.
- Python: PEP 621 optional-dependency groups named dev/test/lint/docs/typing go
  to `dev`, other extras go to `runtime`; Poetry `python` constraint skipped;
  local path/uv workspace sources become internal edges; requirements files are
  attached to the deepest owning component; `-r`/editable options skipped;
  direct-URL requirements emit only the name; `.python-version` preferred over
  `requires-python` for runtime version; package managers report `uv`,
  `poetry`, or `pip` based on workspace/sources/Poetry/requirements signals;
  `buildSystems` remains empty (build backends not parsed in this phase).
- Go: dependency entries include `scope: "direct" | "indirect"`; `replace`
  local paths are resolved relative to the declaring file (`go.mod` dir or
  `go.work` dir); same-workspace module requires become internal deps/edges;
  module path is the component name and root package name/system id; local
  path replacement to a scanned module yields an internal edge even outside a
  `go.work`; routers are accepted only when a framework import signal exists
  and the receiver is a recognized router/group variable; net/http patterns
  without a method register `ALL`.
- Rust: dependency names use the actual crate name (`package` override when
  present); `[build-dependencies]` are classified as dev; workspace package
  fields (`version.workspace = true`, etc.) inherit from
  `[workspace.package]`; runtime prefers `rust-toolchain[.toml]` channel then
  package `rust-version`, reported as runtime `rust`; axum `.route`/actix/
  Rocket attribute routes are gated by per-file framework import signals;
  Diesel `table!` schema macros and migration SQL contribute tables; generated
  component names use package names with directory fallbacks.
- Safety/limits: all three detectors use only `context.files`/`context.read`,
  skip denied files and common noise directories (`venv`, `testdata`, `target`,
  `vendor`, `node_modules`, etc.), skip test sources, cap routes at 200 per
  component with a warning, use POSIX relative paths, deterministic sorting,
  and never execute code or use the network.

## Verification

- `pnpm format` — clean (147 files checked).
- `pnpm lint` — passed (`biome check .`, 147 files).
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm test` — 130 tests, 21 suites, 130 pass, 0 fail.
- `pnpm build` — passed (`dist/cli.js`, 337.51 kB / 78.27 kB gzip).
- Built-CLI smoke under `/tmp/opencode` for `tests/fixtures/python-uv`,
  `tests/fixtures/go-mod`, `tests/fixtures/rust-workspace`:
  - `scan --format json --stdout` exit 0 with empty stderr; `validate` reports
    valid `schemaVersion 1`.
  - `scan --format json --stdout --strict` exit 0; validate passed; low
    confidence dynamic routes dropped.
  - `scan --format markdown --stdout` exit 0; Markdown sizes 2613/1692/1986
    bytes.
  - Summary counts: python-uv 3 components / 5 routes / 3 tables / 8 env;
    go-mod 2 components / 5 routes / 2 tables / 6 env; rust-workspace
    3 components / 4 routes / 2 tables / 6 env.
  - No sentinel values leaked; no generated `repospectra.*` or config files
    left in repo/fixtures; all changes uncommitted.

## Known limitations

- No lockfile resolution in this phase: `uv.lock`, `poetry.lock`, `go.sum`,
  and `Cargo.lock` are not parsed; versions remain declared/workspace versions
  with `resolved: null`.
- Python build backends/build systems are not emitted (`buildSystems: []`);
  `requirements` includes (`-r`) and editable/local requirement specs are
  skipped; uv `include_router(..., prefix=...)` prefix composition, Flask
  blueprints nested across modules, and router decorators on imported symbols
  are not modeled; config keys/profiles/basePath remain empty; database engine
  inference is dependency-driven only (SQLite via stdlib `sqlite3` without a
  driver package is not inferred); SQLAlchemy `Table(...)` declarative tables
  outside `__tablename__` are not detected.
- Go go.work `use` supports directories (no globs); receiver recognition for
  router calls uses known/assigned/parameter names plus common seeds and may
  miss unusual custom receivers; chi nested `Route`/`Group` closures and
  middleware composition are not composed into prefixes; gorilla scanning is
  line-oriented; Go framework/module versions come from `require` (no `go.sum`
  verification); database tables come from SQL migrations only (no GORM struct
  table tags); ORM detection supports gorm/ent/bun; `buildSystems` is `go`
  alongside `packageManagers`.
- Rust workspace `[target.'cfg(...)'.dependencies]` and implicit optional
  feature deps are not modeled; nested Cargo workspaces select the nearest
  ancestor workspace; Cargo `[[bin]]` entrypoint resolution handles explicit
  paths and `src/bin/*.rs`; axum `nest` prefixes and multi-method route chains
  (`.route("/x", get(a).post(b))`) yield only the first method; actix/Rocket
  macros are detected only when the file has matching framework imports; Diesel
  schema extraction targets `schema.rs`/`*/schema/*` files containing
  `table!`; Rust config keys/profiles/basePath are empty.
- Shared: route extraction is intentionally heuristic text/regex scanning (no
  compiler/AST); route cap 200 per component; runtime version strings preserve
  declared formats (e.g. `>=3.11`, `go1.22.3`, `1.79.0`); system package
  managers/build systems differ per ecosystem; fixtures under
  `tests/fixtures/` are excluded from `tsc` and linted by Biome.

## Next phase needs (Phase 5 — docs, golden test, real-world smoke)

- Read `AGENTS.md`, `docs/plan.md`, all existing handoffs
  (`phase-1.md`, `phase-2.md`, `phase-3.md`, `phase-3b.md`, `phase-4a.md`,
  this handoff), and current code/tests.
- Fill documentation placeholders: `README.md`, `docs/architecture.md`,
  `docs/manifest-schema.md`, `docs/detectors.md`, `docs/testing.md`, and ADRs
  under `docs/decisions/` (`0001`–`0004`), documenting config semantics
  (including `include` and `system.description`), detectors, schema fields
  (including additive `runtime`/`runtimes`, `docs.files`, `Table.basis`,
  `EnvVar.confidence`), provenance/confidence, redaction/deny-list, and
  limitations.
- Add a golden manifest fixture test (byte-stable JSON/Markdown for one fixture;
  update existing golden expectations carefully if format changes).
- Real-world smoke: scan `/home/hugnol/Projects/home-tracker` read-only using
  `--format json --stdout` (or temp output under `/tmp/opencode`), never
  reading `.env*`/credentials/secrets files and never leaving generated files
  in that repo; review output for correctness/noise and record findings.
- Final verification: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`,
  and scan/validate/`--strict` smoke; update `docs/plan.md` and write
  `docs/handoffs/phase-5.md`.
- Do not commit or push unless the user asks.
