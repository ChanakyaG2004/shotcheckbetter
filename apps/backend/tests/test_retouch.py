"""Invariant I1: pixels outside the mask and its feather band are byte-identical."""

import numpy as np
import pytest

from shotcheck.services.retouch import (
    RetouchSettings,
    blend_alpha,
    dilate,
    remove_region,
)


class HostileInpainter:
    """Returns random noise for the whole crop, as a worst-case model would."""

    model_name, model_version = "hostile", "1"

    def __init__(self, seed: int = 0) -> None:
        self.rng = np.random.default_rng(seed)
        self.calls: list[tuple[tuple[int, ...], int]] = []

    def inpaint(self, image: np.ndarray, mask: np.ndarray) -> np.ndarray:
        self.calls.append((image.shape, int(mask.sum())))
        return self.rng.integers(0, 256, image.shape, dtype=np.uint8)


def photo(height: int = 300, width: int = 400, seed: int = 1) -> np.ndarray:
    return np.random.default_rng(seed).integers(0, 256, (height, width, 3), dtype=np.uint8)


def pole_mask(height: int = 300, width: int = 400) -> np.ndarray:
    mask = np.zeros((height, width), dtype=bool)
    mask[20:280, 190:200] = True  # a thin vertical "pole"
    return mask


@pytest.mark.parametrize(
    "settings",
    [
        RetouchSettings(),
        RetouchSettings(grow_px=0, feather_px=0),
        RetouchSettings(grow_px=6, feather_px=10, context_px=8, context_ratio=0),
        RetouchSettings(max_model_side=64),  # downscaled model path
    ],
)
def test_pixels_outside_mask_and_band_are_byte_identical(settings: RetouchSettings) -> None:
    image, mask = photo(), pole_mask()
    original = image.copy()
    result = remove_region(image, mask, HostileInpainter(), settings)

    assert np.array_equal(image, original), "input must not be modified in place"
    outside = ~result.changed
    assert np.array_equal(result.image[outside], original[outside])
    # The band is bounded: nothing beyond grow + feather pixels from the mask changed.
    limit = dilate(mask, settings.grow_px + settings.feather_px)
    assert not (result.changed & ~limit).any()
    # The masked area itself really was replaced.
    assert (result.image[mask] != original[mask]).any()


def test_mask_touching_image_edges_and_irregular_shapes() -> None:
    image = photo(120, 160, seed=3)
    mask = np.zeros((120, 160), dtype=bool)
    mask[0:15, 0:40] = True  # corner
    mask[100:120, 150:160] = True  # opposite corner
    mask[60, 10:150] = True  # one-pixel wire across the frame
    result = remove_region(image, mask, HostileInpainter(seed=5))
    outside = ~result.changed
    assert np.array_equal(result.image[outside], image[outside])


def test_people_next_to_the_pole_are_untouched() -> None:
    image, mask = photo(), pole_mask()
    person = np.zeros_like(mask)
    person[100:280, 215:260] = True  # 15 px right of the pole, beyond grow + feather
    result = remove_region(image, mask, HostileInpainter(), RetouchSettings())
    assert np.array_equal(result.image[person], image[person])


def test_model_sees_cropped_context_not_the_whole_photo() -> None:
    inpainter = HostileInpainter()
    image = photo(1000, 1500)
    mask = np.zeros((1000, 1500), dtype=bool)
    mask[400:450, 700:720] = True
    result = remove_region(image, mask, inpainter, RetouchSettings(context_px=50))
    (shape, _masked), = inpainter.calls
    top, left, bottom, right = result.crop
    assert shape[:2] == (bottom - top, right - left)
    assert shape[0] < 1000 and shape[1] < 1500


def test_blend_alpha_is_one_inside_and_falls_to_zero() -> None:
    core = np.zeros((9, 9), dtype=bool)
    core[4, 4] = True
    alpha = blend_alpha(core, 3)
    assert alpha[4, 4] == 1
    assert 0 < alpha[4, 7] < alpha[4, 6] < alpha[4, 5] < 1
    assert alpha[4, 8] == 0 and alpha[0, 0] == 0


def test_rejects_invalid_inputs() -> None:
    image = photo(20, 20)
    with pytest.raises(ValueError, match="empty"):
        remove_region(image, np.zeros((20, 20), dtype=bool), HostileInpainter())
    with pytest.raises(ValueError, match="size"):
        remove_region(image, np.ones((10, 10), dtype=bool), HostileInpainter())

    class WrongSize(HostileInpainter):
        def inpaint(self, image: np.ndarray, mask: np.ndarray) -> np.ndarray:
            return image[:-1]

    with pytest.raises(ValueError, match="wrong size"):
        remove_region(image, np.ones((20, 20), dtype=bool), WrongSize())


def test_protected_pixels_never_change_even_when_touching_the_object() -> None:
    image, mask = photo(), pole_mask()
    person = np.zeros_like(mask)
    person[100:280, 195:240] = True  # overlaps the pole's right edge
    result = remove_region(image, mask, HostileInpainter(), RetouchSettings(), protect=person)
    assert np.array_equal(result.image[person], image[person])
    assert not (result.changed & person).any()
    outside = ~result.changed
    assert np.array_equal(result.image[outside], image[outside])
    with pytest.raises(ValueError, match="empty"):
        remove_region(image, mask, HostileInpainter(), protect=np.ones_like(mask))
