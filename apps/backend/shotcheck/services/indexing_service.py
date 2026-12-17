import logging
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from time import perf_counter
from typing import TYPE_CHECKING

from PIL import Image
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from shotcheck.core.errors import AppError
from shotcheck.db.database import Database
from shotcheck.db.models import (
    ACTIVE_STATUSES,
    IndexingFailure,
    IndexingJob,
    JobStatus,
    Library,
    Photo,
    utcnow,
)
from shotcheck.schemas.indexing import FailureResponse, JobResponse, JobStarted
from shotcheck.services.embedding_service import EmbeddingService
from shotcheck.services.image_loader import open_photo
from shotcheck.services.indexing_pipeline import IndexingPipeline
from shotcheck.services.indexing_plan import IndexingPlan, plan_indexing
from shotcheck.services.library_service import validate_folder
from shotcheck.services.scanner import PhotoMetadata, ScanCancelled, scan_photos
from shotcheck.services.thumbnail_service import ThumbnailService

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from shotcheck.services.develop_source import DevelopSourceService


class IndexingService:
    """One local worker. Durable job records, short transactions, cooperative cancellation."""

    def __init__(
        self,
        database: Database,
        thumbnails: ThumbnailService,
        embeddings: EmbeddingService,
        batch_size: int,
        develop: "DevelopSourceService | None" = None,
    ):
        self.database = database
        self.develop = develop
        self.pipeline = IndexingPipeline(database, thumbnails, embeddings)
        self.batch_size = batch_size
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="shotcheck-index")
        self.lock = threading.Lock()
        self.cancel_events: dict[str, threading.Event] = {}
        self.closed = False
        with database.session() as session:
            for job in session.scalars(
                select(IndexingJob).where(IndexingJob.status.in_(ACTIVE_STATUSES))
            ):
                job.status = JobStatus.FAILED
                job.completed_at = utcnow()
                job.error_message = (
                    "Indexing was interrupted when ShotCheck stopped. Reindex to resume."
                )

    def start(self, library_id: str) -> JobStarted:
        with self.lock:
            if self.closed:
                raise AppError("ShotCheck is shutting down.", 503)
            try:
                with self.database.session() as session:
                    if session.get(Library, library_id) is None:
                        raise AppError("Library not found.", 404)
                    if session.scalar(
                        select(IndexingJob.id).where(
                            IndexingJob.library_id == library_id,
                            IndexingJob.status.in_(ACTIVE_STATUSES),
                        )
                    ):
                        raise AppError("This library is already being indexed.", 409)
                    job = IndexingJob(library_id=library_id)
                    session.add(job)
                    session.flush()
                    job_id = job.id
            except IntegrityError as exc:
                raise AppError("This library is already being indexed.", 409) from exc
            cancel = threading.Event()
            self.cancel_events[job_id] = cancel
            self.executor.submit(self._run, job_id, cancel).add_done_callback(self._worker_done)
            return JobStarted(job_id=job_id)

    @staticmethod
    def _worker_done(future: Future[None]) -> None:
        try:
            future.result()
        except Exception:
            logger.exception("Indexing worker could not persist its terminal state")

    def get(self, job_id: str) -> JobResponse:
        with self.database.session() as session:
            job = session.get(IndexingJob, job_id)
            if job is None:
                raise AppError("Indexing job not found.", 404)
            return JobResponse.model_validate(job)

    def failures(self, job_id: str, limit: int = 500) -> list[FailureResponse]:
        with self.database.session() as session:
            if session.get(IndexingJob, job_id) is None:
                raise AppError("Indexing job not found.", 404)
            return [
                FailureResponse.model_validate(failure)
                for failure in session.scalars(
                    select(IndexingFailure)
                    .where(IndexingFailure.job_id == job_id)
                    .order_by(IndexingFailure.path)
                    .limit(limit)
                )
            ]

    def cancel(self, job_id: str) -> JobResponse:
        job = self.get(job_id)
        with self.lock:
            event = self.cancel_events.get(job_id)
            if event:
                event.set()
        return job

    def close(self) -> None:
        with self.lock:
            self.closed = True
            for event in self.cancel_events.values():
                event.set()
        self.executor.shutdown(wait=True, cancel_futures=False)

    def _run(self, job_id: str, cancel: threading.Event) -> None:
        started = perf_counter()
        try:
            with self.database.session() as session:
                job = session.get(IndexingJob, job_id)
                assert job is not None
                library = session.get(Library, job.library_id)
                assert library is not None
                library_id, folder = library.id, library.folder_path
                job.status, job.started_at = JobStatus.SCANNING, utcnow()
            files = scan_photos(folder, cancel.is_set)
            plan = plan_indexing(self.database, library_id, files, self.pipeline.embeddings)
            with self.database.session() as session:
                job = session.get(IndexingJob, job_id)
                assert job is not None
                job.total_files, job.status = len(files), JobStatus.INDEXING
            self._apply_renames(library_id, plan)
            for source in plan.unchanged:
                if cancel.is_set():
                    raise ScanCancelled()
                # Cache repair does not require new embeddings.
                cache = self.pipeline.thumbnails.cache_path(library_id, source)
                if not cache.is_file():
                    try:
                        with open_photo(source.path) as image:
                            self.pipeline.thumbnails.ensure(library_id, source, image)
                    except (OSError, ValueError, Image.DecompressionBombError) as exc:
                        # One unreadable thumbnail must not fail the whole job; the
                        # thumbnail endpoint retries on demand.
                        logger.warning("Could not rebuild thumbnail for %s: %s", source.path, exc)
            with self.database.session() as session:
                job = session.get(IndexingJob, job_id)
                assert job is not None
                job.skipped_files = job.processed_files = len(plan.unchanged)
            for offset in range(0, len(plan.pending), self.batch_size):
                if cancel.is_set():
                    raise ScanCancelled()
                self.pipeline.process_batch(
                    job_id, library_id, plan.pending[offset : offset + self.batch_size]
                )
            if cancel.is_set():
                raise ScanCancelled()
            validate_folder(folder)
            with self.database.session() as session:
                library = session.get(Library, library_id)
                assert library is not None
                library.last_indexed_at = utcnow()
                for offset in range(0, len(plan.deleted_ids), 500):
                    session.execute(
                        delete(Photo).where(Photo.id.in_(plan.deleted_ids[offset : offset + 500]))
                    )
                job = session.get(IndexingJob, job_id)
                assert job is not None
                job.deleted_files = len(plan.deleted_ids)
            self.pipeline.thumbnails.cleanup(self.database, library_id)
            if self.develop is not None:
                self.develop.cleanup(self.database, library_id)
            self._finish(job_id, JobStatus.COMPLETED, started)
        except ScanCancelled:
            self._finish(job_id, JobStatus.CANCELLED, started)
        except Exception as exc:
            logger.exception("Indexing job failed: %s", job_id)
            self._finish(job_id, JobStatus.FAILED, started, str(exc))
        finally:
            with self.lock:
                self.cancel_events.pop(job_id, None)

    def _apply_renames(self, library_id: str, plan: IndexingPlan) -> None:
        for rename in plan.renamed:
            try:
                still_same = PhotoMetadata.from_path(rename.current.path) == rename.current
            except OSError:
                still_same = False
            if not still_same:
                # Changed again since the scan: index it normally, drop the old record.
                plan.pending.append(rename.current)
                plan.deleted_ids.append(rename.photo_id)
                continue
            thumbnail = self.pipeline.thumbnails.move(library_id, rename.previous, rename.current)
            with self.database.session() as session:
                photo = session.get(Photo, rename.photo_id)
                assert photo is not None
                photo.path, photo.filename = str(rename.current.path), rename.current.filename
                photo.extension, photo.thumbnail_path = rename.current.extension, str(thumbnail)
            plan.unchanged.append(rename.current)
        if plan.renamed:
            logger.info("Reused embeddings for %d moved/renamed photos", len(plan.renamed))

    def _finish(
        self, job_id: str, status: JobStatus, started: float, error: str | None = None
    ) -> None:
        with self.database.session() as session:
            job = session.get(IndexingJob, job_id)
            assert job is not None
            job.status, job.completed_at = status, utcnow()
            job.duration_seconds = perf_counter() - started
            job.error_message = error
            logger.info(
                "Job %s %s: %d/%d files in %.3fs",
                job_id,
                status,
                job.processed_files,
                job.total_files,
                job.duration_seconds,
            )
