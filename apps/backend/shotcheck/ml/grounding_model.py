"""Grounding DINO tiny: open-vocabulary detection from text (IDEA-Research, Apache 2.0)."""

import logging
import threading
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np
from numpy.typing import NDArray

from shotcheck.ml.devices import select_device
from shotcheck.services.detection import Detection

logger = logging.getLogger(__name__)


class GroundingDinoDetector:
    model_name = "grounding-dino-tiny"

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
            from transformers import AutoModelForZeroShotObjectDetection, AutoProcessor
            from transformers.utils import logging as hf_logging

            hf_logging.set_verbosity_error()
            started = perf_counter()
            self.device = select_device(self.requested_device)
            self._processor = AutoProcessor.from_pretrained(self.directory, local_files_only=True)
            model: Any = AutoModelForZeroShotObjectDetection.from_pretrained(
                self.directory, local_files_only=True
            )
            self._model = model.to(self.device).eval()
            logger.info(
                "Grounding DINO loaded on %s in %.2fs", self.device, perf_counter() - started
            )

    def detect(
        self, image: NDArray[np.uint8], text: str, threshold: float = 0.3
    ) -> list[Detection]:
        with self.lock:
            self.load()
            import torch
            from PIL import Image

            # Grounding DINO expects lower-case phrases separated by periods.
            prompt = " . ".join(p.strip().lower() for p in text.split(".") if p.strip()) + " ."
            inputs = self._processor(
                images=Image.fromarray(image), text=prompt, return_tensors="pt"
            ).to(self.device)
            with torch.inference_mode():
                outputs = self._model(**inputs)
            results = self._processor.post_process_grounded_object_detection(
                outputs,
                inputs.input_ids,
                threshold=threshold,
                text_threshold=threshold,
                target_sizes=[image.shape[:2]],
            )[0]
            labels = results.get("text_labels", results.get("labels", []))
            return [
                Detection(tuple(float(v) for v in box.tolist()), float(score), str(label))  # type: ignore[arg-type]
                for box, score, label in zip(
                    results["boxes"], results["scores"], labels, strict=False
                )
            ]
