# Phase 9 handoff

Status: complete (2026-12-22)

Summary: Added static Airflow support for typical DAG/application repositories
as a Python sub-detector. Classic and TaskFlow DAGs now contribute schedules,
tasks/groups, dependencies, produced/consumed assets, plugins, and connection
IDs through an additive optional component field. Asset URIs are sanitized and
redacted, all output is deterministic, and schema version remains 1. No upstream
repository was cloned or scanned, and no scanned code ran.

## What was built

- **Manifest/schema:** `components[].airflow` optionally contains `dags`,
  `plugins`, and `connections`. DAGs carry ID/source/schedule, tasks, task
  groups, dependencies, assets, and heuristic/medium provenance. Produced assets
  carry producer task IDs; consumed assets distinguish `schedule` and `inlet`.
  Builder normalization merges duplicate components/DAGs, unions producers,
  dedupes/sorts every new array, and builder/validator checks reject absolute
  Airflow source paths.
- **Static analysis:** new `python/airflow/` modules tokenize masked Python and
  resolve imports, same-file constants, constructors, decorators, indentation
  blocks, and dependency expressions without Python execution. Supported are
  classic `DAG(...)`, `@dag`, `@task`, `@task_group`, standalone `@asset`,
  operator/sensor/provider aliases, static schedules, identifier/list `>>`/`<<`,
  `Asset`/`Dataset` and simple aliases, `AirflowPlugin`, `AIRFLOW_CONN_*`, and
  static/aliased `get_connection` calls.
- **Assets and safety:** outlets produce assets; inlets and asset schedules
  consume them. Same-file asset functions/constants/lists resolve with cycle
  guards. URI userinfo, query strings, and fragments are removed before the
  existing redactor runs. Connection values and asset query credentials never
  enter output, and assets never become `graph.edges`.
- **Configuration/stacks:** `detectors.airflow` defaults to true and requires
  `python`. `--stack python` controls both; there is no Airflow stack. Shared
  route/database/config/docs flags retain their behavior. Airflow and provider
  packages become declared framework fingerprints while the flag is enabled.
- **Entrypoints/rendering:** files under `dags/` or `src/dags/` become
  entrypoints only when static DAG facts were found. JSON has canonical Airflow
  key ordering and Markdown includes DAG/task/group/dependency/asset summaries.
- **Tests/docs:** added the `airflow-dags` fixture, focused detector/flag/path
  tests, duplicate-component merge coverage, and Airflow JSON/Markdown goldens.
  The golden harness now covers both Node and Airflow; the existing Node golden
  remained unchanged. README, detector/schema/config/architecture/testing docs,
  changelog, plan, and ADR 0005 describe the contract and limits.

## Files added/changed

- Added detector modules:
  `src/detect/ecosystems/python/airflow/{syntax,imports,assets,dags,plugins,orchestration}.ts`.
- Changed detector/shared contracts:
  `src/config.ts`, `src/stacks.ts`, `src/detect/registry.ts`,
  `src/detect/ecosystems/python/{index,frameworks}.ts`.
- Changed manifest/rendering:
  `src/manifest/{schema,builder,validate}.ts`, `src/render/{json,markdown}.ts`.
- Added tests/fixtures/goldens:
  `tests/airflow.test.ts`, `tests/fixtures/airflow-dags/`,
  `tests/golden/airflow-dags/{manifest.json,manifest.md}`.
- Changed tests: `tests/{builder,golden,stacks}.test.ts` and `tests/support.ts`
  (the detector fixture map, builder merge case, golden fixture loop, and stack
  shapes).
- Documentation:
  `README.md`, `CHANGELOG.md`, `docs/{architecture,configuration,detectors,manifest-schema,testing,plan}.md`,
  `docs/decisions/0005-airflow-support.md`, and this handoff.

## Public interfaces

- Manifest schema v1 gains optional `components[].airflow`; no existing field
  was removed or retyped. New exported inferred types include `AirflowInfo`,
  `AirflowDag`, `AirflowTask`, `AirflowDependency`, `AirflowProducedAsset`,
  `AirflowConsumedAsset`, `AirflowPlugin`, and `AirflowConnection`.
- `DetectorName`/`DetectorFlags` gain `airflow`; generated/default config includes
  it. Stack names are unchanged and Airflow follows the Python selection.
- `detectFrameworks(facts, includeAirflow?)` accepts the sub-detector gate;
  dependency parsing and other framework behavior are unchanged.
- `extractAirflowFile(path, text, redact)` is the internal per-file orchestration
  boundary. Existing route/env/database extractor interfaces are unchanged.

## Decisions

- ADR: [`docs/decisions/0005-airflow-support.md`](../decisions/0005-airflow-support.md).
- Airflow facts are heuristic/medium and remain available under `--strict`.
- TaskFlow operator labels are `@task` and `@asset`; standalone `@asset`
  functions are represented as asset-backed DAGs so same-file schedules can
  reference their implicit outputs.
- DAGs merge by ID; dependencies by from/to; assets by nullable
  name/URI/group (plus `via` for consumed assets); anonymous assets also use
  source to avoid accidental cross-definition merges. Producers union and all
  arrays normalize in the builder.
- Only relevant DAG files become entrypoints; Airflow assets do not create
  component graph edges.

## Verification

- `pnpm test` — **170 tests, 28 suites, 170 pass, 0 fail**. Includes repeated
  byte-identical Airflow scans, schema validation, detector/stack gates, dynamic
  skips, redaction, producer merging, and both golden formats.
- `pnpm lint` — pass (192 files checked).
- `pnpm typecheck` — pass.
- `pnpm build` — pass; `dist/cli.js` generated successfully.
- `pnpm smoke:package` — pass (`repospectra-0.1.0.tgz`, offline temp install).
- `git diff --check` — pass.
- Existing Node golden diff — empty; only intentional Airflow goldens were added.
- No commit or push performed.

## Known limitations

- Static parsing is intentionally heuristic, not a Python compiler/runtime AST.
  Dynamic DAG/task IDs are skipped; dynamic or asset-based schedules emit null.
- F-strings, Jinja URIs, computed/concatenated values, computed inlet/outlet
  collections, runtime DAG factories, generated tasks/dependencies, and
  unresolved cross-file asset instances/aliases are skipped.
- Resolution is same-file only. Simple lexical TaskFlow/task-group relationships
  are supported, but dynamic decorator options, nested custom factories, and
  complex group expansion may be incomplete. Same-name functions/variables in
  different scopes are not a full Python symbol table.
- TaskFlow groups may expand to all statically contained tasks for dependency
  analysis; this is not a claim about Airflow's runtime root/leaf semantics.
- Asset URI cleanup is deterministic best-effort for URI authority userinfo,
  queries, and fragments plus existing redaction, not a general secret scanner.
- Typical Airflow repositories are the target. Upstream `apache/airflow`
  monorepo scale/noise/performance hardening and broader cross-file resolution
  were not attempted.

## Next phase needs

- Treat upstream `apache/airflow` hardening as a separate PR with local,
  approved fixtures/corpus inputs; do not clone or use network as part of this
  branch's verification.
- Profile the lightweight parser before broadening upstream coverage, then add
  focused regressions for any missed provider/decorator/dynamic patterns without
  changing shared Python extractor behavior or the v1 compatibility contract.
