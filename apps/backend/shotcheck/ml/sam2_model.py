"""SAM 2.1 click/box segmentation via Hugging Face transformers (Meta weights, Apache 2.0)."""

import logging
import threading
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np
from numpy.typing import NDArray

from shotcheck.ml.devices import select_device
from shotcheck.services.segmentation import Point, Segment

logger = logging.getLogger(__name__)


class Sam2Segmenter:
    model_name = "sam2.1-hiera-small"
    model_version = "ee5bba1d82bb"  # Hugging Face revision of facebook/sam2.1-hiera-small

    def __init__(self, directory: Path, device: str = "auto"):
        self.directory, self.requested_device = directory, device
        self.lock = threading.RLock()
        self._model: Any = None
        self._processor: Any = None
        self.device = "cpu"

    def load(self) -> None:
        with self.lock:
            if self._model is not None:
                return
            from transformers import Sam2Model, Sam2Processor
            from transformers.utils import logging as hf_logging

            hf_logging.set_verbosity_error()  # checkpoint is shared with the video model
            started = perf_counter()
            self.device = select_device(self.requested_device)
            self._processor = Sam2Processor.from_pretrained(self.directory, local_files_only=True)
            model: Any = Sam2Model.from_pretrained(self.directory, local_files_only=True)
            self._model = model.to(self.device).eval()
            logger.info("SAM 2 loaded on %s in %.2fs", self.device, perf_counter() - started)

    def segment(
        self,
        image: NDArray[np.uint8],
        points: list[Point] | None = None,
        box: tuple[float, float, float, float] | None = None,
    ) -> Segment:
        if not points and box is None:
            raise ValueError("Give at least one point or a box")
        with self.lock:
            self.load()
            import torch
            from PIL import Image

            prompt: dict[str, Any] = {}
            if points:
                prompt["input_points"] = [[[[float(p.x), float(p.y)] for p in points]]]
                prompt["input_labels"] = [[[1 if p.include else 0 for p in points]]]
            if box is not None:
                prompt["input_boxes"] = [[[float(value) for value in box]]]
            inputs = self._processor(
                images=Image.fromarray(image), return_tensors="pt", **prompt
            ).to(self.device)
            with torch.inference_mode():
                output = self._model(**inputs)
            masks = self._processor.post_process_masks(
                output.pred_masks.cpu(), inputs["original_sizes"]
            )[0][0]  # candidates for the single object: K x H x W
            scores = output.iou_scores.float().cpu().numpy().reshape(-1)
            best = int(np.argmax(scores))
            return Segment(np.asarray(masks[best], dtype=bool), float(scores[best]))
