import logging
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select

from shotcheck.db.database import Database
from shotcheck.db.models import Embedding, Photo
from shotcheck.services.embedding_codec import deserialize
from shotcheck.services.embedding_service import EmbeddingService
from shotcheck.services.scanner import PhotoMetadata


@dataclass(frozen=True)
class Rename:
    photo_id: str
    previous: PhotoMetadata
    current: PhotoMetadata


@dataclass
class IndexingPlan:
    pending: list[PhotoMetadata]
    unchanged: list[PhotoMetadata]
    deleted_ids: list[str]
    renamed: list[Rename] = field(default_factory=list)


def _metadata(photo: Photo) -> PhotoMetadata:
    return PhotoMetadata(
        Path(photo.path), photo.filename, photo.extension, photo.file_size, photo.modified_at
    )


def plan_indexing(
    database: Database, library_id: str, files: list[PhotoMetadata], embeddings: EmbeddingService
) -> IndexingPlan:
    with database.session() as session:
        photos = {
            photo.path: photo
            for photo in session.scalars(select(Photo).where(Photo.library_id == library_id))
        }
        valid_embeddings: set[str] = set()
        for embedding in session.scalars(
            select(Embedding)
            .join(Photo)
            .where(
                Photo.library_id == library_id,
                Embedding.model_name == embeddings.model_name,
                Embedding.model_version == embeddings.model_version,
            )
        ):
            try:
                deserialize(embedding.embedding, embedding.dimensions)
                valid_embeddings.add(embedding.photo_id)
            except ValueError:
                logging.getLogger(__name__).warning(
                    "Scheduling damaged embedding for repair: %s", embedding.photo_id
                )
    pending, unchanged = [], []
    seen = set()
    for source in files:
        path = str(source.path)
        seen.add(path)
        photo = photos.get(path)
        if (
            photo
            and photo.file_size == source.file_size
            and photo.modified_at == source.modified_at
            and photo.id in valid_embeddings
        ):
            unchanged.append(source)
        else:
            pending.append(source)
    # A file recreated during this scan is left for the next scan rather than removed.
    deleted = [
        photo for path, photo in photos.items() if path not in seen and not Path(path).exists()
    ]
    renamed = _match_renames(
        [source for source in pending if str(source.path) not in photos],
        [photo for photo in deleted if photo.id in valid_embeddings],
    )
    moved_ids = {rename.photo_id for rename in renamed}
    moved_paths = {rename.current.path for rename in renamed}
    return IndexingPlan(
        [source for source in pending if source.path not in moved_paths],
        unchanged,
        [photo.id for photo in deleted if photo.id not in moved_ids],
        renamed,
    )


def _match_renames(new_files: list[PhotoMetadata], gone: list[Photo]) -> list[Rename]:
    """Pair a vanished record with a new path when size, nanosecond mtime, and extension
    match exactly one candidate on each side. A move/rename preserves mtime, so the
    existing embedding and thumbnails are reused instead of running inference again."""

    def key(size: int, mtime: int, extension: str) -> tuple[int, int, str]:
        return size, mtime, extension

    added: dict[tuple[int, int, str], list[PhotoMetadata]] = defaultdict(list)
    for source in new_files:
        added[key(source.file_size, source.modified_at, source.extension)].append(source)
    removed: dict[tuple[int, int, str], list[Photo]] = defaultdict(list)
    for photo in gone:
        removed[key(photo.file_size, photo.modified_at, photo.extension)].append(photo)
    return [
        Rename(photos[0].id, _metadata(photos[0]), added[match][0])
        for match, photos in removed.items()
        if len(photos) == 1 and len(added.get(match, ())) == 1
    ]
