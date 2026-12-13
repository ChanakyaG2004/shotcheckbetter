from fastapi import APIRouter, Request
from pydantic import BaseModel

from shotcheck.services.model_store import ModelStore

router = APIRouter(prefix="/api/models", tags=["models"])


class ModelStatus(BaseModel):
    installed: bool
    total_bytes: int
    missing_bytes: int
    downloading: bool
    downloaded_bytes: int
    error: str


def _store(request: Request) -> ModelStore:
    return request.app.state.models


@router.get("", response_model=ModelStatus)
def status(request: Request) -> ModelStatus:
    return ModelStatus.model_validate(_store(request).status())


@router.post("/download", response_model=ModelStatus, status_code=202)
def download(request: Request) -> ModelStatus:
    """Start downloading the AI editing models (user-initiated; verified by SHA-256)."""
    store = _store(request)
    store.start()
    return ModelStatus.model_validate(store.status())


@router.post("/cancel", response_model=ModelStatus)
def cancel(request: Request) -> ModelStatus:
    store = _store(request)
    store.cancel()
    return ModelStatus.model_validate(store.status())
