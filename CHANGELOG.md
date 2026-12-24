# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `chunks` NDJSON output format (`--format chunks`, default
  `repospectra.ndjson`): a leading `system` record carrying repository facts and
  `graph.edges`, plus one flattened, self-contained `component` record per line.
  Each record repeats `type` and `schemaVersion`, key order matches the JSON
  renderer, and output is byte-for-byte deterministic. `schemaVersion` stays `1`.
- `repospectra validate <file> --audit`: deterministic leak auditing of a
  validated manifest using the redactor's shared token patterns (provider
  tokens, PEM private keys, URL credentials, sensitive assignments, home
  paths, emails). Findings report JSON paths and rule IDs only, never values;
  exit `1` on findings, `0` when clean, and invalid input still exits `2`.

## [0.2.0] - 2026-12-22

### Added

- Static Airflow support inside the Python detector for classic and TaskFlow
  DAGs, schedules, tasks/task groups, explicit and implicit TaskFlow/XCom task
  dependencies, produced/consumed assets, plugins, and connection IDs. The
  additive optional `components[].airflow` field keeps `schemaVersion` at 1;
  JSON and Markdown render the new facts. Supports `with dag:` blocks,
  `with TaskGroup(...)` context groups, `@task.*` decorator variants,
  provider/third-party operator imports, and mapped operator chains.
- `detectors.airflow` (default `true`) gates Airflow extraction together with
  `detectors.python`. Python stack presets include Airflow without introducing
  a separate stack name.
- Airflow fixture, focused tests, and JSON/Markdown goldens covering aliases,
  implicit TaskFlow dependencies, task-group context blocks, mapped operators,
  custom operator imports, heuristic framework fallback,
  multi-producer assets, dynamic skips, deterministic merging, and asset URI
  userinfo/query/fragment removal followed by secret redaction.

## [0.1.0] - 2026-12-20

Initial release.

### Added

- Standalone TypeScript ESM CLI with `scan` (JSON/Markdown output, `--format`,
  `--stack`, `--out`, `--stdout`, `--check`, `--timestamp`, `--strict`, limit
  overrides), `init` (default config creation with `--stack` and `--force`),
  `hook install`/`hook uninstall` (managed pre-commit hook support), and
  `validate` (strict schema, referential integrity, and path checks).
- Strict configuration with default `repospectra.config.json`, include/ignore
  scoping, file limits, predefined system identity overrides, and derived
  identity metadata from Git remotes, root package metadata, README content,
  and directory names.
- Ecosystem detectors for Node/pnpm (workspaces, catalogs, lockfiles, Hono,
  Next, TanStack Router, Express, Prisma, Drizzle), Java/Kotlin Spring
  (Maven/Gradle, routes, config, JPA, Flyway), Python (uv/PEP 621/Poetry/
  requirements, FastAPI, SQLAlchemy/Alembic), Go (modules/workspaces, common
  routers, GORM, migrations), and Rust (Cargo workspaces, axum/actix/Rocket,
  sqlx/Diesel, migrations), with static Helm chart enrichment and README/docs
  enrichment.
- Deterministic JSON and Markdown renderers producing `repospectra.json` and
  `repospectra.md`, with relative POSIX paths, stable ordering, and no
  timestamps by default.
- Workflow integration kit: stack presets (`scan --stack`, `init --stack`),
  managed pre-commit hook installer, local/CI usage guide, and copyable Azure
  Pipelines, GitHub Actions, and GitLab CI templates under `examples/ci/`.
- Release tooling: packed-package smoke (`pnpm smoke:package`), CI runtime jobs
  that install and test the packed tarball on Node 20/22/24, and a tag-triggered
  npm publish workflow with provenance plus `RELEASING.md`.
- Security hardening: deny-listed secret-bearing files are never read,
  deterministic best-effort redaction of secret-like values, sentinel leak
  checks, and diagnostics/warnings written only to stderr.
- Real-world hardening corpus and cross-stack regression matrix covering legacy
  and modern repositories, plus fixtures for each supported ecosystem and golden
  snapshots under `tests/golden/node-full-monorepo/` regenerated with
  `UPDATE_GOLDEN=1 node --test tests/golden.test.ts`.
- Repository documentation and contributor conventions, including
  `CONTRIBUTING.md`, `RELEASING.md`, `docs/integrations.md`,
  `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.editorconfig`, and `.gitattributes`.

### Changed

- Duplicate component contributions for the same directory are merged instead
  of first-detector-wins, preserving polyglot repository facts and selecting a
  primary ecosystem by deepest-owned source counts.
- Node/TypeScript/JavaScript, Python, and Rust product extraction ignores
  tests, docs/examples, fixtures, benchmarks, and build output where
  appropriate; Python also ignores test/docs requirement files.
- Next.js route extraction supports both root and `src/` App/Pages Router trees.
- Rust infers `diesel-async` engines and collects migrations for workspace
  member examples while keeping tests/benches excluded.
- Added legacy Node root `index.*` entrypoint detection and library
  classification.

### Fixed

- Eliminated Java class-annotation regex backtracking and repeated brace scans
  that could hang on large nested-class source files.
- Prevented docs/test/example sources from polluting routes, env names,
  requirements, and database tables in real-world repositories.

[Unreleased]: https://github.com/hugnol/repospectra/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/hugnol/repospectra/releases/tag/v0.2.0
[0.1.0]: https://github.com/hugnol/repospectra/releases/tag/v0.1.0
