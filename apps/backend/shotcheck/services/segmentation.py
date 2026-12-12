"""Model-neutral contract for turning user prompts (clicks, boxes) into object masks."""

from dataclasses import dataclass
from typing import Protocol

import numpy as np
from numpy.typing import NDArray


@dataclass(frozen=True)
class Point:
    x: float
    y: float
    include: bool = True  # False marks a point that must NOT be part of the object


@dataclass(frozen=True)
class Segment:
    mask: NDArray[np.bool_]  # H x W, same size as the image
    score: float  # model's predicted mask quality, 0..1


class SegmentationService(Protocol):
    model_name: str
    model_version: str

    def segment(
        self,
        image: NDArray[np.uint8],
        points: list[Point] | None = None,
        box: tuple[float, float, float, float] | None = None,
    ) -> Segment: ...
