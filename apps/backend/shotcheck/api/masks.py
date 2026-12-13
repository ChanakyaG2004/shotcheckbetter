from fastapi import APIRouter, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from shotcheck.core.errors import AppError
from shotcheck.db.models import Photo
from shotcheck.services.masking_service import SKY_PROMPT, SUBJECT_PROMPT, MaskingService, Selection
from shotcheck.services.photo_service import PhotoService
from shotcheck.services.scanner import PhotoMetadata
from shotcheck.services.segmentation import Point

router = APIRouter(prefix="/api", tags=["masks"])


class PromptPoint(BaseModel):
    u: float = Field(ge=0, le=1)
    v: float = Field(ge=0, le=1)
    include: bool = True


class SegmentRequest(BaseModel):
    points: list[PromptPoint] = Field(default_factory=list, max_length=32)
    box: tuple[float, float, float, float] | None = None  # u0, v0, u1, v1


class DescribeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=200)
    threshold: float = Field(default=0.3, ge=0.05, le=0.95)


class SelectionResponse(BaseModel):
    asset: str
    width: int
    height: int
    coverage: float
    boxes: list[tuple[float, float, float, float]]  # source-normalised
    labels: list[str]


def _photo(request: Request, photo_id: str) -> tuple[str, PhotoMetadata]:
    photos = PhotoService(request.app.state.database, request.app.state.thumbnails)
    path = photos.original_path(photo_id)
    with request.app.state.database.session() as session:
        record = session.get(Photo, photo_id)
        assert record is not None
        stored = PhotoMetadata(
            path, record.filename, record.extension, record.file_size, record.modified_at
        )
        library_id = record.library_id
    if PhotoMetadata.from_path(path) != stored:
        raise AppError("This photo changed. Reindex the library to edit it.", 409)
    return library_id, stored


def _response(selection: Selection) -> SelectionResponse:
    w, h = selection.width, selection.height
    return SelectionResponse(
        asset=selection.asset,
        width=w,
        height=h,
        coverage=round(selection.coverage, 4),
        boxes=[
            (d.box[0] / w, d.box[1] / h, d.box[2] / w, d.box[3] / h) for d in selection.detections
        ],
        labels=[d.label for d in selection.detections],
    )


def _service(request: Request) -> MaskingService:
    return request.app.state.masking


class MaskStatus(BaseModel):
    segment: bool  # click / box selection (SAM)
    describe: bool  # text, subject, sky (Grounding DINO + SAM)
    remove: bool  # AI removal (LaMa)


@router.get("/masks/status", response_model=MaskStatus)
def status(request: Request) -> MaskStatus:
    service = _service(request)
    can_segment = service.segmenter is not None
    return MaskStatus(
        segment=can_segment,
        describe=can_segment and service.detector is not None,
        remove=request.app.state.retouch.available,
    )


@router.post("/photos/{photo_id}/masks/segment", response_model=SelectionResponse)
def segment(photo_id: str, data: SegmentRequest, request: Request) -> SelectionResponse:
    if not data.points and data.box is None:
        raise AppError("Click on the photo or drag a box around something.", 400)
    library_id, source = _photo(request, photo_id)
    points = [Point(p.u, p.v, p.include) for p in data.points]
    return _response(_service(request).segment(library_id, source, points, data.box))


@router.post("/photos/{photo_id}/masks/describe", response_model=SelectionResponse)
def describe(photo_id: str, data: DescribeRequest, request: Request) -> SelectionResponse:
    library_id, source = _photo(request, photo_id)
    return _response(_service(request).describe(library_id, source, data.text, data.threshold))


@router.post("/photos/{photo_id}/masks/subject", response_model=SelectionResponse)
def subject(photo_id: str, request: Request) -> SelectionResponse:
    library_id, source = _photo(request, photo_id)
    return _response(_service(request).describe(library_id, source, SUBJECT_PROMPT, 0.35))


@router.post("/photos/{photo_id}/masks/sky", response_model=SelectionResponse)
def sky(photo_id: str, request: Request) -> SelectionResponse:
    library_id, source = _photo(request, photo_id)
    return _response(_service(request).describe(library_id, source, SKY_PROMPT, 0.3))


@router.get("/mask-assets/{asset}")
def mask_asset(asset: str, request: Request) -> FileResponse:
    path = _service(request).assets.path(asset)
    if not path.is_file():
        raise AppError("Unknown mask.", 404)
    return FileResponse(
        path, media_type="image/png", headers={"Cache-Control": "max-age=31536000, immutable"}
    )
