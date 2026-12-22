# Detectors

Detectors perform static, offline analysis only: no scanned repository code is
executed, no network is used, and no files are written. Every detector receives
a `DetectorContext` (file index, injectable git client, read helpers, redaction,
limits, detector flags, warning callback) and returns components, graph edges,
and optional system hints. See [architecture.md](architecture.md) for the
contract and ownership rules.

## Support matrix

| Ecosystem         | Detection / workspaces                                                                                                                                                                           | Dependencies                                                                                                                                                                               | Routes                                                                                                                                                                                                                                      | Config / env                                                                                                                                                                                                                                                                                 | Database                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Node**          | `package.json`; pnpm/npm/yarn workspace patterns, pnpm catalogs; turbo/nx/lerna; `packageManager` or lockfile inference                                                                          | Declared runtime/dev/optional/peer + dev, pnpm catalog resolution; internal workspace moves + edges; resolved versions from pnpm lockfile importers (v6/v9, including multi-document YAML) | Hono/Express method calls (medium; template interpolation normalized to `:param` low); Express cross-file `app.use(prefix, router)` mount composition; Next App/Pages Router and API routes; TanStack Router file routes (dependency-gated) | Declared names from `.env.schema`/`.env.example`; heuristic `process.env`, `import.meta.env`, `Bun.env`, `Deno.env` references (medium); config keys/profiles/basePath empty                                                                                                                 | Drizzle/Prisma/TypeORM/Sequelize/Knex/Kysely/Mongoose/MikroORM inference; driver-based engine; Drizzle helpers, Prisma models/`@@map`, SQL migration `CREATE TABLE`; migrations `drizzle`/`prisma`/`sql` |
| **Java / Kotlin** | Maven `pom.xml` (parent/properties/modules/profiles/dependencyManagement/local BOMs) and Gradle `settings.gradle[.kts]`/`build.gradle[.kts]` + `libs.versions.toml`                              | Maven coordinates/scopes/managed/imported BOMs; Gradle configurations/catalogs/platforms/project deps; internal module moves + edges                                                       | Spring `@RestController`/`@Controller` class+method mappings, mapping arrays, same-file constants (low), dynamic `:dynamic` (low), static literals high; `src/main` only                                                                    | Spring keys/profiles from `application*`/`bootstrap*` properties/YAML (keys only); profiles from filenames; `server.servlet.context-path` → redacted `basePath`; `@Value`/`@ConfigurationProperties`/`System.getenv` and uppercase `${ENV_NAME}` config placeholders env heuristics (medium) | JPA `@Entity`/`@Table` tables; Flyway SQL under `src/main/resources/db/migration`; engine from JDBC driver dependency only; ORM `jpa`; migrations `flyway`                                               |
| **Python**        | PEP 621 `pyproject.toml`, Poetry `[tool.poetry]`, uv workspace/sources, `requirements*.txt`, `[project.scripts]`/Poetry scripts, `.python-version`; optional Airflow sub-detector                | Declared runtime/dev/optional groups, local path/uv workspace internal edges, requirements owned by deepest component; `apache-airflow` and provider framework fingerprints                | FastAPI/Flask decorators and router composition; classic/TaskFlow Airflow DAGs, tasks/groups, and static `>>`/`<<` dependencies                                                                                                             | `.env.schema`/`.env.example` declared names; `os.getenv`/`os.environ.get`/`os.environ[...]` heuristics; Airflow `AIRFLOW_CONN_*`/static `get_connection` IDs only                                                                                                                            | SQLAlchemy/Alembic facts; Airflow static outlets/inlets, asset schedules, `@asset` outputs, and `AirflowPlugin` subclasses                                                                               |
| **Go**            | `go.mod` (`module`, `go`, `toolchain`, `require` direct/indirect, local/module `replace`), `go.work` (`go`, `use`, `replace`); module/workspace edges                                            | Requires + replaces; local path replacements and same-workspace module requires become internal deps/edges; `go.work` replaces override `go.mod`                                           | gin/echo/chi/fiber router calls with static `.Group("/prefix")`, gorilla `.HandleFunc(...).Methods(...)`, net/http method patterns (`ALL` when method-less)                                                                                 | `.env.schema`/`.env.example` declared names; `os.Getenv`/`os.LookupEnv` heuristics (medium); config empty                                                                                                                                                                                    | SQL migration `CREATE TABLE`; GORM/Ent/Bun ORM; driver/module engine inference; migration markers `golang-migrate`/`goose`/`sql`                                                                         |
| **Rust**          | `Cargo.toml` package, `[workspace] members` (glob expansion), `[workspace.package]` inheritance, `[workspace.dependencies]`, `workspace = true`, path deps, bin targets; `rust-toolchain[.toml]` | Declared runtime/dev/build deps (`[build-dependencies]` classified dev); path/workspace internal deps + edges; crate name honors `package` override                                        | axum `.route("/path", get(...))`, actix-web/Rocket attribute macros and actix `#[route(..., method = ...)]`, gated by framework import signals                                                                                              | `.env.schema`/`.env.example` declared names; `std::env::var`/`env::var_os`/`env!`/`option_env!` heuristics (medium); config empty                                                                                                                                                            | SQL migrations + Diesel `table!` schema tables; Diesel/SeaORM/sqlx ORM; driver/feature-based engine; migrations `diesel`/`sqlx`/`sql`                                                                    |
| **Helm charts**   | Universal enrichment (any ecosystem) detected by `Chart.yaml` files; chart owned by deepest component directory                                                                                  | N/A (chart dependencies are not resolved)                                                                                                                                                  | N/A                                                                                                                                                                                                                                         | `values.yaml` flattened config keys (values discarded); `env:` block `- name:` entries in chart `templates/**/*.yaml` become declared env names (sensitive flag via token rules)                                                                                                             | N/A                                                                                                                                                                                                      |

