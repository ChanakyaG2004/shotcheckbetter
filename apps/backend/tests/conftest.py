from collections.abc import Sequence

import numpy as np
from PIL import Image

from shotcheck.services.embedding_codec import normalize
from shotcheck.services.embedding_service import Vector


class FakeEmbeddings:
    model_name = "test-rgb"
    model_version = "1"

    def __init__(self) -> None:
        self.batch_lengths: list[int] = []

    def embed_images(self, images: Sequence[Image.Image]) -> Vector:
        self.batch_lengths.append(len(images))
        return normalize(
            np.array(
                [
                    np.asarray(image.resize((1, 1)), dtype=np.float32)[0, 0] + 0.001
                    for image in images
                ],
                dtype=np.float32,
            )
        )

    def embed_text(self, query: str) -> Vector:
        colors = {"red": [1, 0, 0], "green": [0, 1, 0], "blue": [0, 0, 1]}
        return normalize(np.array(colors.get(query, [1, 1, 1]), dtype=np.float32))
