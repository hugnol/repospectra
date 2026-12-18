# Phase 5 handoff

Status: complete (2026-12-18)

Summary: Completed the Phase 5 documentation, golden manifest test, and
read-only real-world smoke scan. Replaced all documentation placeholders with
accurate docs matching the implemented CLI/schema/detectors/config behavior,
expanded the four ADRs, added a full-pipeline golden JSON/Markdown test for the
`node-home-tracker` fixture, and smoke-scanned `/home/hugnol/Projects/home-tracker`
without writing to it. One small redaction bug found by the smoke scan
(`auth:generate` falsely redacted as a sensitive assignment) was fixed with a
regression test. No commits or pushes were made.

Files added:

- `tests/golden.test.ts` — deterministic full-pipeline golden test for
  `node-home-tracker` (JSON + Markdown, repeatability, validation, byte-exact
  comparison).
- `tests/golden/node-home-tracker/manifest.json` — expected canonical JSON.
- `tests/golden/node-home-tracker/manifest.md` — expected Markdown.
- `docs/handoffs/phase-5.md` — this handoff.

Files changed:

- `README.md` — replaced bootstrap placeholder with overview, requirements,
  build/usage for `scan`/`init`/`validate` and exact flags, config example and
  semantics (`system`, `output`, `detectors`, `include`, `ignore`, `limits`),
  outputs, determinism/redaction/deny-list guarantees, v1 non-goals,
  limitations, and contributing/test commands.
- `docs/architecture.md` — pipeline, module layout, detector contract/flags/
  ownership, registry, builder normalization/ordering, renderer registry, config
  resolution/scoping, security boundaries, determinism.
- `docs/manifest-schema.md` — v1 field reference including additive
  `system.runtime`/`Component.runtime`/`SystemInfo.runtimes`,
  `SystemInfo.description`, `DocsInfo.files`, `Table.basis`, `EnvVar.confidence`,
  `Dependency.managed`/`scope`, route confidence/basis, precedence rules, path
  rules, sorting/dedupe, validation, and a valid compact example.
- `docs/detectors.md` — support matrix and behavior/limits for Node,
  Java/Kotlin/Spring Boot, Python, Go, Rust, plus universal file/git/limits,
  docs enrichment, redaction, deny list, route confidence/`--strict`, and
  cross-ecosystem limitations.
- `docs/testing.md` — runner/layout, fixtures table (including denied sentinel
  warning), commands/verification, suite map, golden test details and update
  procedure, security tests, smoke checks, no-network/no-execution policy.
- `docs/decisions/0001-standalone-cli.md` — updated with runtime/development
  requirements, strict zod deps, in-repo registries, renderers, CLI commands and
  exit codes.
- `docs/decisions/0002-config-filename.md` — updated with strict config/schema
  failure behavior, `init`, config-fed `system` identity, `include`/`ignore`
  scope and `ignore` precedence, detector flags, limit overrides, glob/path
  validation.
- `docs/decisions/0003-basis-and-confidence.md` — updated to match implemented
  schema (basis/confidence/source requirements, heuristic env confidence, basis
  precedence, `--strict` behavior, stderr-only warnings, provenance meanings).
- `docs/decisions/0004-java-spring-support.md` — updated with Maven/Gradle text
  parsing/basis, Spring sub-detector behavior, runtime fields, driver-only DB
  inference, no config/JDBC values, deferred Liquibase/profiles/external BOMs,
  and polyglot v1 support note.
- `docs/plan.md` — checked all Phase 5 boxes and set progress row to
  `| 5 Docs & smoke | complete (2026-12-18) | docs | docs/handoffs/phase-5.md |`.
- `biome.json` — excluded `tests/golden/**` from Biome formatting so golden
  snapshot bytes (2-space JSON/Markdown) remain stable; documented in
  `docs/testing.md`.
- `src/util/redact.ts` — restricted colon-style sensitive assignments to a
  colon followed by whitespace or a quote so command names like
  `pnpm run auth:generate` are no longer falsely redacted; `=` assignments and
  `password: "..."`/`token: ...` still redact.
- `tests/security.test.ts` — added regression test that colon-delimited command
  names are not treated as secret assignments.

Public interfaces: none changed. No schema/config/detector/renderer interface
changes were needed. `src/util/redact.ts`'s exported API is unchanged; only the
sensitive-assignment pattern was tightened.

Key documentation decisions:

- Docs record implemented behavior rather than aspirational plan wording:
  `--strict` filters only low-confidence heuristic routes/env names; Node has no
  route cap while other ecosystem detectors cap routes at 200 per component;
  docs files cap at 100; lockfile resolution is pnpm importers only; config
  `system`/`include` are optional and omitted from `init` defaults; `config`
  detector flag gates env/Spring config extraction.
- README config example includes all sections (`system`, `output`, `detectors`,
  `include`, `ignore`, `limits`) while clearly stating `init` writes a minimal
  config without `system`/`include`.
- `docs/testing.md` calls out the denied sentinel fixtures and forbids reading
  `.env*`, credentials/secrets/key files in fixtures or scanned repos.

Golden test details:

