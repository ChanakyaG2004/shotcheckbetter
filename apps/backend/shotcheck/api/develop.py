from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from shotcheck.core.errors import AppError
from shotcheck.db.models import Photo
from shotcheck.services.develop_source import DevelopSourceService
from shotcheck.services.photo_service import PhotoService
from shotcheck.services.scanner import PhotoMetadata

router = APIRouter(prefix="/api", tags=["develop"])


@router.get("/photos/{photo_id}/develop-source")
def develop_source(
    photo_id: str, request: Request, size: Literal["proxy", "full"] = Query("proxy")
) -> Response:
    photos = PhotoService(request.app.state.database, request.app.state.thumbnails)
    photo = photos.get(photo_id)
    path = photos.original_path(photo_id)  # must still be a file inside its library
    with request.app.state.database.session() as session:
        record = session.get(Photo, photo_id)
        assert record is not None
        library_id = record.library_id
        stored = PhotoMetadata(path, photo.filename, record.extension, record.file_size,
                               record.modified_at)
    if PhotoMetadata.from_path(path) != stored:
        raise AppError("This photo changed. Reindex the library to edit it.", 409)
    service: DevelopSourceService = request.app.state.develop
    try:
        payload = service.payload(library_id, stored, size)
    except (OSError, ValueError) as exc:  # includes ImageDecodeError
        raise AppError("Cannot read this photo for editing.", 422) from exc
    return Response(payload, media_type="application/octet-stream",
                    headers={"Cache-Control": "no-store"})


class PathCheck(BaseModel):
    path: str = Field(min_length=1, max_length=4096)


class PathCheckResult(BaseModel):
    is_original: bool


@router.post("/originals/check", response_model=PathCheckResult)
def is_original(data: PathCheck, request: Request) -> PathCheckResult:
    """Used before writing an export: originals must never be overwritten (PLAN.md I2).

    Compares by identity (``samefile``) as well as by path, so symlinks, hard links,
    and case-insensitive file systems cannot be used to bypass the check.
    """
    target = Path(data.path).expanduser()
    with request.app.state.database.session() as session:
        if session.scalar(select(Photo.id).where(Photo.path == str(target)).limit(1)):
            return PathCheckResult(is_original=True)
        if not target.exists():
            return PathCheckResult(is_original=False)
        size = target.stat().st_size
        # Same name (case variants, symlinks) or same size (hard links under another name).
        candidates = session.scalars(select(Photo.path).where(
            or_(func.lower(Photo.filename) == target.name.lower(), Photo.file_size == size)
        ))
        for candidate in candidates:
            try:
                if target.samefile(candidate):
                    return PathCheckResult(is_original=True)
            except OSError:
                continue
    return PathCheckResult(is_original=False)
