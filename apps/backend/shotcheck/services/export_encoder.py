"""Encode rendered pixels into delivery files with colour profile and metadata.

The renderer produces display-referred sRGB pixels (8-bit RGBA, or 16-bit RGB for TIFF).
Every file embeds an sRGB ICC profile. Camera metadata is copied from the original where
Pillow can read it; orientation is reset (pixels are already upright) and GPS location is
removed unless the user keeps it.
"""

import io
import logging
import struct
import zlib
from pathlib import Path
from typing import Literal

import numpy as np
from PIL import Image, ImageCms

logger = logging.getLogger(__name__)
Format = Literal["jpeg", "png", "tiff16"]
ORIENTATION, GPS_IFD, EXIF_IFD, SOFTWARE = 0x0112, 0x8825, 0x8769, 0x0131


def srgb_profile() -> bytes:
    return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


def camera_exif(original: Path, keep_location: bool) -> bytes | None:
    """EXIF from the original (JPEG/HEIC/PNG/TIFF and TIFF-based RAW when readable)."""
    try:
        with Image.open(original) as image:
            exif = image.getexif()
            exif.get_ifd(EXIF_IFD)  # load the camera sub-IFD so it is written back out
            if not keep_location and GPS_IFD in exif:
                del exif[GPS_IFD]
    except Exception:  # unreadable container (most RAW formats): export without EXIF
        return None
    if not len(exif):
        return None
    exif[ORIENTATION] = 1
    exif[SOFTWARE] = "ShotCheck"
    return exif.tobytes()


def _tiff16(pixels: np.ndarray, icc: bytes) -> bytes:
    """Baseline TIFF, RGB 16 bits per sample, Adobe Deflate, single strip, sRGB ICC."""
    height, width = pixels.shape[:2]
    # Horizontal differencing (predictor 2) makes Deflate far more effective on photos.
    data = np.ascontiguousarray(pixels, dtype="<u2")
    predicted = data.copy()
    predicted[:, 1:] = data[:, 1:] - data[:, :-1]
    strip = zlib.compress(predicted.tobytes(), 6)
    entries: list[tuple[int, int, int, int | bytes]] = []  # tag, type, count, value
    short, long_, ascii_, undefined = 3, 4, 2, 7
    entries += [
        (256, long_, 1, width), (257, long_, 1, height), (258, short, 3, b"BITS"),
        (259, short, 1, 8), (262, short, 1, 2), (273, long_, 1, 0), (277, short, 1, 3),
        (278, long_, 1, height), (279, long_, 1, len(strip)), (284, short, 1, 1),
        (305, ascii_, 10, b"ShotCheck\0"), (317, short, 1, 2), (34675, undefined, len(icc), icc),
    ]
    header_size, ifd_size = 8, 2 + len(entries) * 12 + 4
    extra = bytearray()
    extra_offset = header_size + ifd_size
    values: dict[int, int] = {}
    for tag, _kind, _count, value in entries:
        payload = struct.pack("<HHH", 16, 16, 16) if value == b"BITS" else value
        if isinstance(payload, bytes) and len(payload) > 4:
            values[tag] = extra_offset + len(extra)
            extra += payload + (b"\0" if len(payload) % 2 else b"")
    strip_offset = extra_offset + len(extra)
    out = io.BytesIO()
    out.write(b"II*\0" + struct.pack("<I", header_size))
    out.write(struct.pack("<H", len(entries)))
    for tag, kind, count, value in entries:
        if tag == 273:
            value = strip_offset
        if tag in values:
            out.write(struct.pack("<HHII", tag, kind, count, values[tag]))
        elif isinstance(value, bytes):
            out.write(struct.pack("<HHI", tag, kind, count) + value.ljust(4, b"\0"))
        elif kind == short:
            out.write(struct.pack("<HHIHH", tag, kind, count, value, 0))
        else:
            out.write(struct.pack("<HHII", tag, kind, count, value))
    out.write(struct.pack("<I", 0))
    out.write(extra)
    out.write(strip)
    return out.getvalue()


def encode(payload: bytes, width: int, height: int, fmt: Format, quality: int,
           original: Path | None, keep_location: bool) -> bytes:
    icc = srgb_profile()
    if fmt == "tiff16":
        expected = width * height * 6
        if len(payload) != expected:
            raise ValueError(f"Expected {expected} bytes of 16-bit RGB, got {len(payload)}.")
        pixels = np.frombuffer(payload, dtype="<u2").reshape(height, width, 3)
        return _tiff16(pixels, icc)
    expected = width * height * 4
    if len(payload) != expected:
        raise ValueError(f"Expected {expected} bytes of RGBA, got {len(payload)}.")
    image = Image.frombuffer("RGBA", (width, height), payload, "raw", "RGBA", 0, 1).convert("RGB")
    exif = camera_exif(original, keep_location) if original else None
    out = io.BytesIO()
    options: dict[str, object] = {"icc_profile": icc}
    if exif:
        options["exif"] = exif
    if fmt == "jpeg":
        # 4:4:4 chroma at high quality keeps fine colour edges; progressive for delivery.
        image.save(out, "JPEG", quality=quality, subsampling=0 if quality >= 90 else 2,
                   optimize=True, progressive=True, **options)
    else:
        image.save(out, "PNG", optimize=False, compress_level=6, **options)
    return out.getvalue()
