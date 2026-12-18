# Phase 0 handoff

Status: complete
Summary: Bootstrapped the standalone `repospectra` repository at
`~/Projects/repospectra` with git (`main`), pnpm package metadata, strict ESM
TypeScript config, Biome formatting/linting, tsdown build config, docs tree,
AGENTS.md, ADRs, license, README, and a minimal CLI stub exposing
`--version` / `--help` with `scan`, `init`, and `validate` stubbed as not
implemented.

Files added/changed:

- `package.json`, `pnpm-lock.yaml`
- `tsconfig.json`, `biome.json`, `tsdown.config.ts`, `.gitignore`
- `LICENSE`, `README.md`, `AGENTS.md`
- `docs/plan.md` (canonical copy; Phase 0 boxes checked and progress log updated)
- `docs/architecture.md`, `docs/manifest-schema.md`, `docs/detectors.md`, `docs/testing.md` (placeholders)
- `docs/decisions/0001-standalone-cli.md`
- `docs/decisions/0002-config-filename.md`
- `docs/decisions/0003-basis-and-confidence.md`
- `docs/decisions/0004-java-spring-support.md`
- `docs/handoffs/.gitkeep`, `docs/handoffs/phase-0.md`
- `src/cli.ts`
- `tests/cli.test.ts`

Public interfaces:

- CLI executable `repospectra -> ./dist/cli.js` (built from `src/cli.ts` with
  shebang preserved, executable bit set by tsdown).
- `repospectra --version` / `-v` prints `0.1.0` and exits `0`.
- `repospectra --help` / `-h` prints usage listing planned `scan`, `init`,
  `validate` commands and exits `0`.
- `repospectra scan|init|validate ...` prints
  `repospectra: "<command>" is not implemented yet.` to stderr and exits `1`.
- No command prints help and exits `1`; unknown command prints diagnostic +
  help to stderr and exits `1`.
- `repospectra help` also prints help and exits `0`.
- No library exports yet.

Decisions:

- License: MIT, 2026, "repospectra contributors".
- Dependency versions installed (with caret ranges): runtime `zod ^4.6.7`,
  `yaml ^2.9.1`, `smol-toml ^1.9.1`, `fast-xml-parser ^5.12.1`; dev
  `typescript ^7.0.2`, `@types/node ^26.6.12`, `@biomejs/biome ^2.6.11`,
  `tsdown ^0.23.10`, `zod-to-json-schema ^3.25.2`.
- `packageManager` set to `pnpm@12.29.0`; `engines.node` `>=20`.
- `tsconfig.json` inherits home-tracker base compiler options plus
  `allowImportingTsExtensions: true` and `noEmit: true` so `node src/cli.ts`
  and native TS tests can use explicit `.ts` relative imports while tsdown
  handles emit. `include: ["src", "tests"]`.
- `tsdown.config.ts` sets `outExtensions: () => ({ js: ".js" })` because tsdown
  defaults ESM output to `.mjs`; `dist/cli.js` matches the `bin` entry.
- `biome.json` uses tabs, double quotes, recommended rules, ignores
  `dist`/`node_modules`, and excludes `docs/plan.md` from formatting to keep
  the plan copy verbatim.
- `tests/cli.test.ts` spawns `src/cli.ts` via `execFile(process.execPath, ...)`
  (no shell); Node 26 test runner discovers `.ts` tests with `node --test`, so
  the default test script was kept.
- ADRs 0001–0004 created as short records matching the plan.

Verification:

- `pnpm install` — passed (deps installed; lockfile generated).
- `pnpm test` — passed (2 tests, 0 failures).
- `pnpm typecheck` — passed (`tsc --noEmit`, TypeScript 7.0.2).
- `pnpm lint` — passed (`biome check .`, 16 files checked).
- `pnpm build` — passed (`tsdown`, emits `dist/cli.js`, executable).
- `node dist/cli.js --version` — printed `0.1.0`.
- `node dist/cli.js --help` — printed help with `scan`, `init`, `validate`.
- `node dist/cli.js scan` — printed not-implemented message to stderr, exit 1.

Known limitations:

- `scan`, `init`, `validate` are stubs only; no manifest schema, config
  parsing, detectors, git/filesystem access, or renderers exist yet.
- Docs placeholders and ADRs are intentionally brief; full docs are Phase 5.
- Native TS execution requires Node `>=22.6` for development (target runtime
  remains Node `>=20` via bundled `dist/cli.js`). Keep new source erasable TS
  syntax and explicit `.ts` extensions on relative imports for `node --test`.

Next phase needs:

- Read `AGENTS.md`, `docs/plan.md` (Sections 3, 5, 6, 9, 11, 12 Phase 1),
  and `docs/decisions/` before implementing Phase 1.
- Phase 1 owns `src/manifest/schema.ts`, `src/manifest/builder.ts`,
  `src/config.ts`, `src/detect/files.ts`, `src/detect/git.ts`,
  `src/detect/ecosystems/node/`, and `src/render/index.ts` + `json.ts`.
- Shared interfaces (`src/manifest/schema.ts`, `src/detect/registry.ts`,
  `src/render/index.ts`, `docs/plan.md`) are orchestrator-owned per plan
  Section 13; propose changes in the handoff if they must differ.
- Note `zod` is v4 and TypeScript is v7 (`tsc` native); verify library API
  usage accordingly.
