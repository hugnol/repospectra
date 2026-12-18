# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Nothing yet.

## [0.1.0] - 2026-12-18

Initial release.

### Added

- Standalone TypeScript ESM CLI with `scan` (JSON/Markdown output, `--format`,
  `--out`, `--stdout`, `--check`, `--timestamp`, `--strict`, limit overrides),
  `init` (safe default config creation with `--force`), and `validate` (strict
  schema, referential integrity, and path checks).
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
- Security hardening: deny-listed secret-bearing files are never read,
  deterministic best-effort redaction of secret-like values, sentinel leak
  checks, and diagnostics/warnings written only to stderr.
- Test suite covering config, file indexing, Git metadata, builder, detectors,
  Helm, renderers, validation, CLI behavior, and security, plus fixtures for
  each supported ecosystem and golden snapshots under
  `tests/golden/node-full-monorepo/` regenerated with `UPDATE_GOLDEN=1 node --test tests/golden.test.ts`.
- Repository documentation and contributor conventions, including
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.editorconfig`, and
  `.gitattributes`.

[Unreleased]: https://github.com/hugnol/repospectra/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/hugnol/repospectra/releases/tag/v0.1.0
