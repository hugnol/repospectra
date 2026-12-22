from airflow.datasets import Dataset, DatasetAlias
from airflow.decorators import dag as airflow_dag, task, task_group
from airflow.sdk import Asset, AssetAlias

CURATED = Asset(name="curated_orders", uri="s3://warehouse/curated", group="sales")
SCHEDULE_ALIAS = AssetAlias("daily-orders")
LEGACY_ALIAS = DatasetAlias("legacy-orders")


@task_group(group_id="prepare_group")
def prepare():
    @task
    def clean():
        return "clean"

    @task(outlets=[CURATED])
    def enrich():
        return "enrich"

    clean() >> enrich()


@airflow_dag(
    dag_id="taskflow_orders",
    schedule=[CURATED, SCHEDULE_ALIAS, LEGACY_ALIAS],
)
def taskflow_orders():
    prepared = prepare()

    @task(inlets=[Dataset("s3://landing/upstream.csv?key=query-sentinel")])
    def ingest():
        return "ingest"

    @task(
        outlets=[
            CURATED,
            Asset(uri="s3://warehouse/published.csv#private-fragment"),
        ]
    )
    def publish():
        return "publish"

    ingested = ingest()
    published = publish()
    ingested >> published
    prepared
