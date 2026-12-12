"""AI selections for masks: click/box (SAM 2) and select-by-description (Grounding DINO →
SAM 2). Runs on the photo's 2048 px develop source, so masks line up with the editor."""

import hashlib
import io
import logging
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from numpy.typing import NDArray
from PIL import Image

from shotcheck.core.errors import AppError
from shotcheck.services.detection import Detection, DetectionService
from shotcheck.services.develop_source import DevelopSourceService, decode
from shotcheck.services.scanner import PhotoMetadata
from shotcheck.services.segmentation import Point, SegmentationService

logger = logging.getLogger(__name__)
SUBJECT_PROMPT = "person . people . animal . dog . cat . bird . horse . main subject"
SKY_PROMPT = "sky"


@dataclass(frozen=True)
class Selection:
    asset: str
    width: int
    height: int
    coverage: float
    detections: list[Detection]


class MaskAssets:
    """Content-addressed 8-bit grayscale PNG masks."""

    def __init__(self, directory: Path):
        self.directory = directory
        self.directory.mkdir(parents=True, exist_ok=True)

    def save(self, mask: NDArray[np.uint8]) -> str:
        buffer = io.BytesIO()
        Image.fromarray(mask, "L").save(buffer, "PNG", optimize=True)
        data = buffer.getvalue()
        asset = hashlib.sha256(data).hexdigest()[:24]
        target = self.path(asset)
        if not target.exists():
            temporary = target.with_suffix(".tmp")
            temporary.write_bytes(data)
            temporary.replace(target)
        return asset

    def path(self, asset: str) -> Path:
        if not (len(asset) == 24 and all(c in "0123456789abcdef" for c in asset)):
            raise AppError("Unknown mask.", 404)
        return self.directory / f"{asset}.png"


class MaskingService:
    def __init__(
        self,
        develop: DevelopSourceService,
        assets: MaskAssets,
        segmenter: SegmentationService | None,
        detector: DetectionService | None,
    ):
        self.develop, self.assets = develop, assets
        self.segmenter, self.detector = segmenter, detector
        self._images: OrderedDict[str, NDArray[np.uint8]] = OrderedDict()

    def _image(self, library_id: str, source: PhotoMetadata) -> NDArray[np.uint8]:
        """The proxy rendered neutrally to 8-bit sRGB (what the models see)."""
        key = f"{library_id}:{source.path}:{source.modified_at}"
        if key not in self._images:
            linear = np.clip(
                decode(self.develop.payload(library_id, source, "proxy")).astype(np.float32), 0, 1
            )
            encoded = np.where(
                linear <= 0.0031308, linear * 12.92, 1.055 * np.power(linear, 1 / 2.4) - 0.055
            )
            self._images[key] = np.clip(np.rint(encoded * 255), 0, 255).astype(np.uint8)
            while len(self._images) > 2:
                self._images.popitem(last=False)
        return self._images[key]

    def _require(self, model: object, what: str) -> None:
        if model is None:
            raise AppError(
                f"The {what} model is not installed. Run npm run fetch:editing-models.", 503
            )

    def _finish(self, mask: NDArray[np.bool_], detections: list[Detection]) -> Selection:
        coverage = float(mask.mean())
        if coverage == 0:
            raise AppError("Nothing was selected. Try another point, box, or description.", 422)
        asset = self.assets.save((mask * 255).astype(np.uint8))
        return Selection(asset, mask.shape[1], mask.shape[0], coverage, detections)

    def segment(
        self,
        library_id: str,
        source: PhotoMetadata,
        points: list[Point],
        box: tuple[float, float, float, float] | None,
    ) -> Selection:
        """Points and box in source-normalised coordinates (0..1)."""
        self._require(self.segmenter, "selection")
        image = self._image(library_id, source)
        height, width = image.shape[:2]
        scaled = [Point(p.x * width, p.y * height, p.include) for p in points]
        pixel_box = (
            None
            if box is None
            else (box[0] * width, box[1] * height, box[2] * width, box[3] * height)
        )
        assert self.segmenter is not None
        return self._finish(self.segmenter.segment(image, scaled or None, pixel_box).mask, [])

    def describe(
        self, library_id: str, source: PhotoMetadata, text: str, threshold: float = 0.3
    ) -> Selection:
        self._require(self.detector, "description")
        self._require(self.segmenter, "selection")
        assert self.detector is not None and self.segmenter is not None
        image = self._image(library_id, source)
        detections = self.detector.detect(image, text, threshold)
        if not detections:
            raise AppError(f"Nothing matching “{text}” was found in this photo.", 422)
        mask = np.zeros(image.shape[:2], dtype=bool)
        for detection in detections:
            mask |= self.segmenter.segment(image, None, detection.box).mask
        logger.info(
            "Selected %r: %d region(s), %.1f%% of the photo",
            text,
            len(detections),
            mask.mean() * 100,
        )
        return self._finish(mask, detections)
