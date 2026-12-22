# ADR 0005: Airflow Support

## Status

Accepted (2026-12-22)

## Context

Airflow repositories describe important system behavior in Python DAGs rather
than HTTP routes or package entrypoints alone. Downstream manifest consumers
need DAG schedules, task relationships, and data assets to understand that
orchestration. Airflow also permits extensive runtime metaprogramming, dynamic
provider imports, and connection/asset values that may contain credentials.
Importing or executing scanned DAGs would violate repospectra's offline,
no-execution boundary, and hardening against the upstream `apache/airflow`
monorepo is a distinct scale/noise problem.

The first pass therefore targets typical Airflow DAG/application repositories.
It must be additive to manifest schema v1 and must not alter existing Python
route/env/database behavior.

## Decision

### Manifest contract

Add optional `components[].airflow` with `dags`, `plugins`, and `connections`.
`schemaVersion` remains `1`; the field is omitted without facts. DAGs contain
`id`, `source`, nullable `schedule`, tasks, task-group IDs, task dependencies,
produced/consumed assets, `basis: "heuristic"`, and `confidence: "medium"`.
Tasks contain `id`, `operator`, and `source`; dependencies contain `from`, `to`,
and `source`. TaskFlow operator names are `@task` and `@asset`.

Produced and consumed assets have nullable `name`/`uri`/`group`, provenance, and
confidence. Produced assets also contain sorted producer task IDs; consumed
assets use `via: "schedule" | "inlet"`. Plugins contain class names and
connections contain IDs only. Assets never become `graph.edges`, which remains
reserved for component/workspace relationships.

The builder merges duplicate component and DAG contributions deterministically.
DAGs merge by ID, tasks by ID, dependencies by from/to, assets by their nullable
identity (plus `via` for consumed assets), plugins by name, and connections by
ID. Producer IDs union. All new arrays sort and dedupe in the builder, and all
Airflow sources receive the same relative-path assertions as existing facts.
JSON receives canonical key orders; Markdown renders concise DAG/task/asset
sections.

### Detector and stack ownership

Add `detectors.airflow`, default `true`, to config and `DetectorFlags`. Extraction
runs inside the Python detector only when both `python` and `airflow` are true.
There is no `--stack airflow`: selecting `python` enables Airflow and selecting
only other ecosystems disables it. Stack selection overrides this flag along
with ecosystem flags; shared `routes`/`database`/`config`/`docs` behavior remains
independent. Airflow dependency fingerprints cover `apache-airflow` and
`apache-airflow-providers-*` while the flag is enabled; when Airflow facts exist
without a declared dependency, a heuristic `apache-airflow` fingerprint is
added.

Airflow reads use existing Python deepest-component ownership, source filtering,
deny-list enforcement, binary handling, and size limits. Statically relevant
DAG files under `dags/` and `src/dags/` become entrypoints.

### Static extraction and security

Use a TypeScript tokenizer/lightweight parser over masked Python source. Do not
import modules, invoke Python, resolve runtime factories, or use the network.
Support classic `DAG(...)` (including `with DAG(...) as dag` and
`dag = DAG(...); with dag:`), TaskFlow `@dag`/`@task`/`@task_group` decorators
(including `@task.*` variants and `.expand`/`.map`), `with TaskGroup(...)`
context blocks, `*Operator`/`*Sensor` constructors from Airflow, provider,
third-party, local, and aliased imports (including
`.partial(...).expand_kwargs(...)` chains), static `task_id`/function names,
identifier/list `>>`/`<<` and implicit TaskFlow/XCom argument dependencies,
`AirflowPlugin` subclasses, `AIRFLOW_CONN_*` names, and static
`get_connection` arguments.

Support static string schedules; dynamic and asset-based schedules emit `null`.
Resolve `Asset`, Airflow 2.x `Dataset`, simple `AssetAlias`/`DatasetAlias`, and
same-file constants/import aliases for outlets, inlets, and asset schedules.
Standalone `@asset` functions are represented as asset-backed DAGs and can be
referenced by same-file asset schedules.

Skip dynamic DAG/task IDs, f-strings, Jinja URIs, computed values/collections,
and unresolved cross-file asset instances. Strip URI userinfo, query strings,
and fragments before applying the existing redactor. Never emit connection
values or asset query credentials.

## Verification and limits

Cover classic/TaskFlow/asset DAGs, aliases, schedules, groups, dependencies,
multiple producers, plugins, providers, connections, dynamic skips, redaction,
schema validation, flags, stacks, duplicate merges, sorting, and determinism in
`tests/airflow.test.ts`, builder/stack tests, and Airflow JSON/Markdown goldens.
The existing Node golden must remain unchanged.

Dynamic metaprogramming, generated tasks/dependencies, broad cross-file
resolution, custom task-function/task-group library expansion, custom execution
semantics, and upstream `apache/airflow` monorepo scale/noise hardening remain
follow-up work. All findings are heuristic/medium rather than claims of runtime
equivalence.
