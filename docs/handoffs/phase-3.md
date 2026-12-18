# Phase 3 handoff

Status: complete (2026-12-18)

Summary: Completed the fidelity layer and deep Node detectors: schema/provenance
updates, pnpm lockfile resolution, env-name extraction, Hono/Express/Next/TanStack
routes, Drizzle/Prisma/SQL database extraction, docs/README enrichment, curated
framework/tooling/database fingerprints, deny-list enforcement, text redaction,
and `--strict` filtering. Added the monorepo acceptance fixture and secret-leak
tests. Phase 3 began under a subagent that hit a usage limit; the main session
reviewed and finished the partial tree.

Files added:

- `src/util/deny.ts` — basename deny list + `.env.schema`/`.env.example` allow list.
- `src/util/redact.ts` — linear/bounded redaction engine + `isSensitiveName`.
- `src/detect/ownership.ts` — deepest-component ownership helpers.
- `src/detect/docs.ts` — universal docs/README detector.
- `src/detect/ecosystems/node/env.ts` — Node env names from env key files + source refs.
- `src/detect/ecosystems/node/routes.ts` — Hono/Express/Next/TanStack routes.
- `src/detect/ecosystems/node/database.ts` — Drizzle/Prisma/SQL tables/database info.
- `src/detect/ecosystems/node/frameworks.ts` — curated dependency fingerprints.
- `src/detect/ecosystems/node/lockfile.ts` — pnpm v6/v9 importer lockfile parsing.
- Fixtures:
  - `tests/fixtures/node-full-monorepo/` — monorepo acceptance fixture with README,
    docs, Hono routes, Drizzle schema/config, SQL migration, lockfile, `.env.schema`,
    `.env.example`, and intentional denied files (`.env`, `credentials.json`,
    `secrets.txt`) containing sentinel values. The denied files exist only to
    prove they are never read; never read them in tests or tooling.
  - `tests/fixtures/node-next-routes/` — Next App/Pages Router routes and ignored files.
  - `tests/fixtures/node-tanstack-routes/` — TanStack Router file routes.
  - `tests/fixtures/node-prisma/` — Prisma provider/models/`@@map`/comments + SQL migration.
  - `tests/fixtures/node-express/` — Express routes + dependency gating.
- `tests/security.test.ts` — redaction/name-sensitivity/deny-list/FileIndex denial tests.
- `tests/node-fidelity.test.ts` — fixture acceptance, strict mode, route/db/docs/lockfile tests.
- `docs/handoffs/phase-3.md` — this handoff.

Files changed:

- `src/manifest/schema.ts` — additive fields: `DocsInfo.files: string[]`,
  `Table.basis`, `EnvVar.confidence?: Confidence` (schema requires it for
  `basis: "heuristic"` via `superRefine`).
- `src/manifest/builder.ts` — defaults/aggregation for `docs.files`,
  `system.description`, system frameworks/databases/hints; env/table/route
  normalization with deterministic dedupe/basis precedence; docs path check.
- `src/manifest/validate.ts` — validates `docs.files` relative paths; heuristic env
  confidence is enforced by the schema.
- `src/detect/registry.ts` — `DetectorFlags`, `DetectorContext.detectors`,
  `DetectionSystemHints.description`.
- `src/detect/files.ts` — `DeniedFileError` and deny-list enforcement in reads.
- `src/detect/ecosystems/node/index.ts` — wires lockfile/env/routes/database/frameworks,
  gates sub-extractors via `context.detectors`, redacts scripts/specifiers.
- `src/detect/ecosystems/node/package-json.ts` — script redaction hook.
- `src/render/markdown.ts` — renders component docs readme/files (capped display).
- `src/cli.ts` — real `redact`, docs enrichment, `--strict` filtering, detector flags
  in context, updated help text.
- `tsconfig.json` — excludes `tests/fixtures` from typecheck (fixtures import
  packages that are not installed in this repo); Biome still lints fixtures.
