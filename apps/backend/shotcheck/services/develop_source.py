"""Scene-linear source pixels for the GPU develop pipeline.

Working space: linear light, Rec.709/sRGB primaries, D65, extended range (values may
be negative or above 1), stored as float16. Display-referred files (JPEG/PNG/WebP/HEIC)
are linearised exactly, so default settings reproduce the original. RAW files are
decoded by LibRaw to 16-bit linear ProPhoto (no gamut clipping), converted to the
working space, and given a baseline exposure similar to LibRaw's auto-brightness.

Wire format (``application/octet-stream``):
``b"SCF1"`` + uint32 width + uint32 height + width*height*3 float16, little-endian.
"""

import hashlib
import logging
import os
import struct
import tempfile
from pathlib import Path
from time import perf_counter
from typing import Literal

import numpy as np
from numpy.typing import NDArray
from PIL import Image, ImageOps
from sqlalchemy import select

from shotcheck.core.config import Settings
from shotcheck.db.database import Database
from shotcheck.db.models import Photo
from shotcheck.services.image_loader import ImageDecodeError, open_photo
from shotcheck.services.scanner import RAW_EXTENSIONS, PhotoMetadata

logger = logging.getLogger(__name__)
MAGIC = b"SCF1"
CACHE_VERSION = 1
PROXY_LONG_EDGE = 2048
Size = Literal["proxy", "full"]

# Linear ProPhoto (ROMM, D50) -> linear sRGB/Rec.709 (D65), Bradford adaptation.
PROPHOTO_TO_SRGB = np.array(
    [
        [2.0341926, -0.7274198, -0.3067728],
        [-0.2288548, 1.2317267, -0.0028719],
        [-0.0085563, -0.1532727, 1.1618290],
    ],
    dtype=np.float32,
)
REC709_LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)


def srgb_to_linear(encoded: NDArray[np.float32]) -> NDArray[np.float32]:
    return np.where(encoded <= 0.04045, encoded / 12.92, ((encoded + 0.055) / 1.055) ** 2.4).astype(
        np.float32
    )


def linear_to_srgb8(linear: NDArray[np.floating]) -> NDArray[np.uint8]:
    """Scene-linear (clipped to 0..1) → 8-bit sRGB, the neutral rendering the models see."""
    clipped = np.clip(np.asarray(linear, dtype=np.float32), 0, 1)
    encoded = np.where(
        clipped <= 0.0031308, clipped * 12.92, 1.055 * np.power(clipped, 1 / 2.4) - 0.055
    )
    return np.clip(np.rint(encoded * 255), 0, 255).astype(np.uint8)


def _decode_raw(path: Path) -> NDArray[np.float32]:
    import rawpy

    with rawpy.imread(str(path)) as raw:
        rendered = raw.postprocess(
            gamma=(1, 1),
            no_auto_bright=True,
            output_bps=16,
            use_camera_wb=True,
            output_color=rawpy.ColorSpace.ProPhoto,
        )
    linear = np.asarray(rendered, dtype=np.float32) / 65535
    linear = linear @ PROPHOTO_TO_SRGB.T
    # Baseline exposure: put the 99th percentile of luminance at 1.0, like LibRaw's
    # auto-brightness. Values above stay above 1, preserving highlight headroom.
    luminance = linear @ REC709_LUMA
    reference = float(np.percentile(luminance, 99))
    gain = np.float32(1 / reference if reference > 1e-4 else 1.0)
    return (linear * gain).astype(np.float32)


def decode_linear(path: Path) -> NDArray[np.float32]:
    """Full-resolution H x W x 3 float32 in the working space, orientation applied."""
    if path.suffix.lower() in RAW_EXTENSIONS:
        try:
            return _decode_raw(path)
        except Exception as exc:  # rawpy raises decoder-specific types
            raise ImageDecodeError(f"RAW decoder failed for {path.name}: {exc}") from exc
    with open_photo(path) as image:
        oriented = ImageOps.exif_transpose(image).convert("RGB")
        encoded = (np.asarray(oriented, dtype=np.float32) / 255).astype(np.float32)
    return srgb_to_linear(encoded)


def _downscale(linear: NDArray[np.float32], long_edge: int) -> NDArray[np.float32]:
    height, width = linear.shape[:2]
    scale = long_edge / max(height, width)
    if scale >= 1:
        return linear
    size = (max(1, round(width * scale)), max(1, round(height * scale)))
    # Resample each channel in float ("F" mode) so linear values are averaged correctly.
    channels = [
        np.asarray(Image.fromarray(linear[..., c], mode="F").resize(size, Image.Resampling.BOX))
        for c in range(3)
    ]
    return np.stack(channels, axis=-1)


def encode(linear: NDArray[np.float32]) -> bytes:
    height, width = linear.shape[:2]
    half = np.ascontiguousarray(linear, dtype="<f2")
    return MAGIC + struct.pack("<II", width, height) + half.tobytes()


def decode(payload: bytes) -> NDArray[np.float16]:
    if payload[:4] != MAGIC:
        raise ValueError("Not a ShotCheck develop source")
    width, height = struct.unpack("<II", payload[4:12])
    return np.frombuffer(payload, dtype="<f2", offset=12).reshape(height, width, 3)


class DevelopSourceService:
    def __init__(self, settings: Settings):
        self.cache_dir = settings.data_dir / "develop"

    def cache_path(self, library_id: str, source: PhotoMetadata, size: Size) -> Path:
        key = hashlib.sha256(
            f"v{CACHE_VERSION}:{source.path}:{source.file_size}:{source.modified_at}:{size}".encode()
        ).hexdigest()
        return self.cache_dir / library_id / f"{key}.scf"

    def payload(self, library_id: str, source: PhotoMetadata, size: Size) -> bytes:
        cached = self.cache_path(library_id, source, size)
        if size == "proxy" and cached.is_file():
            return cached.read_bytes()
        started = perf_counter()
        linear = decode_linear(source.path)
        if size == "proxy":
            linear = _downscale(linear, PROXY_LONG_EDGE)
        data = encode(linear)
        if size == "proxy":  # full-resolution sources are large and only used for export
            cached.parent.mkdir(parents=True, exist_ok=True)
            descriptor, temp_name = tempfile.mkstemp(dir=cached.parent, suffix=".tmp")
            try:
                with os.fdopen(descriptor, "wb") as output:
                    output.write(data)
                os.replace(temp_name, cached)
            finally:
                Path(temp_name).unlink(missing_ok=True)
        logger.info(
            "Develop source %s (%s) %dx%d in %.2fs",
            source.path.name,
            size,
            linear.shape[1],
            linear.shape[0],
            perf_counter() - started,
        )
        return data

    def cleanup(self, database: Database, library_id: str) -> None:
        """Remove cached sources for photos that changed, were deleted, or left the library."""
        directory = self.cache_dir / library_id
        if not directory.is_dir():
            return
        with database.session() as session:
            keep = {
                self.cache_path(
                    library_id,
                    PhotoMetadata(
                        Path(photo.path),
                        photo.filename,
                        photo.extension,
                        photo.file_size,
                        photo.modified_at,
                    ),
                    "proxy",
                )
                for photo in session.scalars(select(Photo).where(Photo.library_id == library_id))
            }
        for cached in directory.glob("*.scf"):
            if cached not in keep:
                cached.unlink(missing_ok=True)
