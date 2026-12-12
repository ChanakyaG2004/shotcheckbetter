"""LaMa object-removal inpainting (TorchScript big-lama), run locally.

Weights: big-lama.pt as distributed by IOPaint (LaMa, Apache 2.0). The file is
verified against a pinned SHA-256 before loading.
"""

import hashlib
import logging
import threading
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np

from shotcheck.core.errors import AppError
from shotcheck.ml.devices import select_device
from shotcheck.services.retouch import RGB, Mask

logger = logging.getLogger(__name__)
LAMA_SHA256 = "344c77bbcb158f17dd143070d1e789f38a66c04202311ae3a258ef66667a9ea9"


def _pad(array: np.ndarray, multiple: int = 8) -> np.ndarray:
    height, width = array.shape[-2:]
    pad_h, pad_w = (-height) % multiple, (-width) % multiple
    return np.pad(array, ((0, 0), (0, pad_h), (0, pad_w)), mode="symmetric")


class LamaInpainter:
    model_name = "big-lama"
    model_version = LAMA_SHA256[:12]

    def __init__(self, weights: Path, device: str = "auto", verify: bool = True):
        self.weights, self.requested_device, self.verify = weights, device, verify
        self.lock = threading.RLock()
        self._model: Any = None
        self.device = "cpu"

    def load(self) -> None:
        with self.lock:
            if self._model is not None:
                return
            import torch

            if self.verify:
                digest = hashlib.sha256(self.weights.read_bytes()).hexdigest()
                if digest != LAMA_SHA256:
                    raise AppError("The removal model file is damaged. Reinstall ShotCheck.", 503)
            started = perf_counter()
            self.device = select_device(self.requested_device)
            model = torch.jit.load(str(self.weights), map_location="cpu").eval()
            self._model = model.to(self.device)
            logger.info("LaMa loaded on %s in %.2fs", self.device, perf_counter() - started)

    def inpaint(self, image: RGB, mask: Mask) -> RGB:
        with self.lock:
            self.load()
            import torch

            height, width = mask.shape
            pixels = _pad(image.transpose(2, 0, 1).astype(np.float32) / 255)
            holes = _pad(mask[None].astype(np.float32))
            started = perf_counter()
            with torch.inference_mode():
                result = self._model(
                    torch.from_numpy(pixels)[None].to(self.device),
                    torch.from_numpy(holes)[None].to(self.device),
                )
                output = result[0, :, :height, :width].permute(1, 2, 0).float().cpu().numpy()
            logger.info(
                "LaMa filled %dx%d on %s in %.3fs", width, height, self.device,
                perf_counter() - started,
            )
            return np.clip(np.rint(output * 255), 0, 255).astype(np.uint8)
