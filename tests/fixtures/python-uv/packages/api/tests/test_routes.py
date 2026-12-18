import os

from fastapi import FastAPI

app = FastAPI()


@app.get("/test-only")
def test_only():
    return {}


def test_secret_lookup():
    assert os.getenv("TEST_ONLY_PY_SECRET") is None
