# repospectra

[![CI](https://github.com/hugnol/repospectra/actions/workflows/ci.yml/badge.svg)](https://github.com/hugnol/repospectra/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-5FA04E.svg)](https://nodejs.org/)

Standalone CLI that scans a repository and emits a deterministic manifest
(`repospectra.json` + `repospectra.md`) describing the system for downstream
indexing, search, and Q&A. The manifest is the product: `repospectra` does not
push, embed, store, or query anything.

## Supported stacks

Static, offline detection across these ecosystems. See
[docs/detectors.md](docs/detectors.md) for exact fingerprints, provenance, and
known limitations.

| Stack                              | Build & workspace detection                                                                                                                | Frameworks & tooling                                                                                                                                                                                | Route extraction                                                                                                      | Data & databases                                                                                                        | Config & env                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Node / TypeScript / JavaScript** | `package.json`; npm/pnpm/yarn workspaces; pnpm catalogs; turbo, nx, lerna; package manager and lockfile inference (pnpm resolved versions) | Hono, Express, Fastify, Koa, Nest, Next, React, Vue, Svelte, Solid, TanStack Router, Astro, Remix, Vite, Vitest, Jest, Playwright, Tailwind, Electron, Expo, React Native, Nuxt, SvelteKit, Angular | Hono and Express method calls, Express mount prefixes, Next App/Pages Router (including `src/`), TanStack file routes | Drizzle, Prisma, TypeORM, Sequelize, Knex, Kysely, Mongoose, MikroORM; PostgreSQL, MySQL, SQLite, MongoDB, MSSQL, Redis | `.env.schema`/`.env.example`; `process.env`, `import.meta.env`, `Bun.env`, `Deno.env`; Helm charts                                                                                 |
| **Java / Kotlin**                  | Maven modules, parents, BOMs, properties and default profiles; Gradle Groovy/Kotlin DSL; version catalogs                                  | Spring Boot, Spring Web/WebFlux, Spring Data JPA, Spring Security, Flyway                                                                                                                           | Spring `@RestController`/`@Controller` class and method mappings, mapping arrays                                      | JPA entities/`@Table`, Flyway SQL migrations, JDBC-driver engine inference                                              | Spring `application*`/`bootstrap*` properties and YAML keys/profiles, context path, `@Value`, `@ConfigurationProperties`, `System.getenv`, `${ENV_NAME}` placeholders; Helm charts |
| **Python**                         | PEP 621 `pyproject.toml`, Poetry, uv workspaces, `requirements*.txt`, project scripts, `.python-version`                                   | FastAPI, Flask, Django, Starlette, Uvicorn, Gunicorn, Hypercorn, Pydantic, Celery, pytest, ruff, black, mypy                                                                                        | FastAPI/Flask decorators, `APIRouter`/`Blueprint` prefixes, cross-module FastAPI `include_router` composition         | SQLAlchemy, SQLModel, Peewee, Tortoise and Django ORM inference; Alembic/SQL migrations                                 | `.env.schema`/`.env.example`; `os.getenv`, `os.environ.get`, `os.environ[...]`; Helm charts                                                                                        |
| **Go**                             | `go.mod`, `go.work`, toolchain, require/replace directives, module and workspace edges                                                     | Gin, Echo, Chi, Fiber, Gorilla Mux, net/http                                                                                                                                                        | Router calls, static groups, Gorilla `.Methods`, net/http method patterns                                             | GORM, Ent, Bun; SQL migrations; golang-migrate/goose; driver engine inference                                           | `.env.schema`/`.env.example`; `os.Getenv`, `os.LookupEnv`; Helm charts                                                                                                             |
| **Rust**                           | Cargo package/workspace members and globs, workspace inheritance/dependencies, path dependencies, bin targets, `rust-toolchain[.toml]`     | Axum, Actix Web, Rocket, Warp, Tide, Tonic, Tower, Tower HTTP, Tokio, Leptos, Yew, Dioxus                                                                                                           | Axum `.route(...)`, Actix Web and Rocket attribute macros/routes                                                      | Diesel, SeaORM, SQLx; Diesel `table!` schemas and SQL migrations; crate/feature engine inference                        | `.env.schema`/`.env.example`; `std::env::var`, `env!`, `option_env!`; Helm charts                                                                                                  |
| **Helm (cross-stack)**             | `Chart.yaml` on any supported component                                                                                                    | Helm                                                                                                                                                                                                | —                                                                                                                     | —                                                                                                                       | `values.yaml` flattened config keys (values discarded), template `env:` names                                                                                                      |

## Requirements

- Runtime: Node `>=20` for the built CLI (`dist/cli.js`).
- Development: Node `>=22.6` for native TypeScript type stripping used by
  `pnpm test` and `pnpm dev`.
- Package manager: pnpm.

## Install and build

```bash
pnpm install
pnpm build
node dist/cli.js --help
```

`pnpm build` emits `dist/cli.js` with the `repospectra` bin entry. You can also
run `pnpm link --global` to invoke `repospectra` directly, or use
`node src/cli.ts` / `pnpm dev` during development.

## Usage

```text
repospectra scan [dir] [options]
repospectra init [dir] [--force]
repospectra validate <file>
repospectra --version
repospectra --help
```

### `scan`

`scan` defaults to `.`, loads `repospectra.config.json` from the scan root if
present, and writes JSON and Markdown outputs (`repospectra.json`,
`repospectra.md`) under the configured output directory.

| Option                 | Behavior                                                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config <file>`      | Use an explicit config file, resolved relative to the current working directory. Must exist.                                                                                                                                              |
| `--format <list>`      | Comma-separated formats (`json`, `markdown`), in output order. Repeatable; duplicates are removed keeping first occurrence. Uses the configured path for that format when present, otherwise `repospectra<extension>` under `output.dir`. |
| `--out <path>`         | Write one selected format to a single path relative to the scan root. Requires exactly one effective output (pair with `--format <one>` under the two-output default).                                                                    |
| `--stdout`             | Print rendered output to stdout and skip all file writes. Multiple formats concatenate in effective order with no separator. Cannot be combined with `--out` or `--check`.                                                                |
| `--timestamp`          | Include `generatedAt` (ISO UTC) in the manifest. Omitted by default for deterministic output.                                                                                                                                             |
| `--check`              | Render in memory and compare exact bytes with the files on disk. Never writes. Exit `1` if any output is missing or stale.                                                                                                                |
| `--strict`             | Omit low-confidence heuristic findings (only `basis: "heuristic"` + `confidence: "low"` routes and env names; high-confidence findings and all other fields stay).                                                                        |
| `--max-files <n>`      | Override `limits.maxFiles` for this run. Must be a positive safe integer.                                                                                                                                                                 |
| `--max-file-bytes <n>` | Override `limits.maxFileBytes` for this run. Must be a positive safe integer.                                                                                                                                                             |

Missing/invalid option values are usage errors (exit `1`). Unknown formats are
config errors (exit `2`). Diagnostics and warnings go to stderr only; `--stdout`
writes rendered output to stdout.

### `init`

```bash
repospectra init [dir] [--force]
```

Creates `<dir>/repospectra.config.json` with the default config. The target
directory must already exist. An existing config is never overwritten without
`--force`. `init` never scans or executes anything.

### `validate`

```bash
repospectra validate <file>
```

Parses and validates a manifest file with the strict v1 schema, referential
integrity checks (duplicate component ids, dangling graph edges), and absolute
path checks. Valid input exits `0`; malformed/unreadable/invalid input prints
issues to stderr and exits `2`.

### Exit codes

- `0` — success (including valid `validate`, fresh `--check`, `--help`,
  `--version`).
- `1` — usage errors, fatal scan/render/file-limit errors, stale or missing
  `--check` outputs, or `init` refusing to overwrite.
- `2` — invalid config, unknown output format, or invalid/unreadable manifest in
  `validate`.

## Configuration

`repospectra` reads an optional, strict-JSON config from
`<scan-root>/repospectra.config.json` (or `--config <file>`). Unknown keys,
unknown formats/detector names, invalid globs, and output paths escaping the
scan root fail with exit `2`. All sections are optional; `repospectra init`
writes a minimal config with default output, detectors, `ignore`, and limits.

```json
{
	"system": {
		"id": "example-id",
		"name": "Example ID",
		"description": "Example system description."
	},
	"output": {
		"dir": ".",
		"files": [
			{ "format": "json", "path": "repospectra.json" },
			{ "format": "markdown", "path": "repospectra.md" }
		]
	},
	"detectors": {
		"node": true,
		"java": true,
		"python": true,
		"go": true,
		"rust": true,
		"routes": true,
		"database": true,
		"config": true,
		"docs": true
	},
	"include": ["package.json", "pnpm-workspace.yaml", "apps/**", "packages/**"],
	"ignore": ["generated/**"],
	"limits": { "maxFiles": 20000, "maxFileBytes": 1048576 }
}
```

| Field                 | Default                              | Purpose                                                                                                       |
| --------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `system.id`           | Git remote → package name → dir name | Predefined system identifier.                                                                                 |
| `system.name`         | Package name → dir name              | Predefined display name.                                                                                      |
| `system.description`  | Root README paragraph → `null`       | Predefined summary; redacted and capped at 280 chars.                                                         |
| `output.dir`          | `.`                                  | Output directory relative to the scan root.                                                                   |
| `output.files`        | JSON + Markdown defaults             | Ordered `{ format, path }` output targets.                                                                    |
| `detectors.*`         | all `true`                           | Ecosystem (`node`, `java`, `python`, `go`, `rust`) and shared (`routes`, `database`, `config`, `docs`) flags. |
| `include`             | `[]` (all paths)                     | Optional POSIX-glob allowlist; no `!` negation.                                                               |
| `ignore`              | `[]`                                 | Ordered exclusion globs; wins over `include`; `!` re-includes.                                                |
| `limits.maxFiles`     | `20000`                              | Fatal if exceeded after filtering (exit `1`).                                                                 |
| `limits.maxFileBytes` | `1048576`                            | Per-file read cap; optional files skip with warning.                                                          |

See [docs/configuration.md](docs/configuration.md) for the complete field
reference, identity precedence, detector flags, glob syntax, and CLI overrides.

## Outputs

- **JSON** (`repospectra.json`): canonical, stable key order, 2-space indent,
  trailing newline. This is the canonical manifest contract; see
  [docs/manifest-schema.md](docs/manifest-schema.md).
- **Markdown** (`repospectra.md`): embedding-friendly summary with one title,
  a `## System` section, one `## Component: <name> (<id>)` section per
  component, and a `## Graph` section. It shows kind/ecosystem/language/runtime,
  entrypoints, frameworks, routes, database summary, env names, config keys,
  scripts names only (commands stay in JSON), top 10 runtime dependencies,
  all internal dependencies, a dev-dependency count, and capped docs paths. Full
  dependency lists stay in JSON.

## Guarantees

- **Determinism:** arrays are sorted and deduped by the builder, JSON keys use
  canonical order, Markdown headings/blocks are stable, `generatedAt` is
  omitted unless `--timestamp` is passed, and git metadata intentionally omits
  `dirty`. Repeat scans of unchanged inputs produce byte-identical output.
  Warnings never enter the manifest; they go to stderr only.
- **Redaction:** free-text fields derived from scanned files (README summaries,
  config descriptions, script values, specifiers, base paths) pass through a
  bounded deterministic redactor. PEM private-key blocks, sensitive assignments
  (secret/token/password/key/credential/auth/DSN-like names), URL credentials,
  AWS/GitHub/Slack/JWT token shapes become `[REDACTED]`; email addresses become
  `<email>`; home directory prefixes become `~`. Input is capped at 100,000
  characters before redaction.
- **Deny list:** reads of deny-listed files are refused at the `FileIndex` layer
  with `DeniedFileError`, so a detector bug cannot read secret values. Matching
  is basename-based and case-insensitive for `.env` and `.env.*` (except the
  readable key-name sources `.env.schema` and `.env.example`), `.npmrc`,
  `.pypirc`, extensions `.pem`, `.key`, `.p12`, `.jks`, `.keystore`, and
  basenames starting with `id_rsa`, `credentials`, or `secrets`.
- **Keys and names only:** `.env.schema` / `.env.example` are parsed for key
  names only, and `.properties` / YAML config files are parsed for keys/profiles
  only (the Spring context path is surfaced as a redacted `basePath`); values are
  never emitted.
- **No execution, no network:** scanned repositories are never executed (no
  npm/pnpm/maven/gradle/python/go/cargo scripts or build tools). The only
  subprocesses are read-only local `git` commands via `execFile` with
  `LC_ALL=C` and no shell; no network commands are run.
- **Safe paths:** emitted paths are relative POSIX paths; absolute paths, home
  directories, and emails are rejected/redacted. Symlinks are never followed,
  binary files (NUL bytes) are skipped, and fallback walking skips common build
  and dependency directories.

## v1 non-goals

- Not a code index, full source archive, security scanner, or license auditor.
- No execution of scanned repositories and no network access.
- No storage, vectorization, embedding, LLM integration, MCP server, or push
  behavior.
- No runtime third-party plugins; detectors and renderers are in-repo
  registries only.
- Renderers are JSON and Markdown only (`chunks` NDJSON is future work).
- No content hash (`manifestId`) in v1.

## Limitations

- Detection is static and intentionally heuristic: source scanning uses
  regex/text patterns rather than compilers or full ASTs. Treat routes, tables,
  entrypoints, and inferred frameworks as best-effort evidence with provenance.
- Resolved versions are parsed only from pnpm lockfile importers (`pnpm-lock.yaml`
  v6/v9, including multi-document YAML); npm/yarn/bun lockfiles,
  `poetry.lock`, `uv.lock`, `go.sum`, and `Cargo.lock` remain declared-only
  (`resolved: null`).
- Helm support is static and chart-scoped: chart `values.yaml` keys are
  flattened (values discarded), template `env:` blocks yield declared env names,
  and charts add the `helm` framework/build-system signal. Helm templating is
  never rendered; chart dependencies, ConfigMap/Secret data keys, and values
  outside `values.yaml` are not resolved.
- Express router mount prefixes and FastAPI `include_router` prefixes are
  composed for common static patterns across files; Hono routing, dynamic
  prefixes, and some framework-specific conventions remain heuristic.
- Java support parses Maven XML and Gradle Kotlin/Groovy DSL as text with local
  parent/BOM resolution only; non-default Maven profiles and external BOM
  resolution are not evaluated, Gradle facts are `heuristic`, and Liquibase is
  deferred.
- Large lockfiles or files above `limits.maxFileBytes` are skipped with a warning
  (for example a lockfile that exceeds the default 1,048,576-byte cap), which can
  leave versions unresolved; raise `--max-file-bytes` for that run if needed.
- Redaction and the deny list are deterministic best-effort guards, not a
  guarantee against every novel secret format. Denied files are the primary
  protection; do not add secret-bearing files to a scan that you cannot share.
- Route, env, table, and docs caps/limits are fixed per component (for example
  200 routes per component in non-Node detectors and 100 docs files per
  component); the Markdown renderer truncates long dependency and docs lists.
- See [docs/detectors.md](docs/detectors.md) for per-ecosystem details and known
  limitations.

## Contributing and testing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, PR expectations,
and fixture/security rules. Please follow the
[Code of Conduct](CODE_OF_CONDUCT.md) and report security issues privately per
the [Security policy](SECURITY.md).

```bash
pnpm install
pnpm format      # biome check --write .
pnpm lint        # biome check .
pnpm typecheck   # tsc --noEmit
pnpm test        # node --test
pnpm build       # tsdown -> dist/cli.js
node dist/cli.js scan . --stdout
```

Working rules: never execute scanned repositories, do not use the network in
code or tests, never read `.env`, credentials, secrets, or key files (including
fixture sentinel files), emit relative POSIX paths only, keep diagnostics on
stderr, and keep detectors, renderers, and schema assembly separated. Tests use
fixtures under `tests/fixtures/` and temp directories under `/tmp/opencode`; see
[docs/testing.md](docs/testing.md) for test layout, golden update procedure, and
smoke-scan guidance.

## Documentation

- [Implementation plan](docs/plan.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Manifest schema](docs/manifest-schema.md)
- [Detectors](docs/detectors.md)
- [Testing](docs/testing.md)
- [Decisions (ADRs)](docs/decisions/)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
