from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from shotcheck.core.errors import AppError
from shotcheck.db.models import Edit, EditRevision, Photo
from shotcheck.schemas.edits import EditSettings, raw_defaults
from shotcheck.services.catalog import edit_info
from shotcheck.services.export_sessions import EXTENSIONS, ExportSessions
from shotcheck.services.photo_service import PhotoService
from shotcheck.services.scanner import RAW_EXTENSIONS

router = APIRouter(prefix="/api", tags=["export"])
MEDIA = {"jpeg": "image/jpeg", "png": "image/png", "tiff16": "image/tiff"}
MAX_BAND_BYTES = 400_000_000


class ExportStart(BaseModel):
    width: int = Field(ge=1, le=65535)
    height: int = Field(ge=1, le=65535)
    format: Literal["jpeg", "png", "tiff16"] = "jpeg"
    quality: int = Field(default=92, ge=1, le=100)
    out_width: int | None = Field(default=None, ge=1, le=65535)
    out_height: int | None = Field(default=None, ge=1, le=65535)
    photo_id: str | None = None
    keep_location: bool = False


def sessions(request: Request) -> ExportSessions:
    return request.app.state.exports


@router.post("/export/sessions", status_code=201)
def start_export(data: ExportStart, request: Request) -> dict[str, str]:
    original = None
    if data.photo_id:
        photos = PhotoService(request.app.state.database, request.app.state.thumbnails)
        try:
            original = photos.original_path(data.photo_id)  # for camera metadata only
        except AppError:
            original = None
    session = sessions(request).create(
        data.width, data.height, data.format, data.quality,
        data.out_width or data.width, data.out_height or data.height, original,
        data.keep_location)
    return {"id": session.id, "extension": EXTENSIONS[data.format]}


@router.put("/export/sessions/{session_id}/rows", status_code=204)
async def upload_rows(session_id: str, request: Request, y: int = Query(ge=0),
                      rows: int = Query(ge=1, le=65535)) -> Response:
    if int(request.headers.get("content-length") or 0) > MAX_BAND_BYTES:
        raise AppError("That band is too large.", 413)
    data = await request.body()
    sessions(request).write_rows(session_id, y, rows, data)
    return Response(status_code=204)


@router.post("/export/sessions/{session_id}/finish")
def finish_export(session_id: str, request: Request) -> dict[str, int | str]:
    result = sessions(request).finish(session_id)
    return {"bytes": result.stat().st_size, "extension": result.suffix[1:]}


@router.get("/export/sessions/{session_id}/file")
def export_file(session_id: str, request: Request, background: BackgroundTasks) -> FileResponse:
    store = sessions(request)
    session = store.get(session_id)
    if not session.result.is_file():
        raise AppError("Finish the export first.", 409)
    background.add_task(store.discard, session_id)  # one download, then the files are gone
    return FileResponse(session.result, media_type=MEDIA[session.format])


@router.delete("/export/sessions/{session_id}", status_code=204)
def cancel_export(session_id: str, request: Request) -> Response:
    sessions(request).discard(session_id)
    return Response(status_code=204)


class PrimaryEdit(BaseModel):
    edit_id: str | None
    revision: int
    settings: dict


@router.get("/photos/{photo_id}/primary-edit", response_model=PrimaryEdit)
def primary_edit(photo_id: str, request: Request) -> PrimaryEdit:
    """Settings to export for a photo: its most recently changed edit, or the defaults."""
    with request.app.state.database.session() as session:
        photo = session.get(Photo, photo_id)
        if photo is None:
            raise AppError("Photo not found.", 404)
        info = edit_info(session, [photo_id]).get(photo_id)
        if info is None:
            raw = photo.extension.lower() in RAW_EXTENSIONS
            defaults = raw_defaults() if raw else EditSettings()
            return PrimaryEdit(
                edit_id=None, revision=0, settings=defaults.model_dump(by_alias=True)
            )
        edit = session.get(Edit, info.edit_id)
        assert edit is not None
        stored = session.scalar(select(EditRevision.settings).where(
            EditRevision.edit_id == edit.id, EditRevision.revision == edit.revision))
        settings = EditSettings.model_validate_json(stored or "{}")
        return PrimaryEdit(edit_id=edit.id, revision=edit.revision,
                           settings=settings.model_dump(by_alias=True))
