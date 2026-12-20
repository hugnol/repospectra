# Phase 7 handoff

Status: complete (2026-12-20)

Summary: Built and scanned a pinned 12-repository read-only corpus (six
legacy, six modern) outside the repository, then fixed the real-world gaps it
exposed without changing the manifest schema or detector/renderer boundaries.

## Corpus

Shallow clones pinned under `/tmp/opencode/repospectra-corpus/`; scan output
under `/tmp/opencode/repospectra-runs/`. Third-party checkouts are not committed
and the runner is not part of CI.

- Legacy: `expressjs/express`, `moment/moment`, `google/guava`,
  `django/django`, `rclone/rclone`, `BurntSushi/ripgrep`.
- Modern: `honojs/hono`, `spring-projects/spring-petclinic`,
  `fastapi/fastapi`, `gofiber/fiber`, `t3-oss/create-t3-turbo`,
  `tokio-rs/axum`.
- Pinned SHAs and per-repository verification details are recorded in
  `docs/testing.md`.

## Findings and fixes

1. **Java source scanner hung on Guava.** `findClasses` checked class-annotation
   gaps with a backtracking regex and rescanned brace bodies per class; Guava's
   annotated nested classes spun at full CPU for >10 minutes. Replaced gap
   matching with linear modifier/annotation walks and precomputed brace pairs.
   Guava now completes in ~2s (18 expected non-default Maven profile warnings).
2. **Duplicate component IDs discarded whole ecosystems.** A root with both
   `package.json` and `pyproject.toml` emitted two `"."` components; the builder
   kept the first (Node) and dropped Django's Python component. Builder now
   merges same-ID/path contributions, choosing the primary ecosystem by
   deepest-owned source-file count (then language/kind strength), and unions
   entrypoints, scripts, deps, frameworks, env, config, routes, database, docs.
3. **Node product extraction included tests/docs/examples.** Hono reported 114
   mostly test routes and benchmark/runtime-test env names; Express env included
   examples/test support. Added a shared Node non-product source filter (tests,
   `*.test.*`/`*.spec.*`, docs, examples, benchmarks, fixtures, build output)
   for routes, env heuristics, and database scanning. Hono is now 5 adapter
   routes and 0 env names; Express env is 1 (`NODE_ENV`).
4. **Legacy Node entrypoints were missed.** Root `index.*` files are now
   entrypoints and classify a package as `library`; Express now reports
   `entrypoints: ["index.js"]` and `kind: "library"`.
5. **Python scanned docs/examples and test requirements as product facts.**
   FastAPI's 200-route cap was entirely `docs_src/` examples; Django pulled
   Sphinx/docs dependencies from `docs/requirements.txt`; Rclone picked up
   `pytest`/pip from `cmd/serve/s3/s3tests/requirements.txt`. Python now skips
   tests and docs/example trees for entrypoints, routes, env, entity/migration
   scanning, and requirements discovery (including test-suite dirs such as
   `s3tests`). FastAPI now has 0 routes and no warning; Django and Rclone have
   clean dependency/framework sets.
6. **Next.js `src/app` and `src/pages` routes were missed.**
   `create-t3-turbo`'s Next app reported no routes. `extractNextRoutes` now
   recognises the optional `src/` prefix; the Next component reports its `/`,
   `/api/auth/*`, and `/api/trpc/:trpc` routes.
7. **Rust `diesel-async` engine and example migrations were missed.**
   `diesel-async` postgres features now infer `postgresql`; migration SQL in
   workspace member examples (but not tests/benches) is collected. Axum's
   Diesel examples now report `migrations: "diesel"` and `users` tables.

## Files added/changed

- Added: `src/detect/ecosystems/node/common.ts`,
  `docs/handoffs/phase-7.md`.
- Changed: `src/manifest/builder.ts`;
  `src/detect/ecosystems/java/source.ts`;
  `src/detect/ecosystems/node/{index,package-json,routes,env,database}.ts`;
  `src/detect/ecosystems/python/{common,index,env,manifest}.ts`;
  `src/detect/ecosystems/rust/{common,index,frameworks}.ts`.
- Tests: `tests/builder.test.ts`, `tests/java.test.ts`, `tests/node.test.ts`,
  `tests/node-fidelity.test.ts`, `tests/python.test.ts`, `tests/rust.test.ts`,
  `tests/stack-matrix.test.ts` (shared cross-stack regression contract plus
  Node+Python root merge through the CLI).
- Docs: `docs/architecture.md`, `docs/manifest-schema.md`,
  `docs/detectors.md`, `docs/testing.md`, `docs/plan.md`.

## Public interfaces

No schema, CLI, detector, or renderer interface changed. Builder behavior for
duplicate component IDs changed from first-wins to cross-ecosystem merging.

## Verification

- `pnpm test` — 155 tests, 24 suites, 155 pass, 0 fail. Coverage audit
  (`node --test --experimental-test-coverage`) reports ~90% lines / ~80%
  branches; the stack matrix and Node flag/noise tests close the remaining
  cross-stack scenario gaps.
- `pnpm typecheck`, `pnpm lint`, `pnpm build` — pass.
- Final 12-repository corpus run: all JSON scans exit 0, `validate` and
  `--strict` validate, repeat scans byte-identical, Markdown renders. Only
  expected warnings remain: Guava 18 non-default Maven profiles and Petclinic 2.
- No golden files changed.

## Known limitations / next steps

- Framework repositories do not list their own framework (FastAPI, Django,
  Hono, Express, Fiber) under `system.frameworks` because frameworks are
  dependency-fingerprinted; self-identification is a possible future heuristic.
- Python `main.py`/`wsgi.py`/`asgi.py` entrypoint heuristics remain broad for
  large libraries (Django reports internal `main.py` files alongside
  `django/__main__.py`); narrowing by package/app context would need careful
  compatibility tests.
- Corpus acquisition and pinned snapshot remain manual under `/tmp`; CI stays
  network-free. Re-run the corpus when changing shared extraction behavior and
  reduce any new failure to a minimal offline fixture.
