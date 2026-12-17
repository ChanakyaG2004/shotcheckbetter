from datetime import UTC, datetime

from pydantic import BaseModel, ConfigDict, field_serializer

from shotcheck.db.models import JobStatus


class JobResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    library_id: str
    status: JobStatus
    total_files: int
    processed_files: int
    indexed_files: int
    skipped_files: int
    failed_files: int
    new_files: int
    updated_files: int
    deleted_files: int
    started_at: datetime | None
    completed_at: datetime | None
    error_message: str | None
    duration_seconds: float | None

    @field_serializer("started_at", "completed_at")
    def serialize_date(self, value: datetime | None) -> str | None:
        return value.replace(tzinfo=UTC).isoformat() if value else None


class FailureResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    filename: str
    path: str
    reason: str


class JobStarted(BaseModel):
    job_id: str
    status: JobStatus = JobStatus.QUEUED
