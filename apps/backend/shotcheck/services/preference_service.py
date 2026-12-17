"""User-adjustable processing preferences, persisted in the data directory.

Explicit configuration (SHOTCHECK_DEVICE / SHOTCHECK_BATCH_SIZE environment
variables, or constructor arguments) always wins and is reported as locked.
"""

import json
import logging
import os
import tempfile
from pathlib import Path

from pydantic import ValidationError

from shotcheck.core.config import Settings
from shotcheck.core.errors import AppError
from shotcheck.schemas.preferences import Preferences, PreferencesResponse
from shotcheck.services.embedding_service import EmbeddingService
from shotcheck.services.indexing_service import IndexingService

logger = logging.getLogger(__name__)
FIELDS = ("device", "batch_size")
ENVIRONMENT = {"device": "SHOTCHECK_DEVICE", "batch_size": "SHOTCHECK_BATCH_SIZE"}


def load_preferences(settings: Settings) -> tuple[Preferences, list[str]]:
    """Return effective preferences and the fields locked by explicit configuration."""
    path = settings.data_dir / "preferences.json"
    saved = Preferences()
    if path.is_file():
        try:
            saved = Preferences.model_validate_json(path.read_text())
        except (OSError, ValidationError):
            logger.warning("Ignoring unreadable preferences file %s", path, exc_info=True)
    locked = [name for name in FIELDS if name in settings.model_fields_set]
    overrides = {name: getattr(settings, name) for name in locked}
    return saved.model_copy(update=overrides), locked


class PreferenceService:
    def __init__(
        self,
        settings: Settings,
        indexing: IndexingService,
        embeddings: EmbeddingService,
    ):
        self.path = settings.data_dir / "preferences.json"
        self.current, self.locked = load_preferences(settings)
        self.indexing, self.embeddings = indexing, embeddings

    def get(self) -> PreferencesResponse:
        return PreferencesResponse(
            **self.current.model_dump(),
            locked=self.locked,
            active_device=getattr(self.embeddings, "device", None),
            model_status=getattr(self.embeddings, "status", None),
        )

    def update(self, preferences: Preferences) -> PreferencesResponse:
        for name in self.locked:
            if getattr(preferences, name) != getattr(self.current, name):
                raise AppError(
                    f"This setting is fixed by the {ENVIRONMENT[name]} environment variable.", 409
                )
        self._write(preferences)
        self.current = preferences
        apply_preferences(preferences, self.indexing, self.embeddings)
        logger.info("Preferences updated: %s", preferences.model_dump())
        return self.get()

    def _write(self, preferences: Preferences) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temp_name = tempfile.mkstemp(dir=self.path.parent, suffix=".tmp")
        try:
            with os.fdopen(descriptor, "w") as output:
                json.dump(preferences.model_dump(), output, indent=2)
            os.replace(temp_name, self.path)
        finally:
            Path(temp_name).unlink(missing_ok=True)


def apply_preferences(
    preferences: Preferences, indexing: IndexingService, embeddings: EmbeddingService
) -> None:
    indexing.batch_size = preferences.batch_size  # used by the next job
    configure = getattr(embeddings, "configure_device", None)
    if configure is not None:
        configure(preferences.device)
