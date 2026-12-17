import logging
from time import perf_counter

import numpy as np
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from shotcheck.core.errors import AppError
from shotcheck.db.database import Database
from shotcheck.db.models import Embedding, Library, Photo
from shotcheck.schemas.search import MatchStrength, SearchRequest, SearchResponse, SearchResult
from shotcheck.services.catalog import edit_info
from shotcheck.services.embedding_codec import deserialize, normalize
from shotcheck.services.embedding_service import EmbeddingService, Vector
from shotcheck.services.photo_service import photo_response
from shotcheck.services.vector_cache import CachedVectors, VectorCache

logger = logging.getLogger(__name__)


def rank_vectors(matrix: Vector, query: Vector, limit: int) -> tuple[list[int], list[float]]:
    if matrix.ndim != 2 or query.ndim != 1 or matrix.shape[1] != query.size:
        raise ValueError("Image and text embedding dimensions do not match")
    scores = matrix @ normalize(query)
    # Stable ties preserve the deterministic photo ordering from the database.
    order = np.argsort(-scores, kind="stable")[:limit]
    return order.tolist(), scores[order].astype(float).tolist()


def match_strength(score: float, thresholds: tuple[float, float] | None) -> MatchStrength | None:
    """Translate a model-specific cosine score into a label people can read."""
    if thresholds is None:
        return None
    strong, possible = thresholds
    return "strong" if score >= strong else "possible" if score >= possible else "weak"


class SearchService:
    def __init__(
        self, database: Database, embeddings: EmbeddingService, cache: VectorCache | None = None
    ):
        self.database, self.embeddings = database, embeddings
        self.cache = cache or VectorCache()

    def search(self, library_id: str, request: SearchRequest) -> SearchResponse:
        started = perf_counter()
        logger.info("Search library=%s query=%r", library_id, request.query)
        with self.database.session() as session:
            if session.get(Library, library_id) is None:
                raise AppError("Library not found.", 404)
            if request.mode == "filename":
                return self._filename_search(session, library_id, request, started)
            vectors = self._library_vectors(session, library_id)
        results: list[SearchResult] = []
        if vectors.matrix is not None:
            # Database reads are finished; inference does not hold a transaction open.
            query_vector = self.embeddings.embed_text(request.query)
            try:
                indices, scores = rank_vectors(vectors.matrix, query_vector, request.limit)
            except ValueError as exc:
                logger.exception("Stored embeddings are incompatible with the text model")
                raise AppError(
                    "Stored embeddings are incompatible or damaged. Reindex this library.", 409
                ) from exc
            ranked_ids = [vectors.photo_ids[index] for index in indices]
            with self.database.session() as session:
                photos = {
                    photo.id: photo
                    for photo in session.scalars(select(Photo).where(Photo.id.in_(ranked_ids)))
                }
                info = edit_info(session, ranked_ids)
            thresholds = getattr(self.embeddings, "match_thresholds", None)
            results = [
                SearchResult(
                    **photo_response(photos[photo_id], info.get(photo_id)).model_dump(),
                    score=score,
                    match=match_strength(score, thresholds),
                )
                for photo_id, score in zip(ranked_ids, scores, strict=True)
                if photo_id in photos  # removed by a concurrent reindex
            ]
        duration = (perf_counter() - started) * 1000
        logger.info("Search completed: %d photos in %.2fms", len(vectors.photo_ids), duration)
        return SearchResponse(
            query=request.query,
            results=results,
            searched_photos=len(vectors.photo_ids),
            duration_ms=duration,
        )

    def _library_vectors(self, session: Session, library_id: str) -> CachedVectors:
        current_model = (
            Photo.library_id == library_id,
            Embedding.model_name == self.embeddings.model_name,
            Embedding.model_version == self.embeddings.model_version,
        )
        count, newest = session.execute(
            select(func.count(Embedding.id), func.max(Embedding.created_at))
            .join(Photo, Embedding.photo_id == Photo.id)
            .where(*current_model)
        ).one()
        fingerprint = (count, newest)
        key = (library_id, self.embeddings.model_name, self.embeddings.model_version)
        cached = self.cache.get(key, fingerprint)
        if cached is not None:
            return cached
        rows = session.execute(
            select(Embedding.photo_id, Embedding.embedding, Embedding.dimensions)
            .join(Photo, Embedding.photo_id == Photo.id)
            .where(*current_model)
            .order_by(Photo.id)
        ).all()
        matrix: Vector | None = None
        if rows:
            try:
                matrix = np.stack([deserialize(blob, dimensions) for _, blob, dimensions in rows])
            except ValueError as exc:
                logger.exception("Stored embeddings need repair")
                raise AppError(
                    "Stored embeddings are incompatible or damaged. Reindex this library.", 409
                ) from exc
        entry = CachedVectors(fingerprint, [photo_id for photo_id, _, _ in rows], matrix)
        self.cache.put(key, entry)
        return entry

    @staticmethod
    def _filename_search(
        session: Session, library_id: str, request: SearchRequest, started: float
    ) -> SearchResponse:
        # Filename lookup does not load the AI model or require embeddings. Matching,
        # ranking, and limiting run in SQLite; casefold() is registered by Database.
        query = request.query.casefold()
        folded = func.casefold(Photo.filename)
        position = func.instr(folded, query)
        in_library = Photo.library_id == library_id
        searched = session.scalar(select(func.count(Photo.id)).where(in_library)) or 0
        total = session.scalar(select(func.count(Photo.id)).where(in_library, position > 0)) or 0
        matches = list(session.scalars(
            select(Photo)
            .where(in_library, position > 0)
            .order_by(
                folded != query,  # exact name first
                position != 1,  # then prefix matches
                func.length(Photo.filename),
                folded,
                Photo.id,
            )
            .limit(request.limit)
        ))
        info = edit_info(session, [photo.id for photo in matches])
        return SearchResponse(
            query=request.query,
            mode="filename",
            results=[SearchResult(**photo_response(photo, info.get(photo.id)).model_dump())
                     for photo in matches],
            searched_photos=searched,
            total_matches=total,
            duration_ms=(perf_counter() - started) * 1000,
        )
