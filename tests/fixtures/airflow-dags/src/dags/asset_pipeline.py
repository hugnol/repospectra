from airflow.datasets import Dataset
from airflow.sdk import asset


@asset
def seed_orders():
    return "seed"


@asset(
    name="modeled_orders",
    uri="s3://warehouse/modeled",
    group="sales",
    schedule=[seed_orders, Dataset("s3://landing/model-input")],
)
def modeled_orders():
    return "modeled"
