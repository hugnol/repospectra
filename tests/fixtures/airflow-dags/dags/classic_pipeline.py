from airflow import DAG as AirflowDAG
from airflow.datasets import Dataset
from airflow.operators.python import PythonOperator as PO
from airflow.providers.amazon.sensors.s3 import S3KeySensor
from airflow.sdk import Asset
from other_assets import EXTERNAL_ASSET

INPUT = Dataset("s3://incoming/orders.csv?download=query-sentinel#private-fragment")
OUTPUT = Asset(
    name="orders",
    uri="s3://alice:not-a-real-password@warehouse/AKIA1234567890ABCDEF/orders.csv?token=query-sentinel#private-fragment",
    group="sales",
)
OUTLETS = [OUTPUT]


def build_schedule():
    return None


def compute_outlets():
    return []


with AirflowDAG(
    "classic_orders",
    schedule_interval="@daily",
) as dag:
    extract = PO(
        task_id="extract",
        python_callable=print,
        outlets=OUTLETS,
    )
    wait_for_orders = S3KeySensor(
        task_id="wait_for_orders",
        bucket_key="orders.csv",
        inlets=[INPUT],
    )
    load_orders = PO(
        task_id="load_orders",
        python_callable=print,
        outlets=[OUTPUT],
    )
    dynamic_outlets = PO(
        task_id="dynamic_outlets",
        python_callable=print,
        outlets=[
            Asset(uri=f"s3://warehouse/{build_schedule()}"),
            Asset(uri="s3://warehouse/{{ ds }}/orders.csv"),
        ],
    )
    computed_outlets = PO(
        task_id="computed_outlets",
        python_callable=print,
        outlets=compute_outlets(),
    )
    external_outlets = PO(
        task_id="external_outlets",
        python_callable=print,
        outlets=[EXTERNAL_ASSET],
    )

    extract >> wait_for_orders
    wait_for_orders >> [load_orders, dynamic_outlets]
    load_orders >> computed_outlets
    computed_outlets << external_outlets


dynamic_schedule = AirflowDAG(
    dag_id="dynamic_schedule",
    schedule=build_schedule(),
)