## Shared behavior

### File index, git, and limits

- Collection prefers `git ls-files -z -co --exclude-standard` (tracked plus
  untracked non-ignored files) using local `git` via `execFile` with `LC_ALL=C`
  and no shell. Tracked entries missing from disk are dropped. Outside git or on
  git failure, a deny-listed fallback walker skips `node_modules`, `.git`,
  `dist`, `build`, `target`, `vendor`, `.next`, `.turbo`, `coverage`, `.cache`
  and never follows symlinks.
- Paths are normalized to relative POSIX paths. Unsafe paths (absolute or `..`)
  are discarded. `include` allowlists and `ignore` globs apply at index time;
  `ignore` wins; `maxFiles` is checked after filtering and failure is fatal
  (`FileLimitError`) rather than truncating.
- `readText`/`readJson` reject deny-listed paths (`DeniedFileError`), return
  `null` for symlinks and binary files (NUL bytes), and throw
  `FileTooLargeError` above `maxFileBytes`. Essential malformed manifests are
  fatal; malformed optional files warn on stderr and are skipped.
- Detectors skip test sources, documentation/example/benchmark fixtures, and
  common build/noise directories where appropriate (for example `venv`,
  `testdata`, `target`, `vendor`, `node_modules`, test paths, and denied build
  paths), gated by per-ecosystem helpers. Node/Python/Rust also skip product
  extraction from tests, docs/examples, fixtures, and benchmark trees so sample
  apps in framework repositories do not become the scanned system's routes,
  tables, or env names.
- Non-Node detectors cap routes at 200 per component with a warning; docs files
  are capped at 100 per component; Markdown display caps long lists (top 10
  runtime deps, 10 docs paths). Node route extraction has no separate cap.

### Universal Helm chart enrichment

`detectHelm` runs after ecosystem detectors and before docs enrichment when
`config.detectors.config` is true:

- Every indexed `Chart.yaml` (outside common noise directories and not denied)
  is parsed as YAML and must contain `apiVersion` or `name`; malformed or
  non-chart files warn and are skipped. Malformed `values.yaml` files warn and
  are skipped.
- For each valid chart: `helm` is added as a `{ name: "helm", version: null,
  basis: "declared" }` framework on the component owning the chart file, and
  `helm` is added to `system.buildSystems`.
- `values.yaml` mapping keys are flattened with dot notation and merged into the
  owning component's `config.keys`; values are never emitted. Arrays are
  represented by their key only (for example `ingress.hosts`).
