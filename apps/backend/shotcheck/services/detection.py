"""Model-neutral contract for finding regions described in words."""

from dataclasses import dataclass
from typing import Protocol

import numpy as np
from numpy.typing import NDArray


@dataclass(frozen=True)
class Detection:
    box: tuple[float, float, float, float]  # pixels: x0, y0, x1, y1
    score: float
    label: str


class DetectionService(Protocol):
    model_name: str

    def detect(
        self, image: NDArray[np.uint8], text: str, threshold: float = 0.3
    ) -> list[Detection]: ...
