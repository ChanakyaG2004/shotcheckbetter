"""Catalogue information shared by every photo listing: culling metadata, whether a photo
has been edited, and which rendition (GPU-rendered edit thumbnail) to show."""

from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from shotcheck.db.models import Edit, Photo, Rendition


@dataclass(frozen=True)
class EditInfo:
    edit_id: str
    revision: int
    edited: bool
    rendition_revision: int | None


def edit_info(session: Session, photo_ids: list[str]) -> dict[str, EditInfo]:
    """The primary (most recently changed) edit per photo, with its rendition if any."""
    if not photo_ids:
        return {}
    info: dict[str, EditInfo] = {}
    edited = set(session.scalars(
        select(Edit.photo_id).where(Edit.photo_id.in_(photo_ids), Edit.revision > 0)
    ))
    rows = session.execute(
        select(Edit.id, Edit.photo_id, Edit.revision, Rendition.revision)
        .outerjoin(Rendition, Rendition.edit_id == Edit.id)
        .where(Edit.photo_id.in_(photo_ids))
        .order_by(Edit.updated_at.desc(), Edit.id)
    )
    for edit_id, photo_id, revision, rendition in rows:
        if photo_id not in info:
            info[photo_id] = EditInfo(edit_id, revision, photo_id in edited, rendition)
    return info


def is_edited():  # type: ignore[no-untyped-def]
    """SQL condition: the photo has at least one edit with changes."""
    return exists().where(Edit.photo_id == Photo.id, Edit.revision > 0)


def rendition_file(directory: Path, edit_id: str, size: str) -> Path:
    return directory / f"{edit_id}-{size}.jpg"
