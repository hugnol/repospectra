import os

from fastapi import FastAPI

app = FastAPI()


@app.get("/venv-only")
def venv_only():
    return os.getenv("VENV_ONLY_SECRET")
