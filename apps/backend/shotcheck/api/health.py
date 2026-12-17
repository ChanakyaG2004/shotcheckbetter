from fastapi import APIRouter, Request
from pydantic import BaseModel

from shotcheck import __version__

router = APIRouter(prefix="/api", tags=["health"])


class HealthResponse(BaseModel):
    status: str = "ok"
    version: str = __version__
    model_status: str = "not_loaded"
    model_device: str | None = None
    model_error: str | None = None


@router.get("/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    model = request.app.state.embeddings
    return HealthResponse(
        model_status=getattr(model, "status", "ready"),
        model_device=getattr(model, "device", None),
        model_error=getattr(model, "error", None),
    )
