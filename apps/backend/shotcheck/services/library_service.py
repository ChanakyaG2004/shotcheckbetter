import logging
import os
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from shotcheck.core.errors import AppError
from shotcheck.db.database import Database
from shotcheck.db.models import ACTIVE_STATUSES, Edit, IndexingJob, Library, Photo
from shotcheck.schemas.library import LibraryCreate, LibraryResponse, LibraryUpdate
from shotcheck.services.catalog import rendition_file

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from shotcheck.services.develop_source import DevelopSourceService
    from shotcheck.services.thumbnail_service import ThumbnailService


def validate_folder(raw: str) -> Path:
    try:
        path = Path(raw).expanduser().resolve(strict=True)
        if not path.is_dir():
            raise AppError("Choose a folder, not a file.")
        if not os.access(path, os.R_OK | os.X_OK):
            raise AppError("ShotCheck cannot read this folder. Check its permissions.", 403)
        with os.scandir(path):
            pass
        return path
    except FileNotFoundError as exc:
        raise AppError("This folder no longer exists.", 404) from exc
    except (OSError, RuntimeError, ValueError) as exc:
        raise AppError("Cannot open this folder. Check its path and permissions.", 403) from exc


class LibraryService:
    def __init__(
        self,
        database: Database,
        thumbnails: "ThumbnailService",
        develop: "DevelopSourceService | None" = None,
        renditions: Path | None = None,
    ):
        self.database = database
        self.thumbnails = thumbnails
        self.develop = develop
        self.renditions = renditions

    def create(self, data: LibraryCreate) -> LibraryResponse:
        path = validate_folder(data.folder_path)
        name = data.name.strip() if data.name else path.name or str(path)
        if not name:
            raise AppError("Library name must not be blank.")
        try:
            with self.database.session() as session:
                for existing in session.scalars(select(Library)):
                    try:
                        duplicate = Path(existing.folder_path).samefile(path)
                    except OSError:
                        duplicate = existing.folder_path == str(path)
                    if duplicate:
                        raise AppError("This folder is already in your library.", 409)
                library = Library(name=name, folder_path=str(path))
                session.add(library)
                session.flush()
                result = LibraryResponse.model_validate(library)
            logger.info("Library created: %s (%s)", result.id, path)
            return result
        except IntegrityError as exc:
            raise AppError("This folder is already in your library.", 409) from exc

    def list(self) -> list[LibraryResponse]:
        with self.database.session() as session:
            return [
                self._response(session, row)
                for row in session.scalars(select(Library).order_by(Library.created_at.desc()))
            ]

    def get(self, library_id: str) -> LibraryResponse:
        with self.database.session() as session:
            library = session.get(Library, library_id)
            if library is None:
                raise AppError("Library not found.", 404)
            return self._response(session, library)

    def rename(self, library_id: str, data: LibraryUpdate) -> LibraryResponse:
        with self.database.session() as session:
            library = session.get(Library, library_id)
            if library is None:
                raise AppError("Library not found.", 404)
            library.name = data.name
            session.flush()
            logger.info("Library renamed: %s", library_id)
            return self._response(session, library)

    def delete(self, library_id: str) -> None:
        with self.database.session() as session:
            library = session.get(Library, library_id)
            if library is None:
                raise AppError("Library not found.", 404)
            if session.scalar(
                select(IndexingJob.id).where(
                    IndexingJob.library_id == library_id, IndexingJob.status.in_(ACTIVE_STATUSES)
                )
            ):
                raise AppError("Cancel indexing before removing this library.", 409)
            edit_ids = list(session.scalars(
                select(Edit.id).join(Photo, Edit.photo_id == Photo.id)
                .where(Photo.library_id == library_id)))
            session.delete(library)
        logger.info("Library removed: %s", library_id)
        if self.renditions is not None:
            for edit_id in edit_ids:
                for size in ("thumb", "preview"):
                    rendition_file(self.renditions, edit_id, size).unlink(missing_ok=True)
        self.thumbnails.cleanup(self.database, library_id)
        if self.develop is not None:
            self.develop.cleanup(self.database, library_id)

    @staticmethod
    def _response(session: Session, library: Library) -> LibraryResponse:
        result = LibraryResponse.model_validate(library)
        result.photo_count = (
            session.scalar(select(func.count(Photo.id)).where(Photo.library_id == library.id)) or 0
        )
        latest = session.scalar(
            select(IndexingJob)
            .where(IndexingJob.library_id == library.id)
            .order_by(IndexingJob.created_at.desc())
            .limit(1)
        )
        if latest:
            result.latest_job_id = latest.id
            result.index_status = latest.status
            result.active_job_id = latest.id if latest.status in ACTIVE_STATUSES else None
        return result
