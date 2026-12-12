from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

from shotcheck.schemas.photo import PhotoPage, PhotoResponse
from shotcheck.services.photo_service import PhotoFilter, PhotoService

router = APIRouter(prefix="/api", tags=["photos"])


def photos(request: Request) -> PhotoService:
    return PhotoService(
        request.app.state.database, request.app.state.thumbnails, request.app.state.renditions
    )


Service = Annotated[PhotoService, Depends(photos)]


class OriginalLocation(BaseModel):
    path: str


@router.get("/photos/{photo_id}/original-location", response_model=OriginalLocation)
def original_location(photo_id: str, service: Service) -> OriginalLocation:
    return OriginalLocation(path=str(service.original_path(photo_id)))


@router.get("/libraries/{library_id}/photos", response_model=PhotoPage)
def list_photos(
    library_id: str,
    service: Service,
    offset: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=200),
    cursor: str | None = Query(None, max_length=8192),
    min_rating: int = Query(0, ge=0, le=5),
    flag: Literal["pick", "reject", "unflagged"] | None = None,
    color_label: Literal["red", "yellow", "green", "blue", "purple", "none"] | None = None,
    edited: bool | None = None,
) -> PhotoPage:
    filters = PhotoFilter(min_rating, flag, color_label, edited)
    return service.list(library_id, offset, limit, cursor, filters)


@router.get("/photos/{photo_id}", response_model=PhotoResponse)
def get_photo(photo_id: str, service: Service) -> PhotoResponse:
    return service.get(photo_id)


@router.get("/photos/{photo_id}/thumbnail")
def thumbnail(photo_id: str, service: Service) -> FileResponse:
    return FileResponse(service.image_path(photo_id), media_type="image/jpeg")


@router.get("/photos/{photo_id}/preview")
def preview(photo_id: str, service: Service) -> FileResponse:
    return FileResponse(service.image_path(photo_id, preview=True), media_type="image/jpeg")
