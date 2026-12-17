"""Precise retouching: change only the masked region, never the rest of the photo.

The model is never trusted to preserve pixels. The compositor crops a region around
the mask, lets the inpainter fill that crop, and pastes back only the masked pixels
plus a narrow feathered blend band. Every pixel outside ``mask ∪ band`` is copied
from the input, so it is byte-identical (PLAN.md invariant I1). Pixels in an optional
``protect`` mask (e.g. a person next to the object) never change, even at the edge.
"""

from dataclasses import dataclass
from typing import Protocol

import numpy as np
from numpy.typing import NDArray

RGB = NDArray[np.uint8]  # H x W x 3
Mask = NDArray[np.bool_]  # H x W


class InpaintingService(Protocol):
    """Fills ``mask`` in ``image``. May change any pixel of what it returns; the
    compositor decides which ones are used."""

    model_name: str
    model_version: str

    def inpaint(self, image: RGB, mask: Mask) -> RGB: ...


@dataclass(frozen=True)
class RetouchSettings:
    grow_px: int = 3  # cover anti-aliased object edges the mask missed
    feather_px: int = 4  # width of the blend band outside the grown mask
    context_px: int = 96  # minimum surrounding context given to the model
    context_ratio: float = 0.5  # extra context relative to the mask's size
    max_model_side: int = 2048  # larger crops are downscaled for the model only


@dataclass(frozen=True)
class RetouchResult:
    image: RGB
    changed: Mask  # pixels that may differ from the input (grown mask ∪ band)
    alpha: NDArray[np.float32]  # blend weight used for each pixel (0 = original)
    crop: tuple[int, int, int, int]  # top, left, bottom, right given to the model
    patch: RGB  # the model's fill for the crop, before blending (crop-sized)


def dilate(mask: Mask, radius: int) -> Mask:
    """Square (Chebyshev) dilation by ``radius`` pixels, without SciPy."""
    result = mask.copy()
    for _ in range(max(0, radius)):
        grown = result.copy()
        grown[1:, :] |= result[:-1, :]
        grown[:-1, :] |= result[1:, :]
        grown[:, 1:] |= result[:, :-1]
        grown[:, :-1] |= result[:, 1:]
        grown[1:, 1:] |= result[:-1, :-1]
        grown[1:, :-1] |= result[:-1, 1:]
        grown[:-1, 1:] |= result[1:, :-1]
        grown[:-1, :-1] |= result[1:, 1:]
        result = grown
    return result


def blend_alpha(core: Mask, feather_px: int) -> NDArray[np.float32]:
    """1 inside ``core``, falling linearly to 0 across ``feather_px`` pixels outside it."""
    alpha = core.astype(np.float32)
    ring = core
    for step in range(1, feather_px + 1):
        grown = dilate(ring, 1)
        alpha[grown & ~ring] = 1 - step / (feather_px + 1)
        ring = grown
    return alpha


def _crop_box(mask: Mask, settings: RetouchSettings) -> tuple[int, int, int, int]:
    rows, cols = np.nonzero(mask)
    top, bottom, left, right = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
    margin = max(
        settings.context_px, int(max(bottom - top, right - left) * settings.context_ratio)
    )
    height, width = mask.shape
    return tuple(int(value) for value in (  # type: ignore[return-value]
        max(0, top - margin),
        max(0, left - margin),
        min(height, bottom + margin),
        min(width, right + margin),
    ))


def _resize(image: NDArray[np.uint8], size: tuple[int, int], nearest: bool = False) -> NDArray:
    from PIL import Image

    resample = Image.Resampling.NEAREST if nearest else Image.Resampling.LANCZOS
    return np.asarray(Image.fromarray(image).resize(size, resample))


def remove_region(
    image: RGB,
    mask: Mask,
    inpainter: InpaintingService,
    settings: RetouchSettings | None = None,
    protect: Mask | None = None,
) -> RetouchResult:
    settings = settings or RetouchSettings()
    if image.dtype != np.uint8 or image.ndim != 3 or image.shape[2] != 3:
        raise ValueError("Image must be an H x W x 3 uint8 array")
    if mask.shape != image.shape[:2]:
        raise ValueError("Mask must match the image size")
    if protect is not None and protect.shape != mask.shape:
        raise ValueError("Protected area must match the image size")
    keep = protect.astype(bool) if protect is not None else np.zeros(mask.shape, dtype=bool)
    if not (mask & ~keep).any():
        raise ValueError("Mask is empty; select the area to remove")

    core = dilate(mask.astype(bool) & ~keep, settings.grow_px) & ~keep
    top, left, bottom, right = crop = _crop_box(core, settings)
    region = image[top:bottom, left:right]
    region_core = core[top:bottom, left:right]

    # Downscale only what the model sees; surrounding pixels always stay original.
    height, width = region_core.shape
    scale = min(1.0, settings.max_model_side / max(height, width))
    if scale < 1:
        size = (max(8, round(width * scale)), max(8, round(height * scale)))
        model_image = _resize(region, size)
        model_mask = _resize(region_core.astype(np.uint8) * 255, size, nearest=True) > 0
        patch = _resize(np.asarray(inpainter.inpaint(model_image, model_mask)), (width, height))
    else:
        patch = np.asarray(inpainter.inpaint(region.copy(), region_core.copy()))
    if patch.shape != region.shape or patch.dtype != np.uint8:
        raise ValueError("Inpainter returned an image of the wrong size or type")

    alpha = np.zeros(mask.shape, dtype=np.float32)
    alpha[top:bottom, left:right] = blend_alpha(region_core, settings.feather_px)
    alpha[keep] = 0  # protected pixels are never blended
    changed = alpha > 0

    output = image.copy()
    window = output[top:bottom, left:right]
    touched = changed[top:bottom, left:right]
    # Blend and write only pixels with non-zero weight; everything else is never assigned.
    weight = alpha[top:bottom, left:right][touched][:, None]
    blended = weight * patch[touched].astype(np.float32) + (1 - weight) * region[touched]
    window[touched] = np.clip(np.rint(blended), 0, 255).astype(np.uint8)
    return RetouchResult(output, changed, alpha, crop, patch)
