from airflow.sdk import DAG, TaskGroup, dag, task
from vendor_airflow_ops import VendorOperator


with DAG("grouped_orders", schedule="@hourly") as dag:
    start = VendorOperator(task_id="start")
    with TaskGroup("transform") as transform:

        @task
        def first():
            return 1

        @task
        def second(value):
            return value + 1

        second(first())

    finish = VendorOperator(task_id="finish")
    start >> transform >> finish


@dag(dag_id="branching_flow", schedule=None)
def branching_flow():
    @task.branch()
    def choose():
        return "left"

    @task
    def left():
        return "left"

    chosen = choose()
    left(chosen)


with DAG("mapped_orders", schedule=None) as dag:
    @task
    def produce():
        return [1]

    mapped = VendorOperator.partial(task_id="mapped").expand_kwargs(produce())


standalone_dag = DAG("standalone_orders", schedule=None)
with standalone_dag:
    only = VendorOperator(task_id="only")
