"""Culling (ratings, flags, labels), collections, edit renditions, and bulk settings."""

import os
import tempfile
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Query, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from shotcheck.core.errors import AppError
from shotcheck.db.models import Collection, CollectionPhoto, Edit, EditRevision, Photo, Rendition
from shotcheck.schemas.edits import EditSettings, raw_defaults
from shotcheck.schemas.photo import PhotoPage
from shotcheck.services.catalog import edit_info, rendition_file
from shotcheck.services.photo_service import PhotoFilter, PhotoService
from shotcheck.services.scanner import RAW_EXTENSIONS

router = APIRouter(prefix="/api", tags=["catalog"])
PhotoIds = Field(min_length=1, max_length=5000)
Group = Literal["basic", "tone_curve", "color_mixer", "color_grading", "detail", "effects", "crop"]
MAX_RENDITION_BYTES = 12_000_000


# ---- Culling -----------------------------------------------------------------------------

class CullingUpdate(BaseModel):
    photo_ids: list[str] = PhotoIds
    rating: int | None = Field(default=None, ge=0, le=5)
    flag: Literal["pick", "reject", "none"] | None = None
    color_label: Literal["red", "yellow", "green", "blue", "purple", "none"] | None = None


@router.patch("/photos/culling")
def update_culling(data: CullingUpdate, request: Request) -> dict[str, int]:
    values: dict[str, object] = {}
    if data.rating is not None:
        values["rating"] = data.rating
    if data.flag is not None:
        values["flag"] = None if data.flag == "none" else data.flag
    if data.color_label is not None:
        values["color_label"] = None if data.color_label == "none" else data.color_label
    if not values:
        raise AppError("Nothing to change.", 400)
    with request.app.state.database.session() as session:
        photos = list(session.scalars(select(Photo).where(Photo.id.in_(set(data.photo_ids)))))
        for photo in photos:
            for key, value in values.items():
                setattr(photo, key, value)
    return {"updated": len(photos)}


# ---- Collections -------------------------------------------------------------------------

class CollectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)

    @field_validator("name")
    @classmethod
    def meaningful(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Collection name must not be blank.")
        return value.strip()


class CollectionResponse(BaseModel):
    id: str
    name: str
    photo_count: int


class CollectionPhotos(BaseModel):
    photo_ids: list[str] = PhotoIds


def _collection(session: Session, collection_id: str) -> Collection:
    collection = session.get(Collection, collection_id)
    if collection is None:
        raise AppError("Collection not found.", 404)
    return collection


def _collection_response(session: Session, collection: Collection) -> CollectionResponse:
    count = session.scalar(select(func.count()).where(
        CollectionPhoto.collection_id == collection.id)) or 0
    return CollectionResponse(id=collection.id, name=collection.name, photo_count=count)


@router.get("/collections", response_model=list[CollectionResponse])
def list_collections(request: Request) -> list[CollectionResponse]:
    with request.app.state.database.session() as session:
        return [_collection_response(session, c)
                for c in session.scalars(select(Collection).order_by(func.lower(Collection.name)))]


@router.post("/collections", response_model=CollectionResponse, status_code=201)
def create_collection(data: CollectionCreate, request: Request) -> CollectionResponse:
    try:
        with request.app.state.database.session() as session:
            collection = Collection(name=data.name)
            session.add(collection)
            session.flush()
            return _collection_response(session, collection)
    except IntegrityError as exc:
        raise AppError("A collection with that name already exists.", 409) from exc


@router.patch("/collections/{collection_id}", response_model=CollectionResponse)
def rename_collection(collection_id: str, data: CollectionCreate,
                      request: Request) -> CollectionResponse:
    try:
        with request.app.state.database.session() as session:
            collection = _collection(session, collection_id)
            collection.name = data.name
            session.flush()
            return _collection_response(session, collection)
    except IntegrityError as exc:
        raise AppError("A collection with that name already exists.", 409) from exc


@router.delete("/collections/{collection_id}", status_code=204)
def delete_collection(collection_id: str, request: Request) -> Response:
    with request.app.state.database.session() as session:
        session.delete(_collection(session, collection_id))  # photos themselves are untouched
    return Response(status_code=204)


@router.post("/collections/{collection_id}/photos", response_model=CollectionResponse)
def add_to_collection(collection_id: str, data: CollectionPhotos,
                      request: Request) -> CollectionResponse:
    with request.app.state.database.session() as session:
        collection = _collection(session, collection_id)
        existing = set(session.scalars(select(CollectionPhoto.photo_id).where(
            CollectionPhoto.collection_id == collection_id)))
        valid = set(session.scalars(select(Photo.id).where(Photo.id.in_(set(data.photo_ids)))))
        for photo_id in sorted(valid - existing):
            session.add(CollectionPhoto(collection_id=collection_id, photo_id=photo_id))
        session.flush()
        return _collection_response(session, collection)


@router.post("/collections/{collection_id}/photos/remove", response_model=CollectionResponse)
def remove_from_collection(collection_id: str, data: CollectionPhotos,
                           request: Request) -> CollectionResponse:
    with request.app.state.database.session() as session:
        collection = _collection(session, collection_id)
        session.execute(delete(CollectionPhoto).where(
            CollectionPhoto.collection_id == collection_id,
            CollectionPhoto.photo_id.in_(set(data.photo_ids))))
        return _collection_response(session, collection)


@router.get("/collections/{collection_id}/photos", response_model=PhotoPage)
def collection_photos(
    collection_id: str, request: Request,
    offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=200),
    cursor: str | None = Query(None, max_length=8192), min_rating: int = Query(0, ge=0, le=5),
    flag: Literal["pick", "reject", "unflagged"] | None = None,
    color_label: Literal["red", "yellow", "green", "blue", "purple", "none"] | None = None,
    edited: bool | None = None,
) -> PhotoPage:
    with request.app.state.database.session() as session:
        _collection(session, collection_id)
    service = PhotoService(request.app.state.database, request.app.state.thumbnails,
                           request.app.state.renditions)
    return service.list(None, offset, limit, cursor,
                        PhotoFilter(min_rating, flag, color_label, edited), collection_id)


