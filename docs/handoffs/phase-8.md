# Phase 8 handoff

Status: complete (2026-12-20)

Summary: Prepared v0.1.0 for public npm distribution and added workflow
integrations: stack presets, a managed pre-commit hook installer, CI templates
for Azure Pipelines/GitHub Actions/GitLab CI, packed-package verification, and
tag-triggered publishing. No manifest schema or renderer changes.

## What was built

- **Stack presets:** `src/stacks.ts` defines `all`, `node`, `java`, `python`,
  `go`, and `rust`. `scan --stack <list>` overrides ecosystem detector flags for
  one run while preserving shared `routes`/`database`/`config`/`docs` flags;
  `init --stack <list>` persists the same ecosystem selection in generated
  config. Lists support comma-separated/repeated values, normalization,
  deduplication, and fail fast for unknown names or mixed `all,node`.
- **Pre-commit hooks:** `src/hooks.ts` + `repospectra hook install/uninstall`
  manage a marked pre-commit hook in the repository's actual hooks directory
  (including custom `core.hooksPath`). Hooks prefer local
  `node_modules/.bin/repospectra`, fall back to `PATH`, run `scan . --check`,
  propagate exit codes, refuse to overwrite user hooks without `--force`, and
  uninstall only managed hooks.
- **Packed-install smoke:** `scripts/smoke-package.mjs` and
  `pnpm smoke:package` pack with `prepack`, verify tarball contents
  (`dist`, `package.json`, `README.md`, `LICENSE`, `CHANGELOG.md` only), install
  offline into a clean temporary consumer using the existing pnpm store, and
  exercise the installed binary (`--version`, `--help`, JSON scan, `validate`,
  `--strict`, Markdown, and missing-output `--check` without writing into the
  scanned sample).
- **CI/release:** `.github/workflows/ci.yml` now packs once and has Node
  20/22/24 runtime jobs install and smoke the tarball instead of invoking
  `dist/cli.js` directly. `.github/workflows/release.yml` verifies the `v*` tag
  matches `package.json`, runs checks, packs/smokes the exact tarball, publishes
  with npm Trusted Publishing (GitHub Actions OIDC) and provenance when the
  version is not already on npm, and verifies the published version.
- **Docs/templates:** added `docs/integrations.md`, `RELEASING.md`, and
  `examples/ci/{azure-pipelines,github-actions,gitlab-ci}.yml`; updated README
  install/usage/hook/stack docs, configuration, architecture, testing,
  contributing, changelog, and plan.

## Files added/changed

- Added: `src/stacks.ts`, `src/hooks.ts`, `scripts/smoke-package.mjs`,
  `examples/ci/azure-pipelines.yml`, `examples/ci/github-actions.yml`,
  `examples/ci/gitlab-ci.yml`, `docs/integrations.md`, `RELEASING.md`,
  `docs/handoffs/phase-8.md`, `tests/stacks.test.ts`, `tests/hooks.test.ts`,
  `.github/workflows/release.yml`.
- Changed: `package.json`, `src/cli.ts`, `src/config.ts`,
  `.github/workflows/ci.yml`, `README.md`, `docs/configuration.md`,
  `docs/architecture.md`, `docs/testing.md`, `CONTRIBUTING.md`, `CHANGELOG.md`,
  `docs/plan.md`.

## Public interfaces

- New CLI flags: `scan --stack <list>`, `init --stack <list>`.
- New CLI command group: `hook install [dir] [--force]`,
  `hook uninstall [dir]`.
- New package script/lifecycle: `prepack` (runs build), `smoke:package`.
- Manifest schema and renderer formats are unchanged.

## Verification

- `pnpm test` — 165 tests, 26 suites, 165 pass, 0 fail (includes stack preset
  and hook integration tests).
- `pnpm typecheck`, `pnpm lint`, `pnpm build` — pass.
- `pnpm smoke:package` — passes locally using offline temp consumer install.
- Explicit pre-packed tarball smoke (`node scripts/smoke-package.mjs <tarball>`)
  covered for CI runtime jobs.

## Known limitations / next steps

- `repospectra@0.1.0` was published manually on 2026-12-20 with interactive
  security-key 2FA. The `v0.1.0` git tag/GitHub release and post-publish
  verification remain.
- The release workflow now uses npm Trusted Publishing/OIDC with no long-lived
  token and skips publish when the target version already exists. Configure the
  GitHub Actions trusted publisher on npmjs.com before the next trusted release
  (new trusted-publisher configurations must complete their first trusted
  publish within 2 days or be recreated).
- Stack presets gate ecosystem detectors only; shared extractors keep their
  config values and Helm enrichment remains under the `config` flag.
- Native hook scripts require a POSIX `sh` (available via Git Bash on Windows).
- `pnpm smoke:package` relies on an existing pnpm store populated by
  `pnpm install`; it does not fetch from the registry.
