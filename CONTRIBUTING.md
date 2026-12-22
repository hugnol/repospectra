# Contributing to repospectra

Thanks for your interest in improving `repospectra`. Contributions of all sizes
are welcome: bug fixes, detector improvements, additional fixtures, docs
clarifications, and tests. This guide explains how to set up, verify, and submit
changes.

## Development requirements

- **Runtime for the built CLI:** Node `>=20` (`dist/cli.js`).
- **Development and tests:** Node `>=22.6` for native TypeScript type stripping
  used by `pnpm dev` and `pnpm test`.
- **Package manager:** pnpm (the repo pins `packageManager: pnpm@12.29.0`).

Set up and verify the toolchain from the repository root:

```bash
pnpm install
pnpm format
pnpm lint
pnpm typecheck
pnpm test
pnpm build
node dist/cli.js --help
```

`pnpm install` installs dependencies; `pnpm build` emits `dist/cli.js` with the
`repospectra` bin entry. During development you can also run `node src/cli.ts`
or `pnpm dev`. See `README.md` and `docs/` for command, schema, and detector
details.

## Local verification

Run the relevant checks before opening a pull request:

```bash
pnpm format        # biome check --write .
pnpm lint          # biome check .
pnpm typecheck     # tsc --noEmit
pnpm test          # node --test
pnpm build         # tsdown -> dist/cli.js
pnpm smoke:package # pack, inspect, and smoke the installed CLI offline
```

- Run an individual test file with `node --test tests/<name>.test.ts`.
- Run the built CLI smoke check with
  `node dist/cli.js --help` and, for example,
  `node dist/cli.js scan tests/fixtures/node-pnpm-monorepo --format json --stdout`.
- All tests and smoke checks must pass without network access.
- Tests must never execute scripts, package managers, or build tools from a
  scanned repository.

## Coding and architecture expectations

- **Separation of concerns:** ecosystem and enrichment detectors should detect
  facts and emit evidence/confidence; the manifest builder owns identity,
  ordering, dedupe, scope, and validation; renderers only format a validated
  manifest. Do not put rendering logic in detectors or detection logic in
  renderers.
- **Strict validation:** config and manifest schemas are strict. Unknown keys,
  invalid option values, dangling references, and path escapes should fail fast
  with clear, actionable diagnostics instead of being silently ignored or
  patched over.
- **Determinism:** output must be byte-for-byte deterministic for the same
  inputs. Use relative POSIX (`/`) paths only and stable sorting/deduping; never
  emit absolute paths, timestamps by default, or machine-specific data.
- **Streams and exit codes:** rendered output goes to stdout (or files);
  diagnostics and warnings go to stderr only. Preserve the documented exit
  codes (`0` success, `1` usage/scan/check/init errors, `2` config or
  validation errors).
- **No execution, no network:** the scanner and its tests must not execute
  scanned repository code, install dependencies, or make network requests.
- **Types and style:** code is TypeScript ESM with explicit types where they aid
  clarity. Follow Biome formatting/lint rules (`pnpm format` / `pnpm lint`).
- **Tests required:** behavior changes and bug fixes need tests covering the
  new behavior and edge cases. Add or extend fixtures when a detector change
  needs representative input. Update existing tests when behavior intentionally
  changes.
- **Documentation:** update `README.md` and relevant `docs/` files whenever
  user-visible behavior, CLI flags, config fields, manifest schema, or detector
  coverage changes. If you are following the project's internal planning
  workflow, keep associated notes/handoffs consistent as well; outside
  contributors are not required to produce internal phase documents.

## Fixtures, golden files, and secret-handling rules

Fixtures live under `tests/fixtures/` and intentionally look like small sample
projects. Golden snapshots for `node-full-monorepo` live under
`tests/golden/node-full-monorepo/`.

### Security rules for test data

- **Never read, print, copy, search inside, or commit** `.env*` files,
  credentials, secrets, private keys, certificates, or keystores — in fixtures,
  temp directories, or any scanned repository.
- Deny-listed fixture files (for example `.env`, `credentials.json`,
  `secrets.txt`, keys/certs) are git-ignored and are not part of a fresh clone.
  Do not add them to git or recreate them with real values. When tests need a
  denied sentinel, tests dynamically create harmless temp files with sentinel
  values.
- Use only obviously fake sentinel values for safe test data, and never include
  real credentials, tokens, customer data, or proprietary files.
- `.env.example` and `.env.schema` may be committed for safe key-name fixtures,
  but still never put real values in them and treat them as sensitive for manual
  inspection.
- Scanner code must never bypass the deny-list, and tests must assert denied
  sentinel values do not appear in manifests or output.

### Updating golden snapshots

Only regenerate golden files for intentional schema, detector, or renderer
changes. From the repository root:

```bash
UPDATE_GOLDEN=1 node --test tests/golden.test.ts
node --test tests/golden.test.ts
```

Then review the diff in `tests/golden/node-full-monorepo/manifest.json` and
`manifest.md` for correctness: no leaked values or sentinels, no absolute paths,
and stable ordering. Never hand-edit golden bytes; let the renderer regenerate
them. `tests/golden/**` is excluded from Biome formatting so exact bytes remain
stable.

## Pull requests and commits

- Create a focused topic branch from `main` and open a pull request; do not
  push changes directly to `main`.
- Keep changes focused and scoped; avoid unrelated refactors in the same pull
  request.
- Use the pull request template (`.github/PULL_REQUEST_TEMPLATE.md`) and
  complete all sections accurately.
- Include tests for behavior changes and update docs where relevant.
- Provide a clear summary: what changed, why, how it was verified, and any
  notable trade-offs or follow-ups.
- Ensure formatting, lint, typecheck, tests, and build pass locally.
- Conventional Commits (for example `feat:`, `fix:`, `docs:`, `test:`) are
  recommended but optional. Clear, descriptive commit messages are what matter.
- No CLA or DCO sign-off is required. By contributing, you agree your
  contribution is provided under the repository's MIT license.
- Do not include secrets, `.env*` contents, or unscoped proprietary manifests
  in commits, issues, or pull requests; sanitize any shared scan output.

## Reporting bugs and getting help

- For bugs or feature requests, open a GitHub issue with the `repospectra`
  version, minimal reproduction, expected vs. actual behavior, and sanitized
  output where relevant. Do not attach real secrets or `.env` files.
- For security vulnerabilities, do **not** open a public issue. Follow
  [`SECURITY.md`](SECURITY.md) and use GitHub private vulnerability reporting.
- All participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
