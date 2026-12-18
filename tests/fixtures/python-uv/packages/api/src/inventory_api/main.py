import os

from fastapi import APIRouter, FastAPI

app = FastAPI()
router = APIRouter(prefix="/api")
app.include_router(router)

ITEMS_PATH = "/dynamic"


@app.get("/health")
async def health():
    return {"ok": True}


@router.get("/items")
async def list_items():
    return []


@router.post("/items")
async def create_item():
    return {"id": 1}


@router.get("/items/{item_id}")
async def get_item(item_id: int):
    return {"id": item_id}


@router.get(ITEMS_PATH)
async def dynamic_route():
    return {}


# @router.get("/commented-out")
# async def commented_out():
#     return {}


def settings():
    port = os.getenv("PORT")
    database_url = os.environ.get("DATABASE_URL")
    api_token = os.environ["API_TOKEN"]
    app_mode = os.getenv("APP_MODE")
    return port, database_url, api_token, app_mode
