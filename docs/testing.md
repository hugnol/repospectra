# Testing

## Runner and layout

- Runner: `node --test` with native TypeScript type stripping (development
  requires Node `>=22.6`; the built CLI supports Node `>=20`).
- Tests live directly under `tests/` as `*.test.ts`; shared helpers are in
  `tests/support.ts` (`runCli`, `makeTempDir`, `removeTempDir`, `writeFile`,
  `fixturesDir`, `allDetectors`, `repoRoot`). Temp directories are created under
  `/tmp/opencode` and removed in `finally` blocks.
- Fixtures live under `tests/fixtures/<name>/`. They are excluded from
  `tsconfig.json` typecheck (fixtures reference packages not installed in this
  repo) but are linted/formatted by Biome, so keep fixture files Biome-clean.
- Golden snapshot files live under `tests/golden/<fixture>/` and are excluded
  from Biome formatting so exact renderer bytes stay stable.
- Source tests import from `src/` directly with explicit `.ts` extensions; CLI
  tests spawn `node src/cli.ts` without a shell.

### Fixtures

| Fixture                  | Covers                                                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node-single`            | Single Node package basics, entrypoints, dependencies.                                                                                                                                                                                             |
| `node-pnpm-monorepo`     | pnpm workspace, catalogs, internal workspace edges, turbo; inline golden Markdown in `tests/markdown.test.ts`.                                                                                                                                     |
| `node-full-monorepo`     | Full-fidelity Node monorepo: README/docs enrichment, Hono routes, Drizzle/SQL tables, pnpm lockfile resolution, env key files and source heuristics, redaction, denied sentinel files; golden JSON/Markdown in `tests/golden/node-full-monorepo/`. |
| `node-next-routes`       | Next App/Pages Router and API route extraction, ignored files.                                                                                                                                                                                     |
| `node-tanstack-routes`   | TanStack Router file routes and path mappings.                                                                                                                                                                                                     |
| `node-prisma`            | Prisma models/`@@map`/comments/datasource provider and SQL migration tables.                                                                                                                                                                       |
| `node-express`           | Express routes and dependency gating.                                                                                                                                                                                                              |
| `java-maven-multimodule` | Maven parent/BOM/properties/dependencyManagement/modules, Spring routes, config keys/profiles, JPA entities, Flyway, denied sentinels.                                                                                                             |
| `java-gradle-spring`     | Gradle Kotlin DSL, `libs.versions.toml`, Spring app/library modules, heuristics, denied sentinels.                                                                                                                                                 |
| `python-uv`              | uv workspace, PEP 621/Poetry/requirements, FastAPI routes, SQLAlchemy/Alembic, env keys/heuristics, denied sentinels.                                                                                                                              |
| `go-mod`                 | `go.mod`/`go.work`, replaces/workspace edges, gin/echo/chi/fiber/gorilla/net/http routes, GORM, SQL migrations, env, denied sentinels.                                                                                                             |
| `rust-workspace`         | Cargo workspace, inheritance, axum/actix/Rocket routes, sqlx/Diesel, toolchain, migrations, env, denied sentinels.                                                                                                                                 |

> **Denied sentinel files:** in local working trees, several fixtures may
> contain denied files (`.env`, `credentials.json`, `secrets.txt`, and similar)
> holding sentinel values used to prove the scanner never reads them. These
> files are intentionally git-ignored and are not part of a fresh clone; tests
> that scan fixtures assert sentinel strings never appear in output, and
> `tests/security.test.ts` dynamically creates denied temp files to verify
> `FileIndex` refusal. **Never read, print, copy the contents of, or search
> inside `.env*`, credentials, secrets, or key files in fixtures or any scanned
> repository.** `.env.schema`/`.env.example` are read by the scanner for key
> names only and should still be treated as sensitive for manual inspection.

## Commands and verification

From the repo root:

```bash
pnpm install
pnpm format      # biome check --write . (formats JS/TS/JSON/Markdown; excludes docs/plan.md and tests/golden)
pnpm lint        # biome check .
pnpm typecheck   # tsc --noEmit
pnpm test        # node --test (discovers tests/**/*.test.ts)
pnpm build       # tsdown -> dist/cli.js
node dist/cli.js --help
node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --format json --stdout
```

Run a single test file with `node --test tests/golden.test.ts` (or
`node --test tests/security.test.ts`). Tests are expected to pass without a
network connection and without executing any scanned repository's scripts,
package managers, or build tools.

## Test suites

- **Config and file index:** `tests/config.test.ts` (defaults, strict keys,
  system description/include/ignore glob validation, path escapes, explicit
  config path, unknown formats) and `tests/files.test.ts` (git/fallback walker,
  include/ignore precedence, limits, binary/oversize reads).
- **Git and builder:** `tests/git.test.ts` (remote normalization, non-repo null
  metadata) and `tests/builder.test.ts` (system id/description precedence,
  redaction/capping, sorting/dedupe, dangling edge drop, absolute path
  rejection).
- **Detectors:** `tests/node.test.ts`, `tests/node-fidelity.test.ts`,
  `tests/java.test.ts`, `tests/java-fidelity.test.ts`, `tests/python.test.ts`,
  `tests/go.test.ts`, `tests/rust.test.ts`, and `tests/helm.test.ts` cover
  fixtures, malformed essential vs optional manifests, provenance/confidence,
  `--strict`, detector flag gating, no-leak checks, determinism, Express mount
  and FastAPI `include_router` prefix composition, Spring config placeholder
  env names, multi-document pnpm lockfiles, and Helm chart enrichment. The
  Phase 6 smoke projects (Spring Boot + Helm, Node/Express, Python/FastAPI,
  Go/Gin, Rust/Axum) were created under `/tmp/opencode/repospectra-smoke/` for
  manual smoke verification and are not checked into the repository.
- **Renderers and validation:** `tests/markdown.test.ts` (inline golden Markdown
  for `node-pnpm-monorepo`, top-dependency cap, script command hiding,
  `generatedAt`, JSON determinism), `tests/validate.test.ts` (unknown keys,
  duplicate ids, dangling edges, heuristic env confidence, docs paths, absolute
  path fields).
- **CLI:** `tests/cli.test.ts` exercises help/version, `scan` stdout/file
  behavior, `--format`/`--out`/`--check`/`--stdout`/`--timestamp`/`--strict`,
  limit overrides, default outputs, `init` no-overwrite/`--force`, and
  `validate` exits.
- **Security:** `tests/security.test.ts` tests redaction patterns/tokens/caps,
  sensitive-name classification, deny-list classification, and
  `DeniedFileError` enforcement on reads. Fidelity tests also scan denied
  sentinel fixtures and assert sentinel values never appear in output.

## Golden manifest tests

`tests/golden.test.ts` snapshots the full pipeline for the `node-full-monorepo`
fixture:

- Expected files: `tests/golden/node-full-monorepo/manifest.json` (canonical JSON)
  and `tests/golden/node-full-monorepo/manifest.md` (Markdown).
- The test builds the manifest directly through config → file index → all
  registered detectors → docs enrichment → `buildManifest`, with a fake
  `GitClient` returning `null` metadata and a fixed generator
  `{ name: "repospectra", version: "0.1.0" }`. No `generatedAt` is passed, so
  output does not depend on the clock or the enclosing repository's git state.
- It renders both formats twice to verify byte-for-byte determinism, validates
  the parsed JSON with `validateManifest`, checks trailing newlines and absence
  of absolute fixture paths, and compares both outputs byte-for-byte with the
  golden files.
- `tests/markdown.test.ts` keeps a separate inline golden Markdown snapshot for
  `node-pnpm-monorepo`; both must remain passing.

### Updating golden files

Only update golden files for intentional output/schema/detector changes. From
the repo root run:

```bash
UPDATE_GOLDEN=1 node --test tests/golden.test.ts
node --test tests/golden.test.ts
```

Then review the diff in `tests/golden/node-full-monorepo/manifest.json` and
`manifest.md` for correctness, no leaked values/sentinels, no absolute paths,
and stable ordering. Never hand-edit golden bytes; let the renderer regenerate
them. If a generator/version bump changes `generator.version`, update
`GENERATOR` in `tests/golden.test.ts` (and any other fixed generator fixtures)
before regenerating. `tests/golden/**` is excluded from Biome so exact renderer
output is preserved; do not add generated temp files there.

## Smoke checks and no-execution policy

- Keep smoke artifacts under `/tmp/opencode` or use `--stdout`. Never write
  generated manifest/config files into a scanned repository you do not own, and
  never run a scan that writes into the scanned repository.
- Built CLI smoke on fixtures:

  ```bash
  node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --format json --stdout > /tmp/opencode/smoke.json
  node dist/cli.js validate /tmp/opencode/smoke.json
  node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --format markdown --stdout > /tmp/opencode/smoke.md
  ```

  Also run `--strict` and `--check` against a temp copy for freshness/staleness
  when relevant.
- Real-world smoke against a local repository should be read-only:

  ```bash
  node dist/cli.js scan /path/to/repo --format json --stdout > /tmp/opencode/repo-scan.json
  node dist/cli.js validate /tmp/opencode/repo-scan.json
  node dist/cli.js scan /path/to/repo --format json --stdout --strict > /tmp/opencode/repo-scan-strict.json
  node dist/cli.js scan /path/to/repo --format markdown --stdout > /tmp/opencode/repo-scan.md
  ```

  Verify no `repospectra.json`, `repospectra.md`, or config files were created
  in that repository. Do not read or compare against denied files; rely on the
  scanner's deny-list/redaction guarantees and inspect only generated output
  (and avoid printing anything that looks secret-like).
- Policy: tests and smoke runs must not execute scanned repository code or
  package/build scripts, must not use the network, must emit relative POSIX
  paths only, and keep diagnostics on stderr. Warnings (for example a lockfile
  above `maxFileBytes`) do not fail a scan but should be noted in review.
