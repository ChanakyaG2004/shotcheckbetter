"""AI removal as non-destructive retouch layers (PLAN.md Phase 3).

A removal is computed on the full-resolution, scene-linear develop source:

1. The selection (a source-space mask drawn by the editor) is scaled to full resolution.
2. People and animals that are not the object can be protected (I6).
3. A window around the selection is taken, with earlier removals already applied, and
   encoded neutrally to 8-bit sRGB for the model. Highlights above 1.0 (RAW headroom) are
   preserved by dividing by ``scale`` first and multiplying back in the editor.
4. The Phase 0 compositor fills the window and returns blend weights. Only the tight box of
   non-zero weight is stored: an RGB patch and an 8-bit weight map.

The editor composites ``mix(original, linear(patch) * scale, weight)`` into the source
before any adjustment, so pixels with zero weight are never written (I1) and later
exposure or colour changes affect the patch and its surroundings alike.
"""

import logging
from dataclasses import dataclass
from time import perf_counter

import numpy as np
from numpy.typing import NDArray
from PIL import Image

from shotcheck.core.errors import AppError
from shotcheck.services.develop_source import (
    DevelopSourceService,
    decode,
    linear_to_srgb8,
    srgb_to_linear,
)
from shotcheck.services.masking_service import SUBJECT_PROMPT, MaskAssets, MaskingService
from shotcheck.services.retouch import InpaintingService, RetouchSettings, remove_region
from shotcheck.services.scanner import PhotoMetadata

logger = logging.getLogger(__name__)

# Three genuinely different fills: the default; the model run on a mirrored copy (it is not
# mirror-symmetric, so textures differ); and a wider margin with more context.
VARIANTS: tuple[tuple[RetouchSettings, bool], ...] = (
    (RetouchSettings(), False),
    (RetouchSettings(), True),
    (RetouchSettings(grow_px=6, context_px=192, context_ratio=1.0), False),
)
PROTECT_OVERLAP = 0.5  # a detected subject is the object itself if half of it is selected


@dataclass(frozen=True)
class Patch:
    patch: str  # RGB PNG asset (sRGB-encoded linear / scale)
    alpha: str  # grayscale PNG asset (blend weight × 255)
    box: tuple[float, float, float, float]  # u0, v0, u1, v1 of the full-resolution source
    scale: float


@dataclass(frozen=True)
class Removal:
    variants: list[Patch]
    protected: float  # fraction of the photo protected from change
    model: str


def pixel_box(box: tuple[float, float, float, float], width: int, height: int) -> tuple[int, ...]:
    """Normalised patch box → integer pixels (left, top, right, bottom). Boxes are stored
    from integer pixels, so this is exact at full resolution."""
    return (
        round(box[0] * width),
        round(box[1] * height),
        round(box[2] * width),
        round(box[3] * height),
    )


def apply_patch(
    linear: NDArray[np.float32],
    origin: tuple[int, int],
    patch_rgb: NDArray[np.uint8],
    alpha: NDArray[np.uint8],
    box: tuple[int, ...],
    scale: float,
) -> None:
    """Composite one patch into ``linear`` (a window whose top-left is ``origin`` in source
    pixels), in place. Pixels with zero weight are never assigned. Mirrors the editor."""
    top, left = origin
    height, width = linear.shape[:2]
    x0, y0, x1, y1 = box
    wx0, wy0 = max(x0, left), max(y0, top)
    wx1, wy1 = min(x1, left + width), min(y1, top + height)
    if wx0 >= wx1 or wy0 >= wy1:
        return
    weight = alpha[wy0 - y0 : wy1 - y0, wx0 - x0 : wx1 - x0].astype(np.float32) / 255
    encoded = np.divide(patch_rgb[wy0 - y0 : wy1 - y0, wx0 - x0 : wx1 - x0], 255, dtype=np.float32)
    fill = srgb_to_linear(encoded) * scale
    target = linear[wy0 - top : wy1 - top, wx0 - left : wx1 - left]
    touched = weight > 0
    w = weight[touched][:, None]
    target[touched] = target[touched] * (1 - w) + fill[touched] * w


class Mirrored:
    """Runs an inpainter on the horizontally mirrored crop, for a different fill."""

    def __init__(self, inner: InpaintingService):
        self.inner = inner
        self.model_name, self.model_version = inner.model_name, inner.model_version

    def inpaint(self, image: NDArray[np.uint8], mask: NDArray[np.bool_]) -> NDArray[np.uint8]:
        filled = self.inner.inpaint(
            np.ascontiguousarray(image[:, ::-1]), np.ascontiguousarray(mask[:, ::-1])
        )
        return np.ascontiguousarray(np.asarray(filled)[:, ::-1])