- Chart templates (`templates/**/*.yaml` / `.yml` inside the chart directory,
  excluding denied files and Helm `{{ ... }}` control lines) are scanned
  line-by-line for indented `env:` blocks; each `- name: NAME` entry becomes an
  `EnvVar` with `basis: "declared"`, source path of the template file, and
  sensitivity from `isSensitiveName`. No template rendering or execution is
  performed, and template values are never emitted.
- Charts with no existing owning component (for example a Helm-only repository)
  still contribute the `helm` build-system hint, but config keys/env names are
  not attached.

### Universal docs enrichment

`detectDocs` runs after all ecosystem detectors when `config.detectors.docs` is
true:

- `docs.readme` for each component is the nearest README in that component
  directory using candidate order `README.md`, `readme.md`, `README`,
  `README.mdx`; otherwise `null`.
- `docs.files` contains documentation files owned by the deepest component
  directory, sorted and capped at 100. Eligible extensions are `.md`, `.mdx`,
  `.markdown`, `.rst`, `.adoc`, `.txt`; files whose lowercase basename equals or
  starts with `readme`, `contributing`, `changelog`, `architecture`, or
  `license` (followed by `.` or end) or that live under a `docs/`/`doc/`
  directory are included. Denied files are excluded.
- `system.description` is derived from the root component README's first
  meaningful paragraph: front matter and fenced code blocks are skipped,
  headings/images/badges/HTML/table/list/quote opening lines are skipped,
  Markdown link/bold/italic/code markers are stripped, whitespace is collapsed,
  and the text is redacted and capped at 280 characters via `formatDescription`.
  README bodies are never copied; only the capped redacted summary is emitted.
- Config `system.description` wins over the README description in the builder
  and is redacted/capped through the same helper.

### Redaction

Free-text emitted fields pass through `redact` from `src/util/redact.ts`
(README descriptions, config descriptions, script values, specifiers, Spring
base path):

- Input is capped at 100,000 characters (`MAX_REDACT_LENGTH`) before pattern
  application. Patterns are bounded/linear to avoid backtracking blowups.
- Order: PEM private-key blocks → sensitive assignments → URL credentials →
  AWS access key (`AKIA...`) → GitHub tokens (`gh*_`/`github_pat_`) → Slack
  tokens (`xox...`) → JWT shapes → home paths (`/home/<user>`, `/Users/<user>`,
  `C:\Users\<user>`) → emails.
- Replacement tokens are fixed: `[REDACTED]` for secrets/tokens/credentials,
  `<email>` for email addresses, `~` for home directory prefixes. Airflow asset
  URIs first lose userinfo, query strings, and fragments, then use this redactor.
- Sensitive assignment detection tokenizes names on non-alphanumerics and
  matches `SECRET(S)`, `TOKEN`, `PASSWORD`, `PASSWD`, `PWD`, `KEY`, `APIKEY`,
  `CREDENTIAL(S)`, `PRIVATE`, `AUTH`, `AUTHORIZATION`, `DSN`; `DATABASE_URL` and
  `CONNECTION_STRING` are always sensitive, and `*_URL` names with
  database-ish tokens (`DATABASE`, `DB`, `MONGO`, `POSTGRES`, `MYSQL`,
  `SQLITE`, `MSSQL`, `REDIS`) are sensitive. This drives the `sensitive` flag
  on env names and redaction of sensitive assignments. It is a deterministic
  guard, not a guarantee against novel secret formats.

### Deny list

Enforced at the `FileIndex` read boundary (basename-based, case-insensitive), so
no detector can read these paths:

- `.env` and `.env.*`, **except** `.env.schema` and `.env.example`, which are
  readable for key-name extraction only; values are discarded by the parser and
  never emitted.
- `.npmrc`, `.pypirc`.
- Extensions `.pem`, `.key`, `.p12`, `.jks`, `.keystore`.
- Basenames starting with `id_rsa`, `credentials`, or `secrets`.

Config files (`.properties`, YAML) are parsed for keys/profiles only; values
are never emitted. Env key sources are recognized by `isEnvKeySource` everywhere
and always parsed for names only.

### Route confidence and `--strict`

- Route items always carry `confidence` and `basis: "heuristic"` (all route
  extraction is static pattern/annotation scanning).
