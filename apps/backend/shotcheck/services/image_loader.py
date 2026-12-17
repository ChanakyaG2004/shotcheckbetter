"""Load supported photo formats into RGB images for indexing.

RAW files are decoded only for processing. The original path remains in the
photo record so users can always open the source file in Finder/Explorer.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import numpy as np
from PIL import Image
from pillow_heif import register_heif_opener

from shotcheck.services.scanner import RAW_EXTENSIONS

# Teach Pillow to read HEIC/HEIF so every code path using open_photo handles it.
register_heif_opener()


class ImageDecodeError(OSError):
    """Raised when a supported photo cannot be decoded."""


@contextmanager
def open_photo(path: Path) -> Iterator[Image.Image]:
    """Yield a Pillow image for a standard/HEIC image or a rendered RAW preview."""

    if path.suffix.lower() not in RAW_EXTENSIONS:
        try:
            with Image.open(path) as image:
                yield image
        except (OSError, ValueError) as exc:
            raise ImageDecodeError(str(exc)) from exc
        return

    try:
        import rawpy

        with rawpy.imread(str(path)) as raw:
            # A small 8-bit sRGB render is sufficient for thumbnails and CLIP,
            # while keeping memory and indexing time predictable.
            rendered = raw.postprocess(
                use_camera_wb=True,
                no_auto_bright=True,
                output_bps=8,
                output_color=rawpy.ColorSpace.sRGB,
            )
        decoded = Image.fromarray(np.asarray(rendered, dtype=np.uint8), mode="RGB")
        try:
            yield decoded
        finally:
            decoded.close()
    except ImageDecodeError:
        raise
    except Exception as exc:  # rawpy exposes decoder-specific exception types.
        raise ImageDecodeError(f"RAW decoder failed for {path.name}: {exc}") from exc
