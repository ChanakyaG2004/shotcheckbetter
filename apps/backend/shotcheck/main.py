import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from shotcheck import __version__
from shotcheck.api.catalog import router as catalog_router
from shotcheck.api.develop import router as develop_router
from shotcheck.api.edits import router as edits_router
from shotcheck.api.export import router as export_router
from shotcheck.api.health import router as health_router
from shotcheck.api.indexing import router as indexing_router
from shotcheck.api.libraries import router as libraries_router
from shotcheck.api.masks import router as masks_router
from shotcheck.api.models import router as models_router
from shotcheck.api.photos import router as photos_router
from shotcheck.api.preferences import router as preferences_router
from shotcheck.api.presets import router as presets_router
from shotcheck.api.retouch import router as retouch_router
from shotcheck.api.search import router as search_router
from shotcheck.api.xmp import router as xmp_router
from shotcheck.core.config import Settings
from shotcheck.core.errors import AppError
from shotcheck.core.security import local_access_guard
from shotcheck.db.database import Database
from shotcheck.ml.grounding_model import GroundingDinoDetector
from shotcheck.ml.lama_model import LamaInpainter
from shotcheck.ml.openclip_model import OpenClipEmbeddingService
from shotcheck.ml.sam2_model import Sam2Segmenter
from shotcheck.services.detection import DetectionService
from shotcheck.services.develop_source import DevelopSourceService
from shotcheck.services.embedding_service import EmbeddingService
from shotcheck.services.export_sessions import ExportSessions
from shotcheck.services.indexing_service import IndexingService
from shotcheck.services.masking_service import MaskAssets, MaskingService
from shotcheck.services.model_store import ModelStore
from shotcheck.services.preference_service import PreferenceService, apply_preferences
from shotcheck.services.retouch import InpaintingService
from shotcheck.services.retouch_service import RetouchService
from shotcheck.services.segmentation import SegmentationService
from shotcheck.services.thumbnail_service import ThumbnailService
from shotcheck.services.vector_cache import VectorCache


def models_dir(config: Settings) -> Path:
    """Where the AI editing models live: set by Electron in development, else the data folder
    (downloaded on demand from Settings)."""
    return config.editing_models_dir or config.data_dir / "models"


def editing_model(config: Settings, folder: str, adapter: Any) -> Any:
    """An editing model adapter if its weights are installed (loaded lazily on first use)."""
    directory = models_dir(config)
    if not (directory / folder / "model.safetensors").is_file():
        return None
    return adapter(directory / folder, config.device)


def removal_model(config: Settings) -> InpaintingService | None:
    """LaMa, if its weights are installed (loaded lazily on first removal)."""
    directory = models_dir(config)
    if not (directory / "big-lama.pt").is_file():
        return None
    return LamaInpainter(directory / "big-lama.pt", config.device)


def create_app(
    settings: Settings | None = None,
    embeddings: EmbeddingService | None = None,
    segmenter: SegmentationService | None = None,
    detector: DetectionService | None = None,
    inpainter: InpaintingService | None = None,
) -> FastAPI:
    config = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        logging.basicConfig(
            level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s"
        )
        logging.getLogger("httpx").setLevel(logging.WARNING)
        logging.getLogger("httpcore").setLevel(logging.WARNING)
        database = Database(config)
        database.initialize()
        app.state.database = database
        app.state.thumbnails = ThumbnailService(config)
        app.state.vectors = VectorCache()
        app.state.develop = DevelopSourceService(config)
        app.state.renditions = config.data_dir / "renditions"
        app.state.renditions.mkdir(parents=True, exist_ok=True)
        app.state.exports = ExportSessions(config.data_dir)
        app.state.masking = MaskingService(
            app.state.develop,
            MaskAssets(config.data_dir / "masks"),
            segmenter or editing_model(config, "sam2.1-hiera-small", Sam2Segmenter),
            detector or editing_model(config, "grounding-dino-tiny", GroundingDinoDetector),
        )
        app.state.retouch = RetouchService(
            app.state.develop,
            app.state.masking.assets,
            inpainter or removal_model(config),
            app.state.masking,
        )

        def install_models() -> None:
            """Pick up freshly downloaded models without a restart (injected fakes stay)."""
            masking, retouch = app.state.masking, app.state.retouch
            masking.segmenter = segmenter or editing_model(
                config, "sam2.1-hiera-small", Sam2Segmenter
            )
            masking.detector = detector or editing_model(
                config, "grounding-dino-tiny", GroundingDinoDetector
            )
            retouch.inpainter = inpainter or removal_model(config)

        app.state.models = ModelStore(models_dir(config), install_models)
        app.state.embeddings = embeddings or OpenClipEmbeddingService(config)
        app.state.indexing = IndexingService(
            database,
            app.state.thumbnails,
            app.state.embeddings,
            config.batch_size,
            app.state.develop,
        )
        app.state.preferences = PreferenceService(config, app.state.indexing, app.state.embeddings)
        apply_preferences(app.state.preferences.current, app.state.indexing, app.state.embeddings)
        logging.getLogger(__name__).info("ShotCheck backend started on loopback")
        try:
            yield
        finally:
            app.state.indexing.close()
            database.close()

    app = FastAPI(title="ShotCheck", version=__version__, lifespan=lifespan)
    app.state.settings = config
    app.add_middleware(
        CORSMiddleware,
        allow_origins=config.allowed_origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "Authorization"],
    )
    app.middleware("http")(local_access_guard(config))
    app.add_middleware(
        TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"]
    )
    app.include_router(health_router)
    app.include_router(libraries_router)
    app.include_router(indexing_router)
    app.include_router(photos_router)
    app.include_router(search_router)
    app.include_router(preferences_router)
    app.include_router(edits_router)
    app.include_router(develop_router)
    app.include_router(presets_router)
    app.include_router(catalog_router)
    app.include_router(export_router)
    app.include_router(masks_router)
    app.include_router(retouch_router)
    app.include_router(xmp_router)
    app.include_router(models_router)

    @app.exception_handler(AppError)
    async def app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse({"detail": exc.message}, status_code=exc.status_code)

    @app.exception_handler(SQLAlchemyError)
    async def database_error(_request: Request, exc: SQLAlchemyError) -> JSONResponse:
        logging.getLogger(__name__).error("Database operation failed", exc_info=exc)
        return JSONResponse({"detail": "Database operation failed. Try again."}, status_code=500)

    return app