- Confidence meanings:
  - `high` — static literal Spring `@RequestMapping`/method mappings with
    literal class and method paths (and static mapping arrays of literals).
  - `medium` — static string literals in Hono/Express, Next/TanStack file
    routes, Python decorators, Go router/HTTP patterns, Rust axum/actix/Rocket
    attributes, and other literal-only route paths.
  - `low` — template literals with `${...}` normalized to `:param` (Node),
    constants/dynamic expressions or `:dynamic` fallbacks (Spring/Go/Rust),
    dynamic Python paths, etc. Static mount/include prefixes are applied to the
    underlying route without changing its confidence.
- `--strict` removes only items where `basis === "heuristic"` and `confidence
  === "low"`, currently routes and env names. High/medium findings and all
  other fields remain. The builder dedupe/sort still runs before filtering, so
  strict output stays deterministic.

## Ecosystem notes and limitations

### Node

- Markers: `package.json`, `pnpm-workspace.yaml`. Workspace directories come
  from pnpm `packages` patterns and `package.json` `workspaces` (array or
  `{ packages }`), expanded against indexed `package.json` paths. A root with
  workspaces is `workspace-root`; single packages classify by kind rules
  (tool with `bin`, application with server/UI scripts or frameworks, library
  with entry fields or an existing entrypoint file, else unknown). A synthetic
  root is added when manifests exist only in subdirectories.
- Package managers: declared `packageManager` string, else inferred from
  lockfiles/workspace (`pnpm`, `npm`, `yarn`, `bun`). Build systems: `turbo`,
  `nx`, `lerna` marker files.
- Dependencies: runtime = `dependencies` + `optionalDependencies` +
  `peerDependencies` (first-seen), dev = `devDependencies` excluding runtime;
  `catalog:`/`catalog:<name>` resolve from `pnpm-workspace.yaml` catalogs
  (unresolved references warn and keep raw specifier). Dependencies matching a
  workspace package name move to `internal` with a `workspace` edge (self-deps
  stay runtime). pnpm lockfile importers v6/v9 supply `resolved` and set
  `basis: "resolved"`; peer suffixes are stripped, `npm:` aliases resolved,
  `link:`/`file:`/`workspace:`/`portal:`/`catalog:` skipped, malformed/oversized
  lockfiles warn and stay declared-only. Lockfiles containing multiple YAML
  documents are parsed document-by-document and importer maps merged.
- Entrypoints: `main`/`module`/`types`, `bin` values, file-like strings in
  `exports`, and existing root `index.ts`/`index.tsx`/`index.js`/`index.mjs`/
  `index.cjs`, `src/index.ts`/`src/index.js`, or `src/main.ts`/`src/main.js`;
  leading `./` stripped. Language per component: TS extensions → `typescript`,
  else JS extensions → `javascript`, else `null`.
- Frameworks are curated dependency fingerprints (Hono, Express, Fastify, Koa,
  Nest, Next, React/Vue/Svelte/Solid, TanStack routers, Astro, Remix, Vite,
  Vitest, Jest, Playwright, Cypress, Tailwind, Electron, Expo, React Native,
  Nuxt, SvelteKit, Angular) with `basis: "declared"`.
- Routes: Hono/Express extraction is dependency-gated (`hono`/`express`) and
  regex-based over receiver names/expressions. Express static
  `app/router.use("/prefix", targetRouter)` mounts are composed across files
  (ESM default/named imports, CJS require, local and nested router mounts,
  default/named exports, re-export aliases) with cycle guards; dynamic mount
  prefixes are skipped and Hono `.route()` composition is not modeled. Route
  extraction skips tests, docs, examples, benchmarks, fixtures, and build
  output (including `*.test.*`/`*.spec.*`). Next extraction requires `next` in
  deps or `next.config.*`; App Router `app/**`/`src/app/**` (`page`/`route`
  files) and Pages Router `pages/**`/`src/pages/**` including `pages/api/**`
  are supported (dynamic segments → `:name`, catch-all → `*`, groups/pathless
  `_`/`@` handling). TanStack Router
  requires `@tanstack/*-router` and scans `src/routes/**` (or `routes/**`),
  skipping `_`-prefixed/layout/`-` private/test/generated files. Limitations:
  no runtime router composition, advanced Next/TanStack conventions, or
  compiler AST; TanStack layout files named `route.tsx` are not specially
  composed.
