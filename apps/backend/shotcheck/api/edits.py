from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field

from shotcheck.schemas.edits import (
    EditCreate,
    EditRename,
    EditResponse,
    EditUpdate,
    HistoryResponse,
)
from shotcheck.services.edit_service import EditService

router = APIRouter(prefix="/api", tags=["edits"])


def edits(request: Request) -> EditService:
    return EditService(request.app.state.database)


Service = Annotated[EditService, Depends(edits)]


@router.get("/photos/{photo_id}/edits", response_model=list[EditResponse])
def list_edits(photo_id: str, service: Service) -> list[EditResponse]:
    return service.list(photo_id)


@router.post("/photos/{photo_id}/edits", response_model=EditResponse, status_code=201)
def create_edit(photo_id: str, data: EditCreate, service: Service) -> EditResponse:
    return service.create(photo_id, data)


@router.get("/edits/{edit_id}", response_model=EditResponse)
def get_edit(edit_id: str, service: Service) -> EditResponse:
    return service.get(edit_id)


@router.put("/edits/{edit_id}", response_model=EditResponse)
def update_edit(edit_id: str, data: EditUpdate, service: Service) -> EditResponse:
    return service.update(edit_id, data)


@router.patch("/edits/{edit_id}", response_model=EditResponse)
def rename_edit(edit_id: str, data: EditRename, service: Service) -> EditResponse:
    return service.rename(edit_id, data.name)


@router.post("/edits/{edit_id}/undo", response_model=EditResponse)
def undo(edit_id: str, service: Service) -> EditResponse:
    return service.step(edit_id, -1)


@router.post("/edits/{edit_id}/redo", response_model=EditResponse)
def redo(edit_id: str, service: Service) -> EditResponse:
    return service.step(edit_id, 1)


class GoTo(BaseModel):
    revision: int = Field(ge=0)


@router.post("/edits/{edit_id}/revision", response_model=EditResponse)
def go_to(edit_id: str, data: GoTo, service: Service) -> EditResponse:
    return service.go_to(edit_id, data.revision)


@router.get("/edits/{edit_id}/history", response_model=HistoryResponse)
def history(edit_id: str, service: Service) -> HistoryResponse:
    return service.history(edit_id)


@router.delete("/edits/{edit_id}", status_code=204)
def delete_edit(edit_id: str, service: Service, request: Request) -> Response:
    service.delete(edit_id, request.app.state.renditions)
    return Response(status_code=204)
