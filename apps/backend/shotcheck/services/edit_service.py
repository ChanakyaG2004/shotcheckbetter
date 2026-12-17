"""Non-destructive edits: settings snapshots with linear history, undo/redo, virtual copies.

Edits are data only. Nothing here reads or writes the original photo (PLAN.md I2).
"""

import logging
from pathlib import Path

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from shotcheck.core.errors import AppError
from shotcheck.db.database import Database
from shotcheck.db.models import Edit, EditRevision, Photo
from shotcheck.schemas.edits import (
    EditCreate,
    EditResponse,
    EditSettings,
    EditUpdate,
    HistoryEntry,
    HistoryResponse,
    raw_defaults,
)
from shotcheck.services.catalog import rendition_file
from shotcheck.services.scanner import RAW_EXTENSIONS

logger = logging.getLogger(__name__)


class EditService:
    def __init__(self, database: Database):
        self.database = database

    def list(self, photo_id: str) -> list[EditResponse]:
        with self.database.session() as session:
            self._photo(session, photo_id)
            edits = session.scalars(
                select(Edit).where(Edit.photo_id == photo_id).order_by(Edit.created_at, Edit.id)
            )
            return [self._response(session, edit) for edit in edits]

    def create(self, photo_id: str, data: EditCreate) -> EditResponse:
        with self.database.session() as session:
            photo = self._photo(session, photo_id)
            raw = photo.extension.lower() in RAW_EXTENSIONS
            settings, label = (raw_defaults() if raw else EditSettings()), "Original"
            if data.copy_from:
                source = self._edit(session, data.copy_from)
                if source.photo_id != photo_id:
                    raise AppError("That edit belongs to a different photo.", 400)
                settings = self._settings(session, source)
                label = f"Copied from {source.name}"
            count = session.scalar(select(func.count(Edit.id)).where(Edit.photo_id == photo_id))
            name = data.name.strip() if data.name else f"Edit {(count or 0) + 1}"
            edit = Edit(photo_id=photo_id, name=name, revision=0)
            session.add(edit)
            session.flush()
            session.add(EditRevision(
                edit_id=edit.id, revision=0, label=label, settings=settings.dump()
            ))
            session.flush()
            logger.info("Edit created: %s for photo %s", edit.id, photo_id)
            return self._response(session, edit)

    def get(self, edit_id: str) -> EditResponse:
        with self.database.session() as session:
            return self._response(session, self._edit(session, edit_id))

    def update(self, edit_id: str, data: EditUpdate) -> EditResponse:
        with self.database.session() as session:
            edit = self._edit(session, edit_id)
            if data.base_revision != edit.revision:
                raise AppError(
                    "This edit changed elsewhere. Reload it before making more changes.", 409
                )
            if self._settings(session, edit) == data.settings:
                return self._response(session, edit)
            # A new change after undo discards the redo branch, as in any editor.
            session.execute(delete(EditRevision).where(
                EditRevision.edit_id == edit.id, EditRevision.revision > edit.revision
            ))
            edit.revision += 1
            session.add(EditRevision(
                edit_id=edit.id, revision=edit.revision, label=data.label.strip(),
                settings=data.settings.dump(),
            ))
            session.flush()
            return self._response(session, edit)

    def step(self, edit_id: str, direction: int) -> EditResponse:
        with self.database.session() as session:
            edit = self._edit(session, edit_id)
            target = edit.revision + direction
            if target < 0 or target > self._latest(session, edit):
                raise AppError("Nothing to undo." if direction < 0 else "Nothing to redo.", 409)
            edit.revision = target
            session.flush()
            return self._response(session, edit)

    def go_to(self, edit_id: str, revision: int) -> EditResponse:
        """Jump to any point in the history; later steps stay available to redo."""
        with self.database.session() as session:
            edit = self._edit(session, edit_id)
            if revision < 0 or revision > self._latest(session, edit):
                raise AppError("That history step does not exist.", 404)
            edit.revision = revision
            session.flush()
            return self._response(session, edit)

    def history(self, edit_id: str) -> HistoryResponse:
        with self.database.session() as session:
            edit = self._edit(session, edit_id)
            revisions = session.scalars(
                select(EditRevision)
                .where(EditRevision.edit_id == edit.id)
                .order_by(EditRevision.revision)
            )
            return HistoryResponse(
                current=edit.revision,
                entries=[HistoryEntry.model_validate(revision) for revision in revisions],
            )

    def rename(self, edit_id: str, name: str) -> EditResponse:
        with self.database.session() as session:
            edit = self._edit(session, edit_id)
            edit.name = name.strip()
            session.flush()
            return self._response(session, edit)

    def delete(self, edit_id: str, renditions: Path | None = None) -> None:
        with self.database.session() as session:
            session.delete(self._edit(session, edit_id))
        if renditions is not None:
            for size in ("thumb", "preview"):
                rendition_file(renditions, edit_id, size).unlink(missing_ok=True)

    @staticmethod
    def _photo(session: Session, photo_id: str) -> Photo:
        photo = session.get(Photo, photo_id)
        if photo is None:
            raise AppError("Photo not found.", 404)
        return photo

    @staticmethod
    def _edit(session: Session, edit_id: str) -> Edit:
        edit = session.get(Edit, edit_id)
        if edit is None:
            raise AppError("Edit not found.", 404)
        return edit

    @staticmethod
    def _revision(session: Session, edit: Edit) -> EditRevision:
        revision = session.scalar(select(EditRevision).where(
            EditRevision.edit_id == edit.id, EditRevision.revision == edit.revision
        ))
        if revision is None:
            raise AppError("This edit's history is damaged.", 500)
        return revision

    def _settings(self, session: Session, edit: Edit) -> EditSettings:
        return EditSettings.model_validate_json(self._revision(session, edit).settings)

    @staticmethod
    def _latest(session: Session, edit: Edit) -> int:
        return session.scalar(
            select(func.max(EditRevision.revision)).where(EditRevision.edit_id == edit.id)
        ) or 0

    def _response(self, session: Session, edit: Edit) -> EditResponse:
        revision = self._revision(session, edit)
        latest = self._latest(session, edit)
        return EditResponse(
            id=edit.id, photo_id=edit.photo_id, name=edit.name, revision=edit.revision,
            latest_revision=latest, label=revision.label,
            settings=EditSettings.model_validate_json(revision.settings),
            can_undo=edit.revision > 0, can_redo=edit.revision < latest,
        )
