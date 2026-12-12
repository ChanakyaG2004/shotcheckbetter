from datetime import UTC, datetime
from enum import StrEnum
from uuid import uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from shotcheck.db.database import Base


def utcnow() -> datetime:
    return datetime.now(UTC)


def new_id() -> str:
    return str(uuid4())


class Library(Base):
    __tablename__ = "libraries"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    folder_path: Mapped[str] = mapped_column(String, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
    last_indexed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Photo(Base):
    __tablename__ = "photos"
    __table_args__ = (
        UniqueConstraint("library_id", "path"),
        CheckConstraint("rating >= 0 AND rating <= 5", name="photo_rating_range"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    library_id: Mapped[str] = mapped_column(
        ForeignKey("libraries.id", ondelete="CASCADE"), index=True
    )
    path: Mapped[str] = mapped_column(String)
    filename: Mapped[str] = mapped_column(String)
    extension: Mapped[str] = mapped_column(String(10))
    file_size: Mapped[int]
    modified_at: Mapped[int]  # nanoseconds from stat, not rounded datetime seconds
    file_hash: Mapped[str | None]
    width: Mapped[int]
    height: Mapped[int]
    thumbnail_path: Mapped[str | None]
    indexed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    # Culling metadata (schema v2).
    rating: Mapped[int] = mapped_column(default=0, server_default="0")
    flag: Mapped[str | None] = mapped_column(String(10))  # "pick" | "reject" | None
    color_label: Mapped[str | None] = mapped_column(String(10))  # red/yellow/green/blue/purple


# Keyset pagination of the gallery orders by (filename, id) within a library.
photo_gallery_order = Index(
    "photos_library_filename_id", Photo.library_id, Photo.filename, Photo.id
)


class JobStatus(StrEnum):
    QUEUED = "queued"
    SCANNING = "scanning"
    INDEXING = "indexing"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


ACTIVE_STATUSES = (JobStatus.QUEUED, JobStatus.SCANNING, JobStatus.INDEXING)


class IndexingJob(Base):
    __tablename__ = "indexing_jobs"
    __table_args__ = (
        CheckConstraint("processed_files >= 0 AND processed_files <= total_files"),
        CheckConstraint("indexed_files >= 0 AND skipped_files >= 0 AND failed_files >= 0"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    library_id: Mapped[str] = mapped_column(
        ForeignKey("libraries.id", ondelete="CASCADE"), index=True
    )
    status: Mapped[JobStatus] = mapped_column(
        Enum(
            JobStatus,
            values_callable=lambda cls: [value.value for value in cls],
            native_enum=False,
            create_constraint=True,
        ),
        default=JobStatus.QUEUED,
    )
    total_files: Mapped[int] = mapped_column(default=0)
    processed_files: Mapped[int] = mapped_column(default=0)
    indexed_files: Mapped[int] = mapped_column(default=0)
    skipped_files: Mapped[int] = mapped_column(default=0)
    failed_files: Mapped[int] = mapped_column(default=0)
    new_files: Mapped[int] = mapped_column(default=0)
    updated_files: Mapped[int] = mapped_column(default=0)
    deleted_files: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_message: Mapped[str | None]
    duration_seconds: Mapped[float | None]


Index(
    "one_active_job_per_library",
    IndexingJob.library_id,
    unique=True,
    sqlite_where=IndexingJob.status.in_(ACTIVE_STATUSES),
)


class IndexingFailure(Base):
    """A file a job could not index, with a short user-facing reason."""

    __tablename__ = "indexing_failures"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    job_id: Mapped[str] = mapped_column(
        ForeignKey("indexing_jobs.id", ondelete="CASCADE"), index=True
    )
    path: Mapped[str] = mapped_column(String)
    filename: Mapped[str] = mapped_column(String)
    reason: Mapped[str] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Embedding(Base):
    __tablename__ = "embeddings"
    __table_args__ = (UniqueConstraint("photo_id", "model_name", "model_version"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    photo_id: Mapped[str] = mapped_column(ForeignKey("photos.id", ondelete="CASCADE"), index=True)
    model_name: Mapped[str] = mapped_column(String(100))
    model_version: Mapped[str] = mapped_column(String(100))
    dimensions: Mapped[int]
    embedding: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Edit(Base):
    """A non-destructive edit of a photo. Several edits of one photo are virtual copies."""

    __tablename__ = "edits"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    photo_id: Mapped[str] = mapped_column(ForeignKey("photos.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    revision: Mapped[int] = mapped_column(default=0)  # current position in the history
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class EditRevision(Base):
    """A full snapshot of an edit's settings; the ordered revisions are its history."""

    __tablename__ = "edit_revisions"
    __table_args__ = (
        UniqueConstraint("edit_id", "revision"),
        CheckConstraint("revision >= 0"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    edit_id: Mapped[str] = mapped_column(ForeignKey("edits.id", ondelete="CASCADE"), index=True)
    revision: Mapped[int]
    label: Mapped[str] = mapped_column(String(200))
    settings: Mapped[str] = mapped_column(Text)  # EditSettings JSON
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Preset(Base):
    """User-saved develop settings for selected groups (e.g. tone + colour, not crop)."""

    __tablename__ = "presets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    groups: Mapped[str] = mapped_column(Text)  # JSON list of setting group names
    settings: Mapped[str] = mapped_column(Text)  # EditSettings JSON
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Collection(Base):
    """A named set of photos that can span libraries."""

    __tablename__ = "collections"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class CollectionPhoto(Base):
    __tablename__ = "collection_photos"

    collection_id: Mapped[str] = mapped_column(
        ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True
    )
    photo_id: Mapped[str] = mapped_column(
        ForeignKey("photos.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Rendition(Base):
    """GPU-rendered thumbnail of an edit, uploaded by the app; stale when revision differs."""

    __tablename__ = "renditions"

    edit_id: Mapped[str] = mapped_column(
        ForeignKey("edits.id", ondelete="CASCADE"), primary_key=True
    )
    revision: Mapped[int]
    path: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