- Env: declared keys from `.env.schema`/`.env.example`; heuristics from
  `process.env`, `import.meta.env`, `Bun.env`, `Deno.env.get`/bracket static
  names (dynamic expressions ignored), `confidence: "medium"`, declared wins.
  Heuristic extraction and database source scanning use the same non-product
  path filter as routes.
- Database: ORM/driver inference maps deps to drizzle/prisma/typeorm/sequelize/
  knex/kysely/mongoose/mikro-orm and engines postgresql/mysql/sqlite/mongodb/
  mssql/redis. Tables come from Drizzle helper calls (`sqliteTable`, `pgTable`,
  `mysqlTable`, `libsqlTable`, `mssqlTable`, `singlestoreTable`, `duckdbTable`),
  Prisma `model` blocks (honoring `@@map`, datasource provider engine), and
  `CREATE TABLE` in SQL files under migration/drizzle/sql/db segments; comments
  are stripped and all tables are heuristic. Database is `null` if no
  engine/orm/migrations/tables signal exists. Node config keys/profiles/basePath
  remain empty.

### Java / Kotlin and Spring Boot (`java`)

- Source scanning: annotation ranges and class bodies use linear backward
  modifier/annotation walks and precomputed brace pairs; no unbounded gap regex
  or brace rescans, so large files with nested annotated classes stay bounded.
- Detection: Maven `pom.xml` (using `fast-xml-parser`) supports parent
  inheritance with cycle detection, local property interpolation, `<modules>`,
  `dependencyManagement`, locally available imported BOMs, scopes, and
  `activeByDefault` profiles (non-default profiles warn and are ignored).
  Gradle `settings.gradle[.kts]`/`build.gradle[.kts]` and
  `gradle/libs.versions.toml` are parsed as text/regex (via `smol-toml` for the
  catalog), covering common Kotlin/Groovy DSL plugins, dependencies,
  platforms/BOMs, project dependencies, configurations, toolchains, custom
  `projectDir`, and `rootProject.name`. Gradle-derived facts are
  `basis: "heuristic"`; Maven-derived facts are `basis: "declared"`.
- Components: module directories with Maven `artifactId`/Gradle project name or
  settings root name; Maven modules, Gradle includes, and project dependencies
  create `workspace` edges. A root workspace component synthesizes when modules
  exist; Spring Boot app signals classify `application`, build/JVM modules
  `library`.
- Dependencies: Maven coordinates (`groupId:artifactId`) preserve scope
  (`compile` default; test scopes go to `dev`; other scopes remain runtime),
  resolve versions through explicit declarations, local/parent
  `dependencyManagement`, and local imported BOMs (`managed: true` when managed;
  unresolved versions may have `specifier: null`). Internal Maven modules move
  to `internal` with edges; Gradle project deps become internal with edges and
  platform/BOM declarations are not emitted as runtime deps but mark
  versionless deps managed. External parent/BOM resolution is not possible
  offline.
- Runtime: Java compiler/target/toolchain or Kotlin version from build facts;
  Kotlin language components emit runtime `kotlin` (falling back to Java
  version), Java emits runtime `java`; basis follows Maven/Gradle.
- Frameworks: curated fingerprints for `spring-boot`, `spring-web`,
  `spring-webflux`, `spring-data-jpa`, `spring-security`, `flyway`; Spring
  Boot version from plugin/dependency/property/aggregator facts.
- Spring sub-detector gates: `routes` → controller routes and Spring Boot
  entrypoint signals; `config` → config keys/profiles/basePath and env
  heuristics; `database` → JPA entities/Flyway tables/database info. Non-test
  `src/main` sources are scanned with comment/string masking preserving line
  numbers; same-file constants are evaluated.
- Routes: `@RestController`/`@Controller` class + method mappings, mapping
  arrays, method arrays, same-file constants (low), dynamic expressions
  (`:dynamic` low), static literals high; `framework: "spring"`, source
  `path:line`; route cap 200 per component with warning.
