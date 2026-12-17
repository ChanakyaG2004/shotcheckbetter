import base64
import binascii
import json
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from shotcheck.core.errors import AppError
from shotcheck.db.database import Database
from shotcheck.db.models import CollectionPhoto, Library, Photo
from shotcheck.schemas.photo import PhotoPage, PhotoResponse
from shotcheck.services.catalog import EditInfo, edit_info, is_edited, rendition_file
from shotcheck.services.image_loader import open_photo
from shotcheck.services.scanner import PhotoMetadata
from shotcheck.services.thumbnail_service import ThumbnailService


def photo_response(photo: Photo, info: EditInfo | None = None) -> PhotoResponse:
    version = f"{photo.modified_at}-{photo.file_size}"
    if info and info.edited and info.rendition_revision is not None:
        version += f"-{info.edit_id[:8]}r{info.rendition_revision}"  # refresh when re-rendered
    return PhotoResponse(
        id=photo.id,
        filename=photo.filename,
        original_path=photo.path,
        width=photo.width,
        height=photo.height,
        thumbnail_url=f"/api/photos/{photo.id}/thumbnail?v={version}",
        preview_url=f"/api/photos/{photo.id}/preview?v={version}",
        rating=photo.rating or 0,
        flag=photo.flag,  # type: ignore[arg-type]
        color_label=photo.color_label,  # type: ignore[arg-type]
        edited=bool(info and info.edited),
    )


def photo_responses(session: Session, photos: Sequence[Photo]) -> list[PhotoResponse]:
    info = edit_info(session, [photo.id for photo in photos])
    return [photo_response(photo, info.get(photo.id)) for photo in photos]


@dataclass(frozen=True)
class PhotoFilter:
    min_rating: int = 0
    flag: str | None = None  # "pick" | "reject" | "unflagged"
    color_label: str | None = None  # a colour, or "none"
    edited: bool | None = None

    def conditions(self) -> list[Any]:
        conditions: list[Any] = []
        if self.min_rating:
            conditions.append(Photo.rating >= self.min_rating)
        if self.flag == "unflagged":
            conditions.append(Photo.flag.is_(None))
        elif self.flag:
            conditions.append(Photo.flag == self.flag)
        if self.color_label == "none":
            conditions.append(Photo.color_label.is_(None))
        elif self.color_label:
            conditions.append(Photo.color_label == self.color_label)
        if self.edited is not None:
            conditions.append(is_edited() if self.edited else ~is_edited())
        return conditions


def encode_cursor(photo: Photo) -> str:
    raw = json.dumps([photo.filename, photo.id], ensure_ascii=False).encode()
    return base64.urlsafe_b64encode(raw).decode()


def decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        value = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        if (
            isinstance(value, list)
            and len(value) == 2
            and all(isinstance(part, str) for part in value)
        ):
            return value[0], value[1]
    except (binascii.Error, UnicodeDecodeError, ValueError):
        pass
    raise AppError("Invalid page cursor. Reload the library.", 400)


class PhotoService:
    def __init__(
        self, database: Database, thumbnails: ThumbnailService, renditions: Path | None = None
    ):
        self.database, self.thumbnails, self.renditions = database, thumbnails, renditions

    def list(
        self,
        library_id: str | None,
        offset: int,
        limit: int,
        cursor: str | None = None,
        filters: PhotoFilter | None = None,
        collection_id: str | None = None,
    ) -> PhotoPage:
        """Photos of a library or a collection, filtered, ordered by (filename, id). A cursor
        (keyset) takes precedence over offset and stays efficient for large catalogues."""
        conditions = (filters or PhotoFilter()).conditions()
        with self.database.session() as session:
            if collection_id is not None:
                scope: Any = Photo.id.in_(
                    select(CollectionPhoto.photo_id).where(
                        CollectionPhoto.collection_id == collection_id
                    )
                )
            else:
                if session.get(Library, library_id) is None:
                    raise AppError("Library not found.", 404)
                scope = Photo.library_id == library_id
            total = session.scalar(select(func.count(Photo.id)).where(scope, *conditions)) or 0
            statement = select(Photo).where(scope, *conditions)
            if cursor:
                after_name, after_id = decode_cursor(cursor)
                statement = statement.where(
                    or_(
                        Photo.filename > after_name,
                        and_(Photo.filename == after_name, Photo.id > after_id),
                    )
                )
            else:
                statement = statement.offset(offset)
            photos = list(
                session.scalars(statement.order_by(Photo.filename, Photo.id).limit(limit + 1))
            )
            has_more = len(photos) > limit
            photos = photos[:limit]
            return PhotoPage(
                items=photo_responses(session, photos),
                total=total,
                offset=offset,
                limit=limit,
                next_cursor=encode_cursor(photos[-1]) if has_more else None,
            )

    def get(self, photo_id: str) -> PhotoResponse:
        with self.database.session() as session:
            photo = session.get(Photo, photo_id)
            if photo is None:
                raise AppError("Photo not found.", 404)
            return photo_responses(session, [photo])[0]

    def rendition(self, photo_id: str, preview: bool) -> Path | None:
        """The primary edit's GPU rendition, when the app has uploaded one."""
        if self.renditions is None:
            return None
        with self.database.session() as session:
            info = edit_info(session, [photo_id]).get(photo_id)
        if info is None or not info.edited or info.rendition_revision is None:
            return None
        path = rendition_file(self.renditions, info.edit_id, "preview" if preview else "thumb")
        return path if path.is_file() else None

    def _photo(self, photo_id: str) -> Photo:
        with self.database.session() as session:
            photo = session.get(Photo, photo_id)
            if photo is None:
                raise AppError("Photo not found.", 404)
            return photo

    def image_path(self, photo_id: str, preview: bool = False) -> Path:
        rendered = self.rendition(photo_id, preview)
        if rendered is not None:
            return rendered
        photo = self._photo(photo_id)
        metadata = PhotoMetadata(
            Path(photo.path), photo.filename, photo.extension, photo.file_size, photo.modified_at
        )
        destination = self.thumbnails.cache_path(
            photo.library_id, metadata, 1600 if preview else 512
        )
        if destination.is_file():
            return destination
        try:
            source = self.original_path(photo_id)
            if PhotoMetadata.from_path(source) != metadata:
                raise AppError("This photo changed. Reindex the library to update it.", 409)
            # open_photo renders RAW files; Pillow alone cannot read CR3/NEF/ARW/etc.
            with open_photo(source) as image:
                return self.thumbnails.ensure(
                    photo.library_id, metadata, image, 1600 if preview else 512
                )
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            raise AppError(
                "Cannot read this photo. Reindex or check folder permissions.", 404
            ) from exc

    def original_path(self, photo_id: str) -> Path:
        photo = self._photo(photo_id)
        with self.database.session() as session:
            library = session.get(Library, photo.library_id)
            assert library is not None
            root = Path(library.folder_path).resolve()
        try:
            path = Path(photo.path).resolve(strict=True)
            if not path.is_relative_to(root) or not path.is_file():
                raise AppError("Original photo is no longer inside this library.", 403)
            return path
        except OSError as exc:
            raise AppError("The original photo is unavailable. Check its folder.", 404) from exc
