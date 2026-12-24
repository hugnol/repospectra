# Phase 11 handoff

Status: complete (2026-12-24)

Summary: Added the `chunks` NDJSON output format for streaming/RAG consumers.
`--format chunks` (default `repospectra.ndjson`) emits a leading `system` record
plus one flattened, self-contained `component` record per line. Each record
repeats `type` and `schemaVersion`, key order matches the JSON renderer via the
shared `sortValue`, and output is byte-for-byte deterministic. `schemaVersion`
stays `1`; the manifest contract is unchanged and no new leak surface is added.

## What was built

- **Renderer:** `src/render/chunks.ts` exports `chunksRenderer`
  (`format: "chunks"`, `extension: ".ndjson"`). Line 1 is a `system` record
  carrying `repository`, `system`, and `graph.edges`; each following line is one
  `component` record. Every record leads with `type` and `schemaVersion`.
- **Shared canonical order:** `src/render/json.ts` now exports `sortValue`, so the
  chunks renderer reuses the exact JSON key ordering instead of duplicating it.
- **Registration:** `src/render/index.ts` registers the renderer; `listFormats()`
  now returns `chunks, json, markdown`, which also makes `chunks` valid in config
  `output.files` (validated against the registry).
- **CLI:** no command changes; `chunks` works with `--format`, `--out`,
  `--stdout`, `--check`, and `--strict` through the existing render path.
- **Tests:** `tests/chunks.test.ts` (10 tests) covers registration, record shape
  and ordering, determinism, self-contained components, canonical key order,
  `generatedAt` placement, absolute-path/home guards, and CLI `--format chunks`
  with `--stdout`/`--out`/`--check`/`--strict`. `tests/cli.test.ts` updated for the
  new registered-format list in the unknown-format error.

## Files added/changed

- Added: `src/render/chunks.ts`, `tests/chunks.test.ts`, this handoff.
- Changed: `src/render/json.ts` (export `sortValue`), `src/render/index.ts`
  (register renderer), `tests/cli.test.ts` (format-list assertion), `README.md`,
  `docs/architecture.md`, `docs/plan.md`, `docs/testing.md`, `CHANGELOG.md`.

## Public interfaces

- New exported `chunksRenderer` from `src/render/chunks.ts`; new exported
  `sortValue` from `src/render/json.ts`.
- New registered format `chunks` (`.ndjson`); `listFormats()` order changed to
  `chunks, json, markdown`.
- No manifest schema change; `schemaVersion` remains `1`.

## Verification

- `pnpm test` — 189 tests, 30 suites, all pass (10 new chunks tests).
- `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm smoke:package` — pass.
- `git diff --check` — pass.
- Manual: `scan --format chunks --stdout` on a fixture emits one system line plus
  one component line, each valid JSON with `type`/`schemaVersion`.

## Known limitations

- Chunks are component-grained, not semantic source chunking; they describe
  components, not files or functions.
- The renderer builds the full NDJSON string in memory (consistent with the JSON
  renderer); manifests are bounded by `maxFiles`/`maxFileBytes`, so true
  streaming is not needed for v1.
- Component records include full component facts (including script values, which
  are redacted in production); unlike Markdown, chunks do not hide script
  command values.

## Next phase needs

- Structured `diagnosticsSummary` (counts of skipped/capped files) is the next
  planned feature, then `uv.lock`/`Cargo.lock` resolution and table confidence.
