import logging
import os
import threading
from collections.abc import Callable, Sequence
from time import perf_counter
from typing import TYPE_CHECKING

import numpy as np
from PIL import Image

from shotcheck.core.config import Settings
from shotcheck.core.errors import AppError
from shotcheck.services.embedding_codec import normalize
from shotcheck.services.embedding_service import Vector

if TYPE_CHECKING:
    from open_clip import CLIP
    from torch import Tensor

logger = logging.getLogger(__name__)


class OpenClipEmbeddingService:
    model_name = "ViT-B-32"
    model_version = "laion2b_s34b_b79k"
    # Cosine-similarity bands for this checkpoint: (strong, possible). Measured on the
    # E2E fixtures: matching captions score ~0.29-0.35, vague related ~0.22, unrelated <0.12.
    match_thresholds = (0.27, 0.20)

    def __init__(self, settings: Settings):
        self.settings = settings
        self.lock = threading.RLock()
        self._model: CLIP | None = None
        self._preprocess: Callable[[Image.Image], Tensor] | None = None
        self._tokenizer: Callable[[list[str]], Tensor] | None = None
        self.requested_device = settings.device
        self.device = "cpu"
        self.status = "not_loaded"
        self.error: str | None = None

    def load(self) -> None:
        with self.lock:
            if self._model is not None:
                return
            self.status, self.error = "loading", None
            started = perf_counter()
            try:
                os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
                import open_clip
                import torch

                requested = self.requested_device
                self.device = (
                    "mps" if requested != "cpu" and torch.backends.mps.is_available() else "cpu"
                )
                cache = self.settings.data_dir / "models"
                cache.mkdir(parents=True, exist_ok=True)
                if self.settings.model_path:
                    pretrained = str(self.settings.model_path)
                else:
                    from huggingface_hub import hf_hub_download

                    revision = "1a25a446712ba5ee05982a381eed697ef9b435cf"
                    cached = (
                        cache
                        / "models--laion--CLIP-ViT-B-32-laion2B-s34B-b79K"
                        / "snapshots"
                        / revision
                        / "open_clip_model.safetensors"
                    )
                    pretrained = (
                        str(cached)
                        if cached.is_file()
                        else hf_hub_download(
                            repo_id="laion/CLIP-ViT-B-32-laion2B-s34B-b79K",
                            filename="open_clip_model.safetensors",
                            revision=revision,
                            cache_dir=str(cache),
                        )
                    )
                model, _, preprocess = open_clip.create_model_and_transforms(
                    self.model_name, pretrained=pretrained, device="cpu", cache_dir=str(cache)
                )
                try:
                    model = model.to(self.device)
                except RuntimeError:
                    logger.warning(
                        "MPS model allocation failed; falling back to CPU", exc_info=True
                    )
                    self.device = "cpu"
                    model = model.to("cpu")
                model.eval()
                self._preprocess = preprocess
                self._tokenizer = open_clip.get_tokenizer(self.model_name)
                self._model = model
                self.status = "ready"
                logger.info("Model loaded on %s in %.2fs", self.device, perf_counter() - started)
            except Exception as exc:
                self.status = "error"
                self.error = (
                    "The search model could not load. "
                    "First use needs internet to download weights. "
                    "Check connectivity and disk space, then reindex. Photos are never uploaded."
                )
                logger.exception("Model load failed")
                raise AppError(self.error, 503) from exc

    def configure_device(self, device: str) -> None:
        """Switch processing device; the model reloads on next use. Vectors are
        device-independent, so no reindex is needed."""
        with self.lock:
            if device == self.requested_device:
                return
            self.requested_device = device
            if self._model is None:
                return
            self._model = self._preprocess = self._tokenizer = None
            self.status, self.error, self.device = "not_loaded", None, "cpu"
            try:
                import torch

                if torch.backends.mps.is_available():
                    torch.mps.empty_cache()
            except Exception:  # Freeing cache is best effort.
                logger.debug("Could not release MPS cache", exc_info=True)
            logger.info("Model unloaded; will reload on %s", device)

    def embed_images(self, images: Sequence[Image.Image]) -> Vector:
        if not images:
            return np.empty((0, 512), dtype=np.float32)
        with self.lock:
            self.load()
            import torch

            assert self._preprocess is not None and self._model is not None
            batch = torch.stack([self._preprocess(image.convert("RGB")) for image in images])
            started = perf_counter()
            try:
                with torch.inference_mode():
                    vectors = self._model.encode_image(batch.to(self.device))
                    result = normalize(vectors.float().cpu().numpy())
            except RuntimeError as exc:
                if self.device == "mps" and "memory" in str(exc).lower():
                    torch.mps.empty_cache()
                    raise AppError(
                        "MPS ran out of memory. Lower SHOTCHECK_BATCH_SIZE "
                        "or use SHOTCHECK_DEVICE=cpu.",
                        503,
                    ) from exc
                raise AppError(
                    "Image inference failed. Try a smaller batch or CPU device.", 503
                ) from exc
            logger.info(
                "Embedded %d images on %s in %.3fs",
                len(images),
                self.device,
                perf_counter() - started,
            )
            return result

    def embed_text(self, query: str) -> Vector:
        with self.lock:
            self.load()
            import torch

            assert self._tokenizer is not None and self._model is not None
            try:
                with torch.inference_mode():
                    vector = self._model.encode_text(self._tokenizer([query]).to(self.device))
                    return normalize(vector.float().cpu().numpy()[0])
            except RuntimeError as exc:
                raise AppError(
                    "Text inference failed. Try using SHOTCHECK_DEVICE=cpu.", 503
                ) from exc