- Existing tests updated for additive fields/golden Markdown and new Phase 3 cases
  (`tests/node.test.ts`, `tests/markdown.test.ts`, `tests/builder.test.ts`,
  `tests/validate.test.ts`, `tests/cli.test.ts`, `tests/support.ts`).
- `docs/plan.md` — Phase 3 checkboxes complete; progress row complete (2026-12-18);
  schema example includes `Table.basis` and `docs.files`.

Public interfaces:

- `DetectorFlags` keys: `node|java|python|go|rust|routes|database|config|docs`.
- `DetectorContext` now includes `detectors: DetectorFlags`; `redact(value)` is the
  real redactor in CLI and can be injected in tests.
- `DetectionSystemHints` adds `description?: string | null`.
- `Schema` additive fields:
  - `Component.docs: { readme: string | null, files: string[] }`
  - `Table: { name, source?, basis }`
  - `EnvVar: { name, source, sensitive, basis, confidence? }` — `confidence`
    required when `basis === "heuristic"`.
- `detectDocs(context, components)` in `src/detect/docs.ts`; CLI runs it after
  ecosystem detectors when `config.detectors.docs` is true and merges
  `description` into system hints.
- `detectEnv`, `detectRoutes`, `detectDatabase`, `detectFrameworks`, `loadPnpmLock`
  are Node-internal exports used by the Node detector/tests.
- `isDeniedPath`, `isEnvKeySource`, `DeniedFileError`; `redact`, `isSensitiveName`,
  `REDACTED_TOKEN`, `EMAIL_TOKEN`, `HOME_TOKEN`, `MAX_REDACT_LENGTH`.

Decisions:

- Lockfile resolution: only pnpm `importers` layout (v6/v9); strip peer suffixes,
  resolve `npm:` aliases, skip `link:`/`file:`/`workspace:`/`portal:`/`catalog:`
  versions; malformed/oversized lockfiles warn and fall back to declared-only.
  Resolution sets `resolved` and `basis: "resolved"`; internal workspace deps stay
  `basis: "declared"` with no `resolved`.
- Env detection: declared names only from `.env.schema`/`.env.example` (observed
  before heuristics); heuristic references from `process.env`, `import.meta.env`,
  `Bun.env`, `Deno.env.get`/bracket literals, with `confidence: "medium"`;
  declared wins over heuristic; per-component dedupe by name; values are discarded
  and never emitted.
- Route confidence: Hono/Express static literals `medium`; template interpolation
  normalized to `:param` with `low`; Next/TanStack file routes `medium`. All routes
  are `basis: "heuristic"`. `--strict` removes `basis: "heuristic"` +
  `confidence: "low"` routes and env names.
- Database extraction is `basis: "heuristic"` for tables; database engine/orm info
  is derived from dependencies/schema helpers/config; `migrations` reports
  `drizzle`, `prisma`, or `sql` when detected. Tables dedupe by name in builder.
- Docs detector: component-owned docs include README/contributing/changelog/
  architecture/license files and docs under `docs/`/`doc/`; README candidate order
  `README.md`, `readme.md`, `README`, `README.mdx`; `docs.files` includes the
  README, sorted, capped at 100 per component. `system.description` is the first
  meaningful root-README paragraph, Markdown-stripped, redacted, and capped at 280
  chars with an ellipsis. README bodies are otherwise never copied.
- Redaction order: PEM blocks, then sensitive assignments, URL credentials,
  token shapes, home paths, emails. Assignments run before token patterns to avoid
  double-redaction artifacts. All patterns are bounded/linear; input is capped at
  `MAX_REDACT_LENGTH`.
- Deny list is basename-based and case-insensitive; `.env.schema`/`.env.example`
  are readable for key parsing only; FileIndex denies all other listed files at
  read time.
- Fingerprints: curated Node framework/dev-tool commands in `frameworks`, build
  systems in `buildSystems`, database engine/orm in `databases`; Node leaves
  system hint frameworks/databases empty and the builder aggregates from components.

