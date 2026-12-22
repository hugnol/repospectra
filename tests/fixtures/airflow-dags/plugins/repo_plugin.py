import os

from airflow.hooks.base import BaseHook
from airflow.plugins_manager import AirflowPlugin as BasePlugin


class RepoPlugin(BasePlugin):
    name = "repo_plugin"


warehouse = BaseHook.get_connection("warehouse")
archive = os.getenv("AIRFLOW_CONN_ARCHIVE")
warehouse_again = os.environ["AIRFLOW_CONN_WAREHOUSE"]
