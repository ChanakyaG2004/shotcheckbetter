from typing import Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel

from shotcheck.core.errors import AppError
from shotcheck.db.models import Edit, EditRevision, Photo
from shotcheck.schemas.edits import EditSettings, raw_defaults
from shotcheck.services.catalog import edit_info
from shotcheck.services.export_encoder import encode
from shotcheck.services.photo_service import PhotoService
from shotcheck.services.scanner import RAW_EXTENSIONS

router = APIRouter(prefix="/api", tags=["export"])
MAX_PIXELS = 160_000_000
MEDIA = {"jpeg": "image/jpeg", "png": "image/png", "tiff16": "image/tiff"}


@router.post("/export/encode")
async def encode_export(
    request: Request,
    width: int = Query(ge=1, le=65535),
    height: int = Query(ge=1, le=65535),
    format: Literal["jpeg", "png", "tiff16"] = Query("jpeg"),  # noqa: A002
    quality: int = Query(92, ge=1, le=100),
    photo_id: str | None = None,
    keep_location: bool = False,
) -> Response:
    """Encode renderer pixels with an sRGB profile and the original's camera metadata."""
    if width * height > MAX_PIXELS:
        raise AppError("That export is larger than ShotCheck supports.", 413)
    original = None
    if photo_id:
        photos = PhotoService(request.app.state.database, request.app.state.thumbnails)
        try:
            original = photos.original_path(photo_id)
        except AppError:
            original = None  # metadata is optional; the pixels are what matter
    payload = await request.body()
    try:
        data = encode(payload, width, height, format, quality, original, keep_location)
    except ValueError as exc:
        raise AppError(str(exc), 400) from exc
    return Response(data, media_type=MEDIA[format], headers={"Cache-Control": "no-store"})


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
        stored = session.query(EditRevision.settings).filter(
            EditRevision.edit_id == edit.id, EditRevision.revision == edit.revision).scalar()
        settings = EditSettings.model_validate_json(stored or "{}")
        return PrimaryEdit(edit_id=edit.id, revision=edit.revision,
                           settings=settings.model_dump(by_alias=True))