- Config: `application*`/`bootstrap*` `.properties`, `.yml`/`.yaml` files yield
  flattened dotted keys and profiles from filenames; values are discarded except
  `server.servlet.context-path` surfaced as redacted `basePath`. Malformed YAML
  warns and is skipped. Env heuristics derive canonical UPPER_SNAKE names from
  `@Value` placeholders (including defaults), `@ConfigurationProperties`
  prefixes, `System.getenv("...")`, and uppercase `${ENV_NAME}` /
  `${ENV_NAME:default}` placeholders in Spring config files (lowercase
  property references are ignored) (basis heuristic, confidence medium,
  sensitivity by token classification; placeholders retain `path:line` source).
- Database: engine inferred only from JDBC driver dependencies
  (`postgresql`, `mysql-connector-*`, `mariadb-java-client`, `h2`, `mssql-jdbc`,
  `sqlite-jdbc`, `ojdbc*`), never from JDBC URL values; ORM `jpa` when JPA
  signals/entities exist; tables from JPA `@Table(name=...)`/snake_case class
  names and Flyway SQL under `src/main/resources/db/migration/**/*.sql`;
  migrations `flyway`. Liquibase is deferred. Spring config values never leak.

### Python

- Markers: `pyproject.toml`, `requirements.txt`, `uv.lock`, `poetry.lock` (the
  detector also reads `requirements*.txt`). Detection uses `pyproject.toml`
  (PEP 621 `[project]`, Poetry `[tool.poetry]`, uv
  `[tool.uv.workspace]`/`[tool.uv.sources]`), `requirements*.txt`,
  `[project.scripts]`/Poetry scripts, and `.python-version`. Workspace member
  patterns expand indexed manifests; local path/uv workspace sources become
  internal dependencies/edges. Requirements files attach to the deepest owning
  component; test, docs/example, and test-suite-directory requirements are
  ignored (for example `tests/`, `docs/`, `s3tests/`). `-r`/editable options are
  skipped and direct-URL requirements emit only the name. Entrypoints, routes,
  env heuristics, SQLAlchemy tables, and migrations skip tests and
  documentation/example trees (`docs/`, `docs_src/`, `examples/`, etc.).
- Dependencies: PEP 621 optional dependency groups named dev/test/lint/docs/
  typing go to `dev`, other extras to `runtime`; Poetry `python` constraint
  skipped; internal/local workspace deps become internal edges; malformed root
  manifest fatal, malformed nested manifests warn and skip. No lockfile
  resolution (`poetry.lock`/`uv.lock` not parsed).
- Runtime: `.python-version` preferred over `requires-python`, basis declared;
  ORM/driver/package-manager inference (`uv`, `poetry`, `pip`), frameworks
  curated (FastAPI, Flask, Django, Starlette, Uvicorn, Gunicorn, Hypercorn,
  Pydantic, Celery, pytest, ruff, black, mypy). `buildSystems` empty.
- Routes: FastAPI `@app.get`/`@router.post`-style decorators and Flask
  `@app.route(..., methods=[...])`; static `APIRouter(prefix=...)` and
  `Blueprint(url_prefix=...)` composition; comments/docstrings masked; static
  literals medium, dynamic/constant paths low with `:dynamic` fallback.
  FastAPI `include_router(router, prefix="/...")` calls are composed across
  modules for absolute `from pkg... import ...` / `import pkg... as ...`
  imports, aliases, nested includes, and static prefixes; relative imports,
  dynamic prefixes, and nested Flask blueprints across modules are not modeled.
  Cap 200 routes per component.
- Env: `.env.schema`/`.env.example` declared names; `os.getenv`,
  `os.environ.get`, `os.environ[...]` heuristics (medium). Config keys empty.
- Database: SQLAlchemy `__tablename__` tables, Alembic/migration SQL
  `CREATE TABLE`; ORM sqlalchemy/sqlmodel/peewee/tortoise/django; engine from
  driver packages and priority; migrations `alembic`/`sql`. SQLAlchemy
  declarative `Table(...)` outside `__tablename__` is not detected.

### Airflow (`airflow`, inside `python`)

- Gating and ownership: `detectors.airflow` defaults to `true` but extraction
  runs only when the Python detector is also enabled. `--stack python` enables
  both; other stack selections disable Airflow, and `--stack airflow` is invalid.
  Existing `routes`/`database`/`config` flags keep their independent behavior.
  Airflow uses the same deepest-component ownership, product-source exclusions,
  deny-list reads, binary handling, and file-size limits as other Python source
  extractors. Tests, docs/examples, noise, and build directories are skipped.
