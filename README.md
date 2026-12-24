# repospectra

[![CI](https://github.com/hugnol/repospectra/actions/workflows/ci.yml/badge.svg)](https://github.com/hugnol/repospectra/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >=20](https://img.shields.io/badge/node-%3E%3D20-5FA04E.svg)](https://nodejs.org/)

`repospectra` answers a simple question: **what is this repository actually made of?** It scans a codebase offline and produces one compact, deterministic map of its components, workspaces, dependencies, frameworks, routes, database tables, env/config names, and docs.

You get two outputs: `repospectra.json` for tools and `repospectra.md` for humans. The manifest is the product: `repospectra` does not push, embed, store, or query anything.

## What it is good for

- **Understanding an unfamiliar repository:** see how a codebase is put together without manually tracing dozens of manifests, build files, and config files.
- **Onboarding and architecture docs:** commit `repospectra.md` as a readable map and keep `repospectra.json` as the machine-readable source of truth.
- **AI, search, and RAG pipelines:** feed a bounded, source-linked manifest into an indexer, MCP server, or Q&A system instead of dumping raw repository files; the `chunks` NDJSON format emits one self-contained record per component for streaming ingestion. Every fact carries provenance where applicable.
- **Keeping docs honest:** run `repospectra scan . --check --strict` in pre-commit or CI so the build fails when the code changes and the committed map is stale.
- **Polyglot and legacy repositories:** normalize Node/TypeScript, Java/Kotlin, Python, Go, Rust, and Helm facts into one manifest, including old layouts, multi-module builds, and workspace monorepos.
- **Understanding Airflow orchestration:** map classic and TaskFlow DAG schedules, tasks, dependencies, produced/consumed assets, plugins, and connection IDs without running DAG code.
- **Safe automated collection:** no network access, no scanned-repo execution, relative POSIX paths only, deny-listed secret files, and env/config values are never emitted.

Example: instead of grepping separately across Java controllers, Go routers, and TypeScript handlers, you get one normalized route list with framework, path, method, source file, line number, confidence, and basis.

## Supported stacks

Static, offline detection across these ecosystems. See
[docs/detectors.md](docs/detectors.md) for exact fingerprints, provenance, and
known limitations.

| Stack              | Build & workspaces                                                      | Frameworks & routes                                                   | Data, config & env                                                         |
| ------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **Node / TS / JS** | `package.json`; npm/pnpm/yarn workspaces; pnpm catalogs; turbo/nx/lerna | Hono, Express, Next, TanStack Router; React, Vue, Svelte, etc.        | Drizzle, Prisma, TypeORM, Mongoose, etc.; `.env.*`, `process.env` variants |
| **Java / Kotlin**  | Maven modules/BOMs/profiles; Gradle DSL; version catalogs               | Spring Boot/Web/WebFlux/JPA/Security; Spring controller routes        | JPA, Flyway, JDBC engines; Spring config/profiles/env placeholders         |
| **Python**         | PEP 621, Poetry, uv workspaces, `requirements*.txt`                     | FastAPI, Flask, Django, Airflow; HTTP routes and DAGs                 | SQLAlchemy/Alembic; Airflow assets/connections; `.env.*`, `os.getenv`      |
| **Go**             | `go.mod`, `go.work`, require/replace                                    | Gin, Echo, Chi, Fiber, Gorilla Mux, net/http                          | GORM, Ent, Bun; SQL migrations; `.env.*`, `os.Getenv`                      |
| **Rust**           | Cargo workspaces, inheritance, path deps, bins, toolchain               | Axum, Actix Web, Rocket, Warp, Tower, Tokio; Axum/Actix/Rocket routes | Diesel, SeaORM, SQLx; `table!`, SQL migrations; `.env.*`, `std::env`       |
| **Helm**           | `Chart.yaml`                                                            | Helm                                                                  | `values.yaml` keys; template `env:` names                                  |

## Requirements

- Runtime: Node `>=20` for the built CLI (`dist/cli.js`).
- Development: Node `>=22.6` for native TypeScript type stripping used by
  `pnpm test` and `pnpm dev`.
- Package manager: pnpm.

## Install

Install the published package (Node `>=20`):

```bash
npm install -g repospectra
# or: pnpm add -g repospectra
repospectra scan . --check
```

Try it without a global install:

```bash
npx repospectra scan .
# or: pnpm dlx repospectra scan .
```

### From source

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
repospectra init [dir] [--stack <list>] [--force]
repospectra hook install [dir] [--force]
repospectra hook uninstall [dir]
repospectra validate <file> [--audit]
repospectra --version
repospectra --help
```

### `scan`

`scan` defaults to `.`, loads `repospectra.config.json` from the scan root if
present, and writes JSON and Markdown outputs (`repospectra.json`,
`repospectra.md`) under the configured output directory.

| Option                 | Behavior                                                                                                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config <file>`      | Use an explicit config file, resolved relative to the current working directory. Must exist.                                                                                                                                                                |
| `--format <list>`      | Comma-separated formats (`json`, `markdown`, `chunks`), in output order. Repeatable; duplicates are removed keeping first occurrence. Uses the configured path for that format when present, otherwise `repospectra<extension>` under `output.dir`.         |
| `--stack <list>`       | Ecosystem stacks for this run: `all` (default), `node`, `java`, `python`, `go`, `rust`. Comma-separated or repeatable; overrides ecosystem detector flags; Airflow follows `python`. Shared `routes`/`database`/`config`/`docs` flags remain config-driven. |
| `--out <path>`         | Write one selected format to a single path relative to the scan root. Requires exactly one effective output (pair with `--format <one>` under the two-output default).                                                                                      |
| `--stdout`             | Print rendered output to stdout and skip all file writes. Multiple formats concatenate in effective order with no separator. Cannot be combined with `--out` or `--check`.                                                                                  |
| `--timestamp`          | Include `generatedAt` (ISO UTC) in the manifest. Omitted by default for deterministic output.                                                                                                                                                               |
| `--check`              | Render in memory and compare exact bytes with the files on disk. Never writes. Exit `1` if any output is missing or stale.                                                                                                                                  |
| `--strict`             | Omit low-confidence heuristic findings (only `basis: "heuristic"` + `confidence: "low"` routes and env names; high-confidence findings and all other fields stay).                                                                                          |
| `--max-files <n>`      | Override `limits.maxFiles` for this run. Must be a positive safe integer.                                                                                                                                                                                   |
| `--max-file-bytes <n>` | Override `limits.maxFileBytes` for this run. Must be a positive safe integer.                                                                                                                                                                               |

Missing/invalid option values are usage errors (exit `1`). Unknown formats are
config errors (exit `2`). Diagnostics and warnings go to stderr only; `--stdout`
writes rendered output to stdout.

### Output formats

- **`json`** (`repospectra.json`) — the full manifest with canonical key order.
- **`markdown`** (`repospectra.md`) — a concise, human-readable map.
- **`chunks`** (`repospectra.ndjson`) — newline-delimited JSON for streaming and
  RAG ingestion: line 1 is a self-describing `system` record (repository facts
  and `graph.edges`), and every following line is one flattened, self-contained
  `component` record. Each record repeats `type` and `schemaVersion` so lines can
  be processed or filtered independently. Output is byte-for-byte deterministic
  and reuses the same redacted, validated manifest fields, so it adds no new
  leak surface.

### `init`

```bash
repospectra init [dir] [--stack <list>] [--force]
```

Creates `<dir>/repospectra.config.json` with the default config. The target
directory must already exist. An existing config is never overwritten without
`--force`. Use `--stack node,python` to enable only those ecosystem detectors
while keeping shared extractors enabled; default is `all`. `init` never scans
or executes anything.

### `hook`

```bash
repospectra hook install [dir] [--force]
repospectra hook uninstall [dir]
```

Installs or removes a managed `pre-commit` hook in the target repository's Git
hooks directory (honoring `core.hooksPath`). The hook runs `scan . --check`,
preferring `node_modules/.bin/repospectra` and falling back to `repospectra` on
`PATH`; commit the manifest files before enabling it. Existing user-authored
hooks are never overwritten by `install` unless `--force` is passed, and
`uninstall` removes only hooks managed by `repospectra`.

### `validate`

```bash
repospectra validate <file> [--audit]
```

Parses and validates a manifest file with the strict v1 schema, referential
integrity checks (duplicate component ids, dangling graph edges), and absolute
path checks. Valid input exits `0`; malformed/unreadable/invalid input prints
issues to stderr and exits `2`.

With `--audit`, the manifest is first validated normally, then scanned for
suspected leaks using the same deterministic token patterns as the redactor
(provider tokens, PEM private keys, URL credentials, sensitive assignments,
home paths, and emails). Findings print JSON paths and rule IDs only — never
the suspected value — and exit `1`; a clean audited manifest exits `0`. The
audit is signature-based best effort, not a general secret scanner.

### Exit codes

- `0` — success (including valid `validate`, clean `validate --audit`, fresh
  `--check`, `--help`, `--version`).
- `1` — usage errors, fatal scan/render/file-limit errors, stale or missing
  `--check` outputs, `validate --audit` findings, `init` refusing to overwrite,
  or hook refusal.
- `2` — invalid config, unknown output format, or invalid/unreadable manifest in
  `validate` (validation errors take precedence over audit findings).

## Workflow integrations

The same `scan --check` command works locally, in a pre-commit hook, and in CI;
it never writes files and fails when committed outputs are missing or stale.

- **Local scripts:** add `repospectra scan . --strict` and
  `repospectra scan . --check --strict` as package scripts, or run
  `npx repospectra scan . --check --strict`.
- **Pre-commit:** run `repospectra hook install .` after committing manifests
  and selecting stack scope with `init --stack ...` if needed.
- **CI templates:** copy the Azure Pipelines, GitHub Actions, or GitLab CI
  templates from [`examples/ci/`](examples/ci/).

See [`docs/integrations.md`](docs/integrations.md) for copyable local, hook, and
CI examples, generation vs. check mode, and stack-scoped runs.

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
		"airflow": true,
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

| Field                 | Default                              | Purpose                                                                                                                              |
| --------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `system.id`           | Git remote → package name → dir name | Predefined system identifier.                                                                                                        |
| `system.name`         | Package name → dir name              | Predefined display name.                                                                                                             |
| `system.description`  | Root README paragraph → `null`       | Predefined summary; redacted and capped at 280 chars.                                                                                |
| `output.dir`          | `.`                                  | Output directory relative to the scan root.                                                                                          |
| `output.files`        | JSON + Markdown defaults             | Ordered `{ format, path }` output targets.                                                                                           |
| `detectors.*`         | all `true`                           | Ecosystem (`node`, `java`, `python`, `go`, `rust`), Airflow sub-detector, and shared (`routes`, `database`, `config`, `docs`) flags. |
| `include`             | `[]` (all paths)                     | Optional POSIX-glob allowlist; no `!` negation.                                                                                      |
| `ignore`              | `[]`                                 | Ordered exclusion globs; wins over `include`; `!` re-includes.                                                                       |
| `limits.maxFiles`     | `20000`                              | Fatal if exceeded after filtering (exit `1`).                                                                                        |
| `limits.maxFileBytes` | `1048576`                            | Per-file read cap; optional files skip with warning.                                                                                 |

Use `repospectra init --stack node,python` to write a config scoped to specific
ecosystems. For one-off scans, `--stack` overrides ecosystem flags without
changing shared extractors; `--stack python` also enables Airflow, while other
stack selections disable it. There is no separate `--stack airflow`; see
[docs/configuration.md](docs/configuration.md) for the complete field
reference, identity precedence, detector flags, glob syntax, and CLI overrides.

## Outputs

- **JSON** (`repospectra.json`): canonical, stable key order, 2-space indent,
  trailing newline. This is the canonical manifest contract; see
  [docs/manifest-schema.md](docs/manifest-schema.md).
- **Markdown** (`repospectra.md`): embedding-friendly summary with one title,
  a `## System` section, one `## Component: <name> (<id>)` section per
  component, and a `## Graph` section. It shows kind/ecosystem/language/runtime,
  entrypoints, frameworks, routes, Airflow DAG/task/asset summaries, database
  summary, env names, config keys, scripts names only (commands stay in JSON), top 10 runtime dependencies,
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
  `<email>`; home directory prefixes become `~`. Airflow asset URIs additionally
  lose userinfo, query strings, and fragments before redaction. Input is capped
  at 100,000 characters before redaction.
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
- Renderers are JSON, Markdown, and chunks NDJSON.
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
- Airflow extraction targets typical DAG/application repositories. Dynamic DAG
  IDs and task IDs, computed inlets/outlets, cross-file asset instances,
  f-strings, Jinja URIs, and unresolved aliases are skipped; dynamic schedules
  become `null`. TaskFlow operators are reported as `@task`/`@asset`, and
  standalone `@asset` functions are represented as asset-backed DAGs.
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
- [Workflow integrations](docs/integrations.md)
- [Architecture](docs/architecture.md)
- [Manifest schema](docs/manifest-schema.md)
- [Detectors](docs/detectors.md)
- [Testing](docs/testing.md)
- [Releasing](RELEASING.md)
- [Decisions (ADRs)](docs/decisions/)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
