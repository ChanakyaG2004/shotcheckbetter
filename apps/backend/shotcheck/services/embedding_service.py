from collections.abc import Sequence
from typing import Protocol

import numpy as np
from numpy.typing import NDArray
from PIL import Image

Vector = NDArray[np.float32]


class EmbeddingService(Protocol):
    """Model-neutral contract. Rows and text vectors are finite, unit-length float32."""

    model_name: str
    model_version: str

    def embed_images(self, images: Sequence[Image.Image]) -> Vector: ...
    def embed_text(self, query: str) -> Vector: ...