- Frameworks: declared `apache-airflow` and `apache-airflow-providers-*`
  dependencies become framework fingerprints only while the Airflow flag is
  enabled. Dependencies themselves remain visible when it is disabled. If DAG,
  plugin, or connection facts are found without a declared Airflow dependency,
  a heuristic `apache-airflow` framework with null version is added.
- DAGs and entrypoints: classic `DAG(...)`, aliased constructors, `with
  DAG(...) as dag`, `dag = DAG(...); with dag:`, and `dag=` task ownership are
  supported alongside TaskFlow `@dag`, `@task` (including decorator variants
  such as `@task.branch`, `@task.virtualenv`, and `@task.stub`), `@task_group`,
  and `@asset`. DAG IDs come from static arguments or decorated function names;
  operator task IDs come from `task_id`, and TaskFlow IDs from `task_id` or
  function names. `*Operator`/`*Sensor` constructors include Airflow, provider,
  third-party, local, and import-aliased operator classes, plus
  `.partial(...).expand(...)`/`expand_kwargs`/`map` chains. TaskFlow operators
  are `@task`/`@asset`. Standalone `@asset` functions are represented as
  asset-backed DAGs. Relevant files under `dags/` or `src/dags/` become
  entrypoints only when a DAG was statically found.
- Schedules and dependencies: static `schedule`/`schedule_interval` strings are
  emitted; dynamic and asset-based schedules have `schedule: null`. Static `>>`
  and `<<` expressions resolve identifiers, TaskFlow calls, task-group members,
  task-group context-manager variables, and lists. Same-file task-group
  decorators and `with TaskGroup(...)` blocks include their statically defined
  tasks. Implicit TaskFlow/XCom argument references (including `.expand`/`.map`
  variables, `.output` references, and chained mapped operator arguments) add
  static `from -> to` dependencies without evaluating callables.
- Assets: operator/TaskFlow `outlets=[...]` produce assets, `inlets=[...]`
  consume them with `via: "inlet"`, and asset-based `schedule=[...]` consumes
  them with `via: "schedule"`. Implicit `@asset` outputs use the function name
  with null URI/group unless static decorator arguments provide them. `Asset`,
  Airflow 2.x `Dataset`, `AssetAlias`, and `DatasetAlias` constructors, same-file
  constants, and import aliases are supported. Repeated produced assets merge
  their sorted producer task IDs. Assets stay under `components[].airflow` and
  never create workspace graph edges.
- Plugins and connections: `AirflowPlugin` subclasses produce plugin names.
  `AIRFLOW_CONN_*` names produce lowercase connection IDs, and static
  `get_connection("...")` calls preserve their literal ID. Only IDs/names are
  emitted; connection values are never collected.
- Safety and dynamic skips: URI userinfo, query strings, and fragments are
  stripped before the shared redactor runs. F-strings, Jinja URIs, computed or
  dynamically concatenated values, computed inlet/outlet collections, dynamic
  DAG/task IDs, unresolved cross-file asset instances/aliases, and runtime DAG
  factories are skipped. Dynamic schedules alone still yield a DAG with a null
  schedule. No Python module is imported or executed. Tasks created only by
  custom runtime task-function libraries (for example Astro SDK `aql.*` calls)
  and custom task-group classes whose expansion is not statically visible are
  not guessed.
- Scope: this pass targets typical Airflow DAG/application repositories and
  common static layouts, not every dynamic Airflow metaprogramming pattern.
  Hardening against the upstream `apache/airflow` monorepo, broader cross-file
  resolution, custom executor semantics, and generated tasks/deps is deferred.

### Go

- Markers: `go.mod`, `go.work`. `go.mod` parses `module`, `go`, `toolchain`,
  `require` (direct/indirect with `scope`), and `replace` (local/module);
  `go.work` parses `go`, `use` directories, and `replace` (overrides `go.mod`).
  Local path replacements and same-workspace module requires become internal
  deps/edges; malformed root `go.mod` is fatal, nested manifests/`go.work` warn
  and skip. `go.work` `use` supports directories (no globs).
