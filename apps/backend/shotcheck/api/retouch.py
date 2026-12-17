import io

from fastapi import APIRouter, Request
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

from shotcheck.api.masks import _photo
from shotcheck.core.errors import AppError
from shotcheck.schemas.edits import RetouchVariant
from shotcheck.services.retouch_service import Patch, RetouchService

router = APIRouter(prefix="/api", tags=["retouch"])
MAX_MASK_UPLOAD = 16 * 1024 * 1024
MAX_MASK_SIDE = 8192


class AssetResponse(BaseModel):
    asset: str


class RemoveRequest(BaseModel):
    mask: str = Field(pattern=r"^[0-9a-f]{24}$")  # source-space selection (grayscale PNG asset)
    protect_subjects: bool = True
    variants: int = Field(default=3, ge=1, le=3)
    below: list[RetouchVariant] = Field(default_factory=list, max_length=16)  # earlier removals


class RemoveResponse(BaseModel):
    variants: list[RetouchVariant]
    protected: float
    model: str


def _service(request: Request) -> RetouchService:
    return request.app.state.retouch


@router.post("/mask-assets", response_model=AssetResponse, status_code=201)
async def upload_mask(request: Request) -> AssetResponse:
    """A selection drawn in the editor (brush, gradients, AI parts), as a grayscale PNG."""
    data = await request.body()
    if not data or len(data) > MAX_MASK_UPLOAD:
        raise AppError("The selection image is empty or too large.", 413)
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format != "PNG" or max(image.size) > MAX_MASK_SIDE:
                raise AppError("The selection must be a PNG up to 8192 px.", 400)
            mask = image.convert("L")
            buffer = io.BytesIO()
            mask.save(buffer, "PNG")
    except UnidentifiedImageError as error:
        raise AppError("The selection is not a valid image.", 400) from error
    return AssetResponse(asset=request.app.state.masking.assets.save_png(buffer.getvalue()))


@router.post("/photos/{photo_id}/retouch/remove", response_model=RemoveResponse)
def remove(photo_id: str, data: RemoveRequest, request: Request) -> RemoveResponse:
    library_id, source = _photo(request, photo_id)
    below = [Patch(v.patch, v.alpha, v.box, v.scale) for v in data.below]
    result = _service(request).remove(
        library_id, source, data.mask, data.protect_subjects, below, data.variants
    )
    return RemoveResponse(
        variants=[
            RetouchVariant(patch=v.patch, alpha=v.alpha, box=v.box, scale=v.scale)
            for v in result.variants
        ],
        protected=round(result.protected, 4),
        model=result.model,
    )
