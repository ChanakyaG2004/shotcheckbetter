import io
import struct
import zlib
from pathlib import Path

import numpy as np
from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image, ImageCms
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app


def read_tiff16(data: bytes) -> tuple[np.ndarray, dict[int, tuple[int, int, int]]]:
    """Minimal reader for the files we write: verifies structure and exact pixel values."""
    assert data[:4] == b"II*\0"
    (ifd,) = struct.unpack_from("<I", data, 4)
    (count,) = struct.unpack_from("<H", data, ifd)
    tags = {}
    for i in range(count):
        tag, kind, n, value = struct.unpack_from("<HHII", data, ifd + 2 + i * 12)
        if kind == 3 and n == 1:
            value &= 0xFFFF
        tags[tag] = (kind, n, value)
    width, height = tags[256][2], tags[257][2]
    offset, length = tags[273][2], tags[279][2]
    raw = np.frombuffer(zlib.decompress(data[offset : offset + length]), dtype="<u2")
    pixels = raw.reshape(height, width, 3).copy()
    assert tags[317][2] == 2  # horizontal predictor: undo it
    pixels = np.cumsum(pixels, axis=1, dtype=np.uint16)
    return pixels, tags


def test_tiff16_round_trips_exact_values_with_icc(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path), FakeEmbeddings())) as client:
        rng = np.random.default_rng(3)
        pixels = rng.integers(0, 65536, (7, 11, 3), dtype=np.uint16)
        response = client.post(
            "/api/export/encode",
            params={"width": 11, "height": 7, "format": "tiff16"},
            content=pixels.astype("<u2").tobytes(),
        )
        assert response.status_code == 200 and response.headers["content-type"] == "image/tiff"
        decoded, tags = read_tiff16(response.content)
        assert np.array_equal(decoded, pixels)
        assert tags[258][1] == 3 and tags[34675][1] > 100  # 3 samples; embedded ICC profile
        bad = client.post(
            "/api/export/encode",
            params={"width": 11, "height": 7, "format": "tiff16"},
            content=b"short",
        )
        assert bad.status_code == 400


def test_jpeg_and_png_embed_srgb_and_camera_metadata(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    exif = Image.Exif()
    exif[0x010F] = "TestCam"  # Make
    exif[0x0112] = 6  # Orientation: rotated
    exif[0x8825] = {2: (52.0, 13.0, 0.0)}  # GPS latitude
    Image.new("RGB", (30, 20), "red").save(folder / "shot.jpg", exif=exif)
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
        rgba = np.zeros((20, 30, 4), dtype=np.uint8)
        rgba[..., 1] = 200
        rgba[..., 3] = 255
        params = {"width": 30, "height": 20, "photo_id": photo_id, "quality": 95}
        jpeg = client.post("/api/export/encode", params=params, content=rgba.tobytes())
        assert jpeg.status_code == 200
        image = Image.open(io.BytesIO(jpeg.content))
        profile = ImageCms.ImageCmsProfile(io.BytesIO(image.info["icc_profile"]))
        assert "sRGB" in ImageCms.getProfileDescription(profile)
        meta = image.getexif()
        assert meta[0x010F] == "TestCam" and meta[0x0112] == 1 and 0x8825 not in meta
        assert abs(image.getpixel((5, 5))[1] - 200) <= 3
        kept = client.post(
            "/api/export/encode", params={**params, "keep_location": True}, content=rgba.tobytes()
        )
        assert 0x8825 in Image.open(io.BytesIO(kept.content)).getexif()
        png = client.post(
            "/api/export/encode", params={**params, "format": "png"}, content=rgba.tobytes()
        )
        decoded = Image.open(io.BytesIO(png.content))
        assert decoded.format == "PNG" and decoded.info.get("icc_profile")
        assert decoded.getpixel((0, 0))[:3] == (0, 200, 0)  # lossless

        primary = client.get(f"/api/photos/{photo_id}/primary-edit").json()
        assert primary["edit_id"] is None and primary["settings"]["basic"]["exposure"] == 0
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        client.put(
            f"/api/edits/{edit['id']}",
            json={
                "settings": {"version": 2, "basic": {"exposure": 1.5}},
                "label": "x",
                "base_revision": 0,
            },
        )
        primary = client.get(f"/api/photos/{photo_id}/primary-edit").json()
        assert primary["edit_id"] == edit["id"] and primary["settings"]["basic"]["exposure"] == 1.5