Verification:

- `pnpm test` — 96 tests, 16 suites, 96 pass, 0 fail.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm lint` — passed (`biome check .`, 100 files).
- `pnpm build` — passed (`dist/cli.js`, 115.67 kB, gzip 29.14 kB).
- `node dist/cli.js scan tests/fixtures/node-full-monorepo --format json --stdout`
  — exit 0, no stderr; `validate` on the output exited 0 (`schemaVersion 1`).
- Smoke manifest checks: no sentinel values leaked; `apps/server` has 3 routes
  (low template `/api/items/:param`), 5 env names, Drizzle component has 3 tables;
  `system.description` length 181.
- `--strict` smoke: exit 0, routes reduced to `/api/health`, `/api/items`; Markdown
  strict output is 2219 bytes, contains the description, and omits the low route.
- No generated `repospectra.json`/`repospectra.md`/config files left in the repo
  or fixtures; all work remains uncommitted.

Known limitations:

- Node lockfile resolution is pnpm-only (v6/v9 importers); npm/yarn/bun lockfiles
  and older pnpm layouts remain declared-only.
- Route regex extraction is intentionally heuristic: Express router mount prefixes
  (`app.use("/api", router)`) are not composed into child routes; only direct
  `app/router`-like receivers and literal Hono/Express methods are detected;
  advanced Next/TanStack conventions (parallel/intercepting routes, route groups
  with runtime behavior, etc.) are not modeled.
- Drizzle/Prisma/SQL table extraction handles common patterns only; tables have no
  confidence field, so `--strict` cannot drop low-confidence tables.
- Node `config.keys/profiles/basePath` remains empty; Spring config extraction is
  deferred to Phase 4a. Docs `files` cap (100) and description cap (280) are fixed.
- Redaction/deny list are best-effort deterministic guards, not a guarantee
  against arbitrary novel secret formats; denied files are the primary protection.
- Fixtures under `tests/fixtures/` are excluded from `tsconfig` typecheck but are
  linted by Biome; keep fixture files formatting/lint clean (or add targeted
  `biome-ignore` comments).
- The `node-full-monorepo` fixture intentionally contains denied sentinel files
  (`.env`, `credentials.json`, `secrets.txt`); never read or print their contents.

Next phase needs (Phase 4a — Java / Spring Boot):

- Read `AGENTS.md`, `docs/plan.md`, this handoff, and the Phase 1/2 handoffs.
- Orchestrator-owned integration: register the Java detector in
  `src/detect/registry.ts` and keep `docs/plan.md` updated. Implement under
  `src/detect/ecosystems/java/` (Maven/Gradle parsers, Spring sub-detector).
- Use `DetectorContext.detectors` (`java`, `routes`, `database`, `config`, `docs`)
  to gate sub-extractors; use `context.redact` on any free text/command/source
  snippets; never read denied files (FileIndex enforces).
- Every emitted component must include `docs: { readme: null, files: [] }` (CLI
  docs enrichment fills it when enabled), `Table` items require `basis`, any
  heuristic `EnvVar` requires `confidence`, and routes require `confidence`/`basis`.
  Java/Spring static controller mappings should use the plan's `high` confidence
  for static literals and `low` for constants/dynamic expressions.
- Emit config keys/profiles/basePath in `component.config` (keys and names only,
  never values); infer DB engine from driver dependency, never JDBC URL values;
  table sources must be repo-relative POSIX paths.
- The builder aggregates component frameworks/databases and system hints; system
  hints support `packageManagers`, `buildSystems`, `frameworks`, `databases`,
  `rootPackageName`, and `description`.
- Add Java/Spring fixtures under `tests/fixtures/` (lint-clean; excluded from
  typecheck). Test with `allDetectors`/updated `DetectorContext`; run
  `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, and a CLI smoke scan.
- Do not commit or push.

Proposed interface change: none.