class RetouchService:
    def __init__(
        self,
        develop: DevelopSourceService,
        assets: MaskAssets,
        inpainter: InpaintingService | None,
        masking: MaskingService,
    ):
        self.develop, self.assets, self.inpainter, self.masking = (
            develop,
            assets,
            inpainter,
            masking,
        )

    @property
    def available(self) -> bool:
        return self.inpainter is not None

    def _full_mask(self, asset: str, width: int, height: int) -> NDArray[np.bool_]:
        mask = self.assets.load(asset)
        if mask.shape != (height, width):
            mask = np.asarray(
                Image.fromarray(mask).resize((width, height), Image.Resampling.BILINEAR)
            )
        return mask > 127

    def _protect(
        self, library_id: str, source: PhotoMetadata, selection: NDArray[np.bool_]
    ) -> NDArray[np.bool_] | None:
        """People and animals that are not (mostly) the selection itself, at proxy size."""
        masking = self.masking
        if masking.detector is None or masking.segmenter is None:
            return None
        image = masking._image(library_id, source)
        small = (
            np.asarray(
                Image.fromarray(selection.astype(np.uint8) * 255).resize(
                    (image.shape[1], image.shape[0]), Image.Resampling.BILINEAR
                )
            )
            > 127
        )
        protect = np.zeros(image.shape[:2], dtype=bool)
        for detection in masking.detector.detect(image, SUBJECT_PROMPT, 0.35):
            subject = masking.segmenter.segment(image, None, detection.box).mask
            area = int(subject.sum())
            if area and (subject & small).sum() / area < PROTECT_OVERLAP:
                protect |= subject
        return protect if protect.any() else None

    def remove(
        self,
        library_id: str,
        source: PhotoMetadata,
        mask_asset: str,
        protect_subjects: bool = True,
        below: list[Patch] | None = None,
        variants: int = 3,
    ) -> Removal:
        if self.inpainter is None:
            raise AppError(
                "The removal model is not installed. Run npm run fetch:editing-models.", 503
            )
        started = perf_counter()
        full = decode(self.develop.payload(library_id, source, "full"))
        height, width = full.shape[:2]
        selection = self._full_mask(mask_asset, width, height)
        if not selection.any():
            raise AppError("Select what to remove first.", 400)

        protect_full: NDArray[np.bool_] | None = None
        if protect_subjects:
            protect_small = self._protect(library_id, source, selection)
            if protect_small is not None:
                protect_full = (
                    np.asarray(
                        Image.fromarray(protect_small.astype(np.uint8) * 255).resize(
                            (width, height), Image.Resampling.BILINEAR
                        )
                    )
                    > 127
                )
                # Automatic subject masks are approximate. The user's reviewed selection wins
                # inside itself (e.g. a pole in front of someone's legs): leaving any of it would
                # leave a fringe the model copies. Protection still stops the grow and blend
                # band from reaching into the person.
                protect_full &= ~selection
                if not protect_full.any():
                    protect_full = None

        # A window large enough for every variant's context, so crops never hit its edge
        # unless they hit the photo's edge.
        rows, cols = np.nonzero(selection)
        top, bottom, left, right = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
        options = [settings for settings, _ in VARIANTS]
        widest = max(options, key=lambda v: v.context_ratio)
        margin = (
            max(
                max(v.context_px for v in options),
                int(max(bottom - top, right - left) * widest.context_ratio),
            )
            + max(v.grow_px + v.feather_px for v in options)
            + 8
        )
        wt, wl = max(0, int(top) - margin), max(0, int(left) - margin)
        wb, wr = min(height, int(bottom) + margin), min(width, int(right) + margin)
        window = full[wt:wb, wl:wr].astype(np.float32)
        for layer in below or []:
            apply_patch(
                window,
                (wt, wl),
                self.assets.load(layer.patch, "RGB"),
                self.assets.load(layer.alpha),
                pixel_box(layer.box, width, height),
                layer.scale,
            )
        # Keep RAW highlight headroom: the model sees linear / scale, clipped to 0..1.
        scale = round(max(1.0, float(np.percentile(window, 99.5))), 6)
        image = linear_to_srgb8(window / scale)
        mask = selection[wt:wb, wl:wr]
        keep = protect_full[wt:wb, wl:wr] if protect_full is not None else None

        results: list[Patch] = []
        for settings, mirrored in VARIANTS[: max(1, min(variants, len(VARIANTS)))]:
            filler = Mirrored(self.inpainter) if mirrored else self.inpainter
            result = remove_region(image, mask, filler, settings, protect=keep)
            ys, xs = np.nonzero(result.alpha > 0)
            y0, y1, x0, x1 = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
            filled = image.copy()
            ct, cl, cb, cr = result.crop
            filled[ct:cb, cl:cr] = result.patch
            alpha = np.clip(np.rint(result.alpha[y0:y1, x0:x1] * 255), 0, 255).astype(np.uint8)
            results.append(
                Patch(
                    patch=self.assets.save(np.ascontiguousarray(filled[y0:y1, x0:x1])),
                    alpha=self.assets.save(alpha),
                    box=(
                        (wl + x0) / width,
                        (wt + y0) / height,
                        (wl + x1) / width,
                        (wt + y1) / height,
                    ),
                    scale=scale,
                )
            )
        protected = float(protect_full.mean()) if protect_full is not None else 0.0
        logger.info(
            "Removal: %d variant(s), window %dx%d, scale %.2f, protected %.1f%%, %.2fs",
            len(results),
            wr - wl,
            wb - wt,
            scale,
            protected * 100,
            perf_counter() - started,
        )
        model = getattr(self.inpainter, "model_name", "inpainter")
        return Removal(
            results, protected, f"{model}@{getattr(self.inpainter, 'model_version', '')}"
        )