- Runtime: `toolchain` preferred over `go`, basis declared. Package/build
  managers and build systems `go`. Frameworks by module path prefix: `gin`,
  `echo`, `chi`, `fiber`, `gorilla-mux`; versions from `require` (no `go.sum`).
- Routes: gin/echo/chi/fiber router method calls with static `.Group("/prefix")`
  composition, gorilla `.HandleFunc(...).Methods(...)`, net/http
  `HandleFunc("GET /path")`/method-less patterns (`ALL`); comment masking;
  router receivers recognized from known/assigned/parameter/common names, gated
  by framework imports. Nested chi `Route`/`Group` closures and middleware
  composition are not composed; gorilla scanning is line-oriented. Cap 200
  routes per component.
- Env: `.env.schema`/`.env.example` declared names; `os.Getenv`/`os.LookupEnv`
  heuristics (medium). Config keys empty.
- Database: SQL migration `CREATE TABLE` tables; ORM gorm/ent/bun; engine from
  module/driver patterns with priority (postgresql, mysql, sqlite, mongodb,
  mssql, redis); migration tool `golang-migrate`, `goose`, or `sql`; GORM
  struct table tags are not extracted. Entrypoints detect `package main` +
  `func main()`.

### Rust

- Markers: `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` (and
  `rust-toolchain`). `Cargo.toml` parser covers `[package]`, `[workspace]
  members` glob expansion, `[workspace.package]` inheritance, `[workspace.
  dependencies]`, `workspace = true`, path dependencies, dev/build deps
  (`[build-dependencies]` classified dev), bin targets, and toolchain fallback.
  Local path/workspace internal deps become edges; nested Cargo workspaces
  select the nearest ancestor workspace; malformed root `Cargo.toml` fatal,
  nested warn and skip. `[target.'cfg(...)'.dependencies]` and implicit
  optional feature deps are not modeled.
- Runtime: `rust-toolchain[.toml]` channel preferred, then package
  `rust-version`, reported as runtime `rust` (basis declared). Cargo is reported
  as package manager/build system. Frameworks by crate name: axum, actix-web,
  rocket, warp, tide, tonic, tower, tower-http, tokio, leptos, yew, dioxus.
- Routes: axum `.route("/path", get(...))`, actix-web/Rocket `#[get("/path")]`
  style macros and actix `#[route(..., method = ...)]`, gated by per-file
  framework imports; comments masked and `#[cfg(test)]` truncated. axum `nest`
  prefixes and multi-method chains (`.route("/x", get(a).post(b))`) yield only
  the first method. Cap 200 routes per component.
- Env: `.env.schema`/`.env.example` declared names; `std::env::var`,
  `env::var_os`, `env!`, `option_env!` heuristics (medium). Config keys empty.
- Database: SQL migration tables and Diesel `table!` schema macro tables
  (targets `schema.rs`/`*/schema/*`); ORM diesel/sea-orm/sqlx; engine from
  crate/driver and sqlx/diesel/diesel-async/sea-orm feature flags with
  priority; migration tool `diesel`/`sqlx`/`sql`. Migration SQL is collected for
  workspace member examples as well as library/application crates (tests and
  benches remain skipped).

## Cross-ecosystem limitations

- All source analysis is static regex/text/lightweight parsing, not compiler or
  AST resolution; dynamic constructs, meta-programming, and cross-file constant
  propagation are generally out of scope.
- Lockfile resolution is pnpm-only in v1; other ecosystems report declared
  workspace versions with `resolved: null`.
- Route extraction is intentionally heuristic. Express router mounts and
  FastAPI `include_router` prefixes are composed for common static patterns;
  Hono composition, chi nested closures, Rust axum `nest`, and other convention
  plugins may still be missed. Treat `basis`/`confidence` as part of
  the contract and use `--strict` when low-confidence noise is undesirable.
- Redaction and deny-list checks are deterministic best-effort safeguards;
  never assume a scanner output is safe to publish if unknown secret-like
  literals exist outside denied files.
- Default `limits.maxFileBytes` is 1,048,576 bytes; large lockfiles or source
  files are skipped with warning (or fail if essential). Use CLI overrides for a
  specific scan when appropriate.
