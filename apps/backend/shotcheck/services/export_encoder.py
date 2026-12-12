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


# Standard photographic fields carried into exports. Proprietary MakerNotes and embedded
# previews are dropped (a Nikon NEF carries ~200 KB; JPEG EXIF must fit in 64 KB), and
# serial numbers are left out deliberately.
IFD0_FIELDS = (0x010F, 0x0110, 0x0132, 0x013B, 0x8298)  # Make, Model, DateTime, Artist, Copyright
EXIF_FIELDS = (
    0x829A, 0x829D, 0x8822, 0x8827, 0x8832,  # exposure time, f-number, program, ISO, sensitivity
    0x9003, 0x9004, 0x9010, 0x9011, 0x9012,  # original/digitised times and their offsets
    0x9201, 0x9202, 0x9204, 0x9205, 0x9207, 0x9209, 0x920A,  # shutter, aperture, bias, metering...
    0x9290, 0x9291, 0x9292,  # sub-second times
    0xA402, 0xA403, 0xA405, 0xA406,  # exposure mode, white balance, 35 mm focal length, scene
    0xA432, 0xA433, 0xA434,  # lens specification, make, model
)
MAX_EXIF_BYTES = 60_000


def camera_exif(original: Path, keep_location: bool) -> bytes | None:
    """Curated camera metadata from the original (JPEG/HEIC/PNG/TIFF and TIFF-based RAW such
    as NEF or DNG, when Pillow can read them)."""
    try:
        with Image.open(original) as image:
            source = image.getexif()
            source_exif = source.get_ifd(EXIF_IFD)
            source_gps = source.get_ifd(GPS_IFD) if keep_location else {}
    except Exception:  # unreadable container (e.g. ARW, CR3): export without camera metadata
        return None
    exif = Image.Exif()
    for tag in IFD0_FIELDS:
        if tag in source:
            exif[tag] = source[tag]
    camera = {tag: source_exif[tag] for tag in EXIF_FIELDS if tag in source_exif}
    if camera:
        exif[EXIF_IFD] = camera
    if source_gps:
        exif[GPS_IFD] = dict(source_gps)
    if not camera and not any(tag in exif for tag in IFD0_FIELDS):
        return None
    exif[ORIENTATION] = 1  # pixels are already upright
    exif[SOFTWARE] = "ShotCheck"
    try:
        data = exif.tobytes()
    except Exception:  # a malformed value in the original: keep the export, skip metadata
        logger.warning("Could not serialise camera metadata from %s", original.name, exc_info=True)
        return None
    if len(data) > MAX_EXIF_BYTES:
        logger.warning("Camera metadata from %s too large (%d bytes); omitted",
                       original.name, len(data))
        return None
    return data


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


def resize(pixels: np.ndarray, width: int, height: int) -> np.ndarray:
    """High-quality downscale (Lanczos). 16-bit data is resampled per channel in float."""
    if (pixels.shape[1], pixels.shape[0]) == (width, height):
        return pixels
    if pixels.dtype == np.uint8:
        image = Image.fromarray(np.ascontiguousarray(pixels[..., :3]), "RGB")
        return np.asarray(image.resize((width, height), Image.Resampling.LANCZOS, reducing_gap=3.0))
    channels = []
    for c in range(3):
        plane = Image.fromarray(np.ascontiguousarray(pixels[..., c], dtype=np.float32), "F")
        channels.append(np.asarray(plane.resize((width, height), Image.Resampling.LANCZOS)))
    return np.clip(np.rint(np.stack(channels, axis=-1)), 0, 65535).astype(np.uint16)


def encode_array(pixels: np.ndarray, fmt: Format, quality: int, original: Path | None,
                 keep_location: bool) -> bytes:
    """pixels: H x W x 3 (or 4, alpha ignored); uint8 for JPEG/PNG, uint16 for TIFF."""
    icc = srgb_profile()
    if fmt == "tiff16":
        if pixels.dtype != np.uint16:
            raise ValueError("16-bit TIFF needs 16-bit pixels.")
        return _tiff16(np.ascontiguousarray(pixels[..., :3]), icc)
    if pixels.dtype != np.uint8:
        raise ValueError("JPEG and PNG need 8-bit pixels.")
    image = Image.fromarray(np.ascontiguousarray(pixels[..., :3]), "RGB")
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
