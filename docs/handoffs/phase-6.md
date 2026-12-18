# Phase 6 handoff

Status: complete (2026-12-18)

Summary: Created local smoke projects for Spring Boot + Helm and the other
ecosystem types (Node/Express + Drizzle, Python/FastAPI + Alembic, Go/Gin +
migrate, Rust/Axum + SQLx) under `/tmp/opencode/repospectra-smoke/`, scanned
them with the built CLI, reviewed manifest accuracy/noise, and implemented
targeted hardening tweaks. Smoke projects are temporary and not committed.

## Smoke projects (temporary)

- `springboot-helm/` — Maven Spring Boot 3.3 app (controllers with
  class/method mappings, JPA entities, Flyway migration, `application*.yml`
  keys/profiles/placeholders, env usage) plus Helm chart under
  `charts/orders-service/` (`Chart.yaml`, `values.yaml`, templates with `env:`
  blocks), `Dockerfile`.
- `node-express-ts/` — Express 4 + Drizzle + PostgreSQL app with modular
  `tasksRouter`, `app.use("/api/tasks", tasksRouter)`, pnpm lockfile v9,
  Drizzle schema/migration, `.env.example`, README.
- `python-fastapi/` — PEP 621 FastAPI app with `src/` layout, `APIRouter`
  modules, `app.include_router(..., prefix="/api/v1")`, SQLAlchemy models,
  Alembic marker/migration SQL, `.env.example`, README.
- `go-orders/` — Gin module with `cmd/server/main.go`, parameterized router
  registration (`RegisterRoutes(r *gin.Engine)`), groups, pgx/GORM-style deps,
  golang-migrate SQL, `.env.example`, README.
- `rust-ledger/` — Cargo workspace (`crates/api`, `crates/domain`), Axum routes,
  SQLx/Postgres migrations, toolchain file, `.env.example`, README.

## Smoke findings and tweaks

1. **Helm charts were invisible in manifests.** Added universal
   `src/detect/helm.ts` enrichment (gated by `config.detectors.config`, run
   from the CLI before docs enrichment):
   - Detects `Chart.yaml` (malformed/non-chart warns and skips; noise/denied
     paths skipped).
   - Adds `helm` framework (`version: null`, `basis: "declared"`) on the
     owning component and `helm` to `system.buildSystems`.
   - Flattens `values.yaml` mapping keys into `component.config.keys` without
     emitting values.
   - Extracts declared env names from indented `env:` blocks in chart
     `templates/**/*.yaml` (`- name: NAME`), with sensitivity via
     `isSensitiveName`, source path of the template, no template rendering.
   - Moved Java YAML key flattening to shared `src/util/yaml.ts`.
   - Spring smoke now reports `system.buildSystems: ["helm","maven"]`,
     framework `helm`, 30 config keys (Spring + Helm values), and declared
     env names `DATABASE_URL`, `ORDERS_API_TOKEN`, `SPRING_PROFILES_ACTIVE`.

2. **Express mounted router routes lost their mount prefixes.** Added
   cross-file Express mount resolution in `node/routes.ts`: parses router
   variables, ESM default/named imports, CJS require, export declarations /
   export lists / `export default` / `module.exports`, and static
   `.use("/prefix", router)` mounts; composes nested mounts with cycle guards;
   supports multiple mounts of the same router. Dynamic mount prefixes are
   skipped. Shared prefix helpers live in `src/util/route-prefix.ts`.
   - Smoke route result corrected from `/`, `/:id` to `/api/tasks`,
     `/api/tasks/:id` (and nested cross-file mounts are unit-tested).

3. **FastAPI `include_router` prefixes were not composed.** Added
   `python/mounts.ts` + `scanRoutes` mount-prefix callback:
   - Resolves absolute module imports (`from pkg.routers import invoices`,
     `from pkg.routers.invoices import router`, `import pkg.routers.invoices as
     invoices`), aliases, nested includes, and static `prefix=` values across
     files in the same component.
   - Routers never included anywhere keep unprefixed paths (backwards
     compatible); dynamic/non-literal prefixes are skipped; comments/docstrings
     masked.
   - Smoke routes corrected to `/api/v1/invoices`, `/api/v1/payments`, etc.
     (`POST /api/v1/payments/:dynamic` remains low confidence due to the
     constant path policy and is dropped by `--strict`).

4. **Spring config `${ENV_NAME}` placeholders were missing from env names.**
   Added uppercase-only placeholder extraction (`${ENV_NAME}` /
   `${ENV_NAME:default}`) in `java/config.ts` and merged into the component env
   as heuristic/medium entries with `path:line` source and sensitivity flags;
   lowercase property references such as `${app.greeting}` are ignored and
   values/defaults are never emitted.
   - Spring smoke now adds `DATABASE_PASSWORD` (sensitive), `DATABASE_USERNAME`
     (non-sensitive by token rules), and keeps `DATABASE_URL` declared via the
     Helm template (declared wins over heuristic). Placeholder default sentinel
     values do not leak.

5. **Default `maxFileBytes` skipped realistic lockfiles.** Raised
   `DEFAULT_MAX_FILE_BYTES` from 256 KiB to 1 MiB (1,048,576) and updated
   config/limit tests and current docs. Re-scanning the local Node monorepo now reads its
   ~288 KB `pnpm-lock.yaml` and resolves server dependencies (`hono 5.0.1`,
   `zod 4.6.7`, etc.).

