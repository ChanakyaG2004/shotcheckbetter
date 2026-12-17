from fastapi import APIRouter, Request, Response
from pydantic import BaseModel

from shotcheck.core.errors import AppError
from shotcheck.schemas.edits import EditCreate, EditResponse, EditUpdate
from shotcheck.services.edit_service import EditService
from shotcheck.services.photo_service import PhotoService
from shotcheck.services.xmp import (
    from_xmp,
    is_ours,
    read_sidecar,
    sidecar_path,
    to_xmp,
    write_sidecar,
)

router = APIRouter(prefix="/api", tags=["xmp"])


class SidecarStatus(BaseModel):
    name: str
    exists: bool
    ours: bool  # written by ShotCheck (safe to overwrite)


def _original(request: Request, photo_id: str):  # type: ignore[no-untyped-def]
    return PhotoService(request.app.state.database, request.app.state.thumbnails).original_path(
        photo_id
    )


@router.get("/photos/{photo_id}/xmp", response_model=SidecarStatus)
def sidecar_status(photo_id: str, request: Request) -> SidecarStatus:
    path = sidecar_path(_original(request, photo_id))
    exists = path.is_file()
    return SidecarStatus(name=path.name, exists=exists, ours=exists and is_ours(read_sidecar(path)))


@router.get("/edits/{edit_id}/xmp")
def edit_xmp(edit_id: str, request: Request) -> Response:
    edit = EditService(request.app.state.database).get(edit_id)
    return Response(to_xmp(edit.settings), media_type="application/rdf+xml")


@router.post("/edits/{edit_id}/xmp", response_model=SidecarStatus)
def write_edit_sidecar(edit_id: str, request: Request) -> SidecarStatus:
    """Write the edit beside the original as ``<name>.xmp`` (never over another app's file)."""
    edit = EditService(request.app.state.database).get(edit_id)
    path = sidecar_path(_original(request, edit.photo_id))
    write_sidecar(path, edit.settings)
    return SidecarStatus(name=path.name, exists=True, ours=True)


@router.post("/photos/{photo_id}/xmp/import", response_model=EditResponse, status_code=201)
def import_sidecar(photo_id: str, request: Request) -> EditResponse:
    """Read ``<name>.xmp`` into a new edit version, leaving existing versions untouched."""
    path = sidecar_path(_original(request, photo_id))
    if not path.is_file():
        raise AppError("This photo has no XMP sidecar.", 404)
    settings = from_xmp(read_sidecar(path))
    service = EditService(request.app.state.database)
    created = service.create(photo_id, EditCreate(name="From XMP"))
    return service.update(
        created.id, EditUpdate(settings=settings, label=f"Imported {path.name}", base_revision=0)
    )
