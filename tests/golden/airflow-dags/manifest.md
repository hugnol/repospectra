# orders-airflow

## System

- **ID:** `orders-airflow`
- **Repository:** `airflow-dags` (root `.`)
- **Components:** 1
- **Languages:** `python` (6 files)
- **Runtimes:** `python` >=3.11
- **Package managers:** `pip`
- **Frameworks:** `apache-airflow` (>=2.9), `apache-airflow-providers-amazon` (>=8.0)

## Component: orders-airflow (`.`)

- **Kind:** `application`
- **Ecosystem:** `python`
- **Language:** `python`
- **Runtime:** `python` >=3.11
- **Path:** `.`
- **Entrypoints:** `dags/classic_pipeline.py`, `dags/taskflow_pipeline.py`, `src/dags/asset_pipeline.py`
- **Frameworks:** `apache-airflow` (>=2.9), `apache-airflow-providers-amazon` (>=8.0)
- **Routes:** 0
- **Airflow:** DAGs: 5; plugins: 1; connections: 2
  - DAG `classic_orders` — schedule `@daily`, source `dags/classic_pipeline.py:25`, confidence `medium`
    - **Tasks:** `computed_outlets` (`PythonOperator`), `dynamic_outlets` (`PythonOperator`), `external_outlets` (`PythonOperator`), `extract` (`PythonOperator`), `load_orders` (`PythonOperator`), `wait_for_orders` (`S3KeySensor`)
    - **Dependency:** `external_outlets` → `computed_outlets` — source `dags/classic_pipeline.py:66`
    - **Dependency:** `extract` → `wait_for_orders` — source `dags/classic_pipeline.py:63`
    - **Dependency:** `load_orders` → `computed_outlets` — source `dags/classic_pipeline.py:65`
    - **Dependency:** `wait_for_orders` → `dynamic_outlets` — source `dags/classic_pipeline.py:64`
    - **Dependency:** `wait_for_orders` → `load_orders` — source `dags/classic_pipeline.py:64`
    - **Produces:** `s3://warehouse/[REDACTED]/orders.csv` (name `orders`, group `sales`) — tasks `extract`, `load_orders`, source `dags/classic_pipeline.py:9`
    - **Consumes:** `s3://incoming/orders.csv` — via `inlet`, source `dags/classic_pipeline.py:8`
  - DAG `dynamic_schedule` — schedule unknown, source `dags/classic_pipeline.py:69`, confidence `medium`
  - DAG `modeled_orders` — schedule unknown, source `src/dags/asset_pipeline.py:10`, confidence `medium`
    - **Tasks:** `modeled_orders` (`@asset`)
    - **Produces:** `s3://warehouse/modeled` (name `modeled_orders`, group `sales`) — tasks `modeled_orders`, source `src/dags/asset_pipeline.py:10`
    - **Consumes:** `s3://landing/model-input` — via `schedule`, source `src/dags/asset_pipeline.py:14`
    - **Consumes:** `seed_orders` — via `schedule`, source `src/dags/asset_pipeline.py:5`
  - DAG `seed_orders` — schedule unknown, source `src/dags/asset_pipeline.py:5`, confidence `medium`
    - **Tasks:** `seed_orders` (`@asset`)
    - **Produces:** `seed_orders` — tasks `seed_orders`, source `src/dags/asset_pipeline.py:5`
  - DAG `taskflow_orders` — schedule unknown, source `dags/taskflow_pipeline.py:23`, confidence `medium`
    - **Tasks:** `clean` (`@task`), `enrich` (`@task`), `ingest` (`@task`), `publish` (`@task`)
    - **Task groups:** `prepare_group`
    - **Dependency:** `clean` → `enrich` — source `dags/taskflow_pipeline.py:20`
    - **Dependency:** `ingest` → `publish` — source `dags/taskflow_pipeline.py:45`
    - **Produces:** `s3://warehouse/published.csv` — tasks `publish`, source `dags/taskflow_pipeline.py:37`
    - **Produces:** `s3://warehouse/curated` (name `curated_orders`, group `sales`) — tasks `enrich`, `publish`, source `dags/taskflow_pipeline.py:5`
    - **Consumes:** `s3://landing/upstream.csv` — via `inlet`, source `dags/taskflow_pipeline.py:30`
    - **Consumes:** `s3://warehouse/curated` (name `curated_orders`, group `sales`) — via `schedule`, source `dags/taskflow_pipeline.py:5`
    - **Consumes:** `daily-orders` — via `schedule`, source `dags/taskflow_pipeline.py:6`
    - **Consumes:** `legacy-orders` — via `schedule`, source `dags/taskflow_pipeline.py:7`
  - **Plugins:** `RepoPlugin`
  - **Connections:** `archive`, `warehouse`
- **Environment:** `AIRFLOW_CONN_ARCHIVE`, `AIRFLOW_CONN_WAREHOUSE`
- **Runtime dependencies:** `apache-airflow` (>=2.9), `apache-airflow-providers-amazon` (>=8.0)

## Graph

No graph edges.