# ---- Renditions (GPU-rendered thumbnails of edits) ----------------------------------------

@router.put("/edits/{edit_id}/rendition", status_code=204)
async def upload_rendition(
    edit_id: str, request: Request,
    revision: int = Query(ge=0), size: Literal["thumb", "preview"] = Query(),
) -> Response:
    body = await request.body()
    if not body or len(body) > MAX_RENDITION_BYTES or body[:2] != b"\xff\xd8":
        raise AppError("A rendition must be a JPEG under 12 MB.", 400)
    directory: Path = request.app.state.renditions
    with request.app.state.database.session() as session:
        edit = session.get(Edit, edit_id)
        if edit is None:
            raise AppError("Edit not found.", 404)
        if revision > edit.revision:
            raise AppError("That revision does not exist yet.", 409)
    target = rendition_file(directory, edit_id, size)
    descriptor, temp_name = tempfile.mkstemp(dir=directory, suffix=".tmp")
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(body)
        os.replace(temp_name, target)
    finally:
        Path(temp_name).unlink(missing_ok=True)
    with request.app.state.database.session() as session:
        rendition = session.get(Rendition, edit_id)
        if size == "thumb":  # the thumbnail is uploaded last; it marks the rendition current
            if rendition is None:
                session.add(Rendition(edit_id=edit_id, revision=revision, path=str(target)))
            else:
                rendition.revision, rendition.path = revision, str(target)
    return Response(status_code=204)


class StaleRendition(BaseModel):
    edit_id: str
    photo_id: str
    revision: int


@router.get("/renditions/stale", response_model=list[StaleRendition])
def stale_renditions(
    request: Request, limit: int = Query(20, ge=1, le=200)
) -> list[StaleRendition]:
    """Primary edits whose rendition is missing or older than the edit (e.g. after a paste)."""
    with request.app.state.database.session() as session:
        candidates = list(session.scalars(
            select(Edit.photo_id).where(Edit.revision > 0).distinct().limit(5000)))
        info = edit_info(session, candidates)
        stale = [StaleRendition(edit_id=i.edit_id, photo_id=photo_id, revision=i.revision)
                 for photo_id, i in info.items()
                 if i.edited and i.rendition_revision != i.revision]
        return stale[:limit]


# ---- Bulk settings (paste / sync) --------------------------------------------------------

class ApplySettings(BaseModel):
    photo_ids: list[str] = PhotoIds
    groups: list[Group] = Field(min_length=1)
    settings: EditSettings
    label: str = Field(default="Paste settings", min_length=1, max_length=200)


@router.post("/edits/apply")
def apply_settings(data: ApplySettings, request: Request) -> dict[str, int]:
    """Replace the chosen groups in each photo's primary edit (creating one if needed);
    one history step per photo, undoable in Develop."""
    updated = 0
    with request.app.state.database.session() as session:
        photos = list(session.scalars(select(Photo).where(Photo.id.in_(set(data.photo_ids)))))
        info = edit_info(session, [photo.id for photo in photos])
        for photo in photos:
            primary = info.get(photo.id)
            if primary is None:
                raw = photo.extension.lower() in RAW_EXTENSIONS
                base = raw_defaults() if raw else EditSettings()
                edit = Edit(photo_id=photo.id, name="Edit 1", revision=0)
                session.add(edit)
                session.flush()
                session.add(EditRevision(edit_id=edit.id, revision=0, label="Original",
                                         settings=base.dump()))
            else:
                edit = session.get(Edit, primary.edit_id)
                assert edit is not None
                current = session.scalar(select(EditRevision.settings).where(
                    EditRevision.edit_id == edit.id, EditRevision.revision == edit.revision))
                base = EditSettings.model_validate_json(current or "{}")
            merged = base.model_copy(update={g: getattr(data.settings, g) for g in data.groups})
            if merged == base:
                continue
            session.execute(delete(EditRevision).where(
                EditRevision.edit_id == edit.id, EditRevision.revision > edit.revision))
            edit.revision += 1
            session.add(EditRevision(edit_id=edit.id, revision=edit.revision,
                                     label=data.label, settings=merged.dump()))
            updated += 1
    return {"updated": updated}