- Fixture: `node-home-tracker` (chosen for full-fidelity coverage: docs,
  redaction, routes, env names, lockfile resolution, tables, denied sentinels;
  no existing inline golden Markdown conflict with `node-pnpm-monorepo` in
  `tests/markdown.test.ts`).
- The test builds the manifest directly through config → file index → all
  registered detectors → docs enrichment → `buildManifest` with a fake
  `GitClient` returning `null` and fixed generator
  `{ name: "repospectra", version: "0.1.0" }`, and no `generatedAt`, so output
  is independent of the clock and the enclosing repo's git state.
- It renders JSON and Markdown twice each, asserts byte-identical repeated
  output, trailing newline, no absolute fixture path, validates parsed JSON with
  `validateManifest`, and compares both outputs byte-for-byte to
  `tests/golden/node-home-tracker/manifest.{json,md}`. Golden files contain no
  sentinel values or absolute paths.
- Update procedure (also in `docs/testing.md`):
  `UPDATE_GOLDEN=1 node --test tests/golden.test.ts`, then run
  `node --test tests/golden.test.ts` and review the diff for intentional output
  changes/no leaks. Never hand-edit golden bytes.
- Existing inline `tests/markdown.test.ts` golden for `node-pnpm-monorepo` was
  left intact and still passes.

Real-world smoke findings (`/home/hugnol/Projects/home-tracker`, read-only):

- `node dist/cli.js scan /home/hugnol/Projects/home-tracker --format json
  --stdout` exited `0`, produced valid `schemaVersion 1` output (31,255 bytes),
  and `validate` exited `0`. `--strict` exited `0` and validated; Markdown
  output exited `0` (6,784 bytes). Repeated JSON scans were deterministic.
- All scans emitted one stderr warning:
  `skipping pnpm-lock.yaml resolution: File "pnpm-lock.yaml" is 287748 bytes,
  exceeding the 262144-byte limit`. This is expected default-limit behavior
  (`maxFileBytes` 262,144); lockfile-resolved versions were therefore omitted
  and declared versions remain. Not a crash or config error. Raising
  `--max-file-bytes` for a one-off scan can enable lockfile resolution.
- No files were written to home-tracker: `repospectra.json`, `repospectra.md`,
  and `repospectra.config.json` are absent; all scan output stayed under
  `/tmp/opencode` and was cleaned up afterwards.
- Output summary: 7 components (`.`, `apps/server`, `apps/web`, `packages/auth`,
  `packages/config`, `packages/db`, `packages/ui`); languages typescript 47,
  javascript 1, sql 1; package manager `pnpm@12.28.0`; build system `turbo`;
  frameworks `@tanstack/react-router`, `hono`, `react`, `tailwindcss`, `vite`;
  8 routes (Hono server root/auth/health/session + TanStack web routes), 4
  tables (`account`, `session`, `user`, `verification` from migration SQL), 10
  env names (declared `.env.schema` keys plus `HOST`/`PORT`/`DATABASE_URL`
  heuristics), docs `README.md` and `docs/plan.md`, and 10 workspace graph
  edges. No absolute paths or secret-looking values appeared in output; no
  sentinel/secret inspection of denied files was performed.
- Noise/correctness observations: system databases lists three distinct
  engine/orm pairs (`{null,drizzle}`, `{sqlite,null}`, `{sqlite,drizzle}`) from
  different components, which is accurate per component but noisy at system
  level; TanStack route `apps/web/src/routes/_auth/route.tsx` produced
  `GET /route` (layout-route convention not specially handled by the heuristic
  extractor). Also smoke caught the `auth:generate` false-positive redaction,
  fixed as noted above; after rebuild it renders unchanged and the JSON has zero
  `[REDACTED]` tokens.
- No read-only smoke command failed, and no scan error occurred.

Verification (final, after all changes):

- `pnpm format` — `biome check --write .`: 150 files checked, no fixes needed.
- `pnpm lint` — `biome check .`: 150 files checked, no fixes applied.
- `pnpm typecheck` — passed (`tsc --noEmit`).
- `pnpm test` — passed: 133 tests, 22 suites, 133 pass, 0 fail (includes new
  golden and redaction regression tests).
- `pnpm build` — passed: `dist/cli.js` 337.54 kB (gzip 78.28 kB), executable.
- Built-CLI smoke under `/tmp/opencode` (cleaned up): JSON scan/validate,
  `--strict` scan/validate, Markdown scan, deterministic repeated JSON,
  no generated files in repo/fixtures or home-tracker, no absolute path leak.

Known limitations / follow-ups:

- Smoke warning for large lockfiles is by design; consider documenting or
  exposing a lockfile-specific cap only if future requirements call for it.
- System database aggregation deliberately keeps distinct nullable engine/orm
  pairs; future schema/UI may want to merge or prioritize these.
- TanStack `route.tsx` layout convention and nested router composition remain
  heuristic gaps (recorded in `docs/detectors.md`).
- Golden test intentionally pins generator version `0.1.0`; update `GENERATOR`
  and regenerate when the package version changes.
- Redaction remains best-effort deterministic pattern matching, not a guarantee
  against arbitrary secret formats; denied files remain the primary safeguard.
- All work is uncommitted; no commit/push was performed per instructions.

Next phase needs: none (v1 Phase 5 complete); future work is listed in
`docs/plan.md` Section 18.