6. **pnpm lockfile parser rejected multi-document YAML.** `loadPnpmLock` now
   uses `parseAllDocuments` and merges importer maps across documents (empty
   docs skipped, invalid/non-mapping docs warn and fall back to declared-only).
   This fixed the warning surfaced after the 1 MiB limit change on
   the local Node monorepo.

No other smoke gaps required code changes; Go/Rust outputs were already
accurate (Gin groups/parameter receivers, Axum routes, migrations, ORMs,
runtimes, internal edges).

## Verification

- `pnpm lint` — passed (Biome, 155+ files).
- `pnpm typecheck` — passed.
- `pnpm test` — 140 tests, 23 suites, 140 pass, 0 fail.
- `pnpm build` — passed (`dist/cli.js`, ~365 kB).
- Built CLI smoke (JSON scan + `validate` + `--strict`, all exit 0, empty
  stderr) for all five temporary projects:
  - Spring Boot + Helm: 1 component, 4 high-confidence Spring routes, 6 env
    names, 30 config keys, 2 JPA/Flyway tables, frameworks
    `flyway,helm,spring-boot,spring-data-jpa,spring-web`, build systems
    `helm,maven`. Helm/Spring sentinel values absent from output.
  - Node/Express: 5 routes including mounted `/api/tasks` paths, 5 runtime deps
    resolved from pnpm lockfile, Drizzle tables, Express/Vitest frameworks.
  - Python/FastAPI: 6 routes including `/api/v1` prefixes, 5 tables, 5 env
    names, FastAPI/Pydantic/etc frameworks.
  - Go/Gin: 5 routes with groups, 2 migration tables, Gin framework, migrate
    marker, go runtime.
  - Rust/Axum workspace: 3 components, 4 routes in `crates/api`, SQLx tables,
    internal domain edge, toolchain runtime.
- Local Node monorepo read-only scan: valid, no warning now, lockfile dependency
  versions resolved, no generated files written into that repo.
- New tests:
  - `tests/helm.test.ts` (Helm tooling/values/env/no-leak/malformed/config
    flag gating).
  - `tests/node-fidelity.test.ts`: Express cross-file/nested mounts and
    multi-document pnpm lockfile.
  - `tests/python.test.ts`: FastAPI `include_router` prefixes across modules.
  - `tests/java.test.ts`: Spring config placeholder env extraction/no leaks.

## Files added/changed

- Added: `src/detect/helm.ts`, `src/util/yaml.ts`, `src/util/route-prefix.ts`,
  `src/detect/ecosystems/python/mounts.ts`, `tests/helm.test.ts`,
  `docs/handoffs/phase-6.md`.
- Changed: `src/cli.ts` (Helm enrichment hook), `src/detect/ecosystems/node/routes.ts`
  (Express mounts), `src/detect/ecosystems/node/lockfile.ts` (multi-doc),
  `src/detect/ecosystems/python/routes.ts` + `index.ts` (include_router),
  `src/detect/ecosystems/java/config.ts` + `index.ts` (placeholder env),
  `src/util/limits.ts` (1 MiB default), `biome.json` unchanged from Phase 5.
- Tests/docs updated: `tests/node-fidelity.test.ts`, `tests/python.test.ts`,
  `tests/java.test.ts`, `tests/security.test.ts` (Phase 5 regression remains),
  `tests/config.test.ts`, `tests/node.test.ts`, `README.md`,
  `docs/architecture.md`, `docs/detectors.md`, `docs/testing.md`,
  `docs/plan.md`.

## Known limitations / follow-ups

- Helm enrichment is intentionally static/chart-scoped: no `.Values` template
  evaluation, no Kubernetes manifests outside Helm chart `templates/`, no
  ConfigMap/Secret data key extraction, no chart dependency resolution; a
  Helm-only repo with no owning ecosystem component contributes only the
  `helm` build-system hint.
- Express mount composition covers ESM/CJS relative imports and static mounts;
  path aliases (`tsconfig` paths), barrel re-export chains beyond simple aliases,
  dynamic prefixes, and multi-router middleware arguments are not resolved.
- FastAPI prefix composition handles absolute imports/common patterns; relative
  imports (`from .routers import ...`), dynamic prefixes, dependency-injected
  routers, and Flask blueprint registration prefixes remain heuristic gaps.
- Spring placeholder env extraction matches uppercase `${...}` only by design;
  lowercase config-property placeholders stay config references.
- Maven external parent/BOM versions (for example Spring Boot managed dependency
  versions) remain unresolved offline; `flyway-core` version stays `null` when
  only managed by the external parent, while framework versions still derive
  from the parent version.
- Rust workspace root `.env.example` declared names remain owned by the root
  component while service crates keep heuristic env references; this is the
  documented deepest-component ownership model.
- Route confidence policy still marks same-file constants/dynamic expressions
  `low` (`:dynamic`) in Python/Rust/Go/Java; `--strict` drops them.
- Temporary smoke projects remain under `/tmp/opencode/repospectra-smoke/` for
  inspection; they are not part of the repository and no commits were made.
