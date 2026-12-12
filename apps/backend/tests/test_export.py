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


def export(client: TestClient, pixels: np.ndarray, band: int = 3, **options: object) -> bytes:
    """Stream pixels in bands through an export session, as the renderer does."""
    height, width = pixels.shape[:2]
    start = client.post("/api/export/sessions", json={"width": width, "height": height, **options})
    assert start.status_code == 201, start.text
    session = start.json()["id"]
    for y in range(0, height, band):
        rows = min(band, height - y)
        response = client.put(
            f"/api/export/sessions/{session}/rows",
            params={"y": y, "rows": rows},
            content=np.ascontiguousarray(pixels[y : y + rows]).tobytes(),
        )
        assert response.status_code == 204, response.text
    assert client.post(f"/api/export/sessions/{session}/finish").status_code == 200
    file = client.get(f"/api/export/sessions/{session}/file")
    assert file.status_code == 200
    assert client.get(f"/api/export/sessions/{session}/file").status_code == 404  # one download
    return file.content


def test_tiff16_round_trips_exact_values_with_icc(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path), FakeEmbeddings())) as client:
        rng = np.random.default_rng(3)
        pixels = rng.integers(0, 65536, (7, 11, 3), dtype=np.uint16).astype("<u2")
        decoded, tags = read_tiff16(export(client, pixels, format="tiff16"))
        assert np.array_equal(decoded, pixels)
        assert tags[258][1] == 3 and tags[34675][1] > 100  # 3 samples; embedded ICC profile
        assert not any((tmp_path / "exports").iterdir())  # temporary files removed


def test_sessions_validate_rows_and_refuse_incomplete_exports(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path), FakeEmbeddings())) as client:
        session = client.post("/api/export/sessions", json={"width": 4, "height": 4}).json()["id"]
        rows = f"/api/export/sessions/{session}/rows"
        assert client.put(rows, params={"y": 0, "rows": 2}, content=b"short").status_code == 400
        assert client.put(rows, params={"y": 3, "rows": 2}, content=bytes(32)).status_code == 400
        assert client.put(rows, params={"y": 0, "rows": 2}, content=bytes(32)).status_code == 204
        assert client.post(f"/api/export/sessions/{session}/finish").status_code == 409
        assert client.delete(f"/api/export/sessions/{session}").status_code == 204
        assert client.post(f"/api/export/sessions/{session}/finish").status_code == 404
        too_big = client.post(
            "/api/export/sessions", json={"width": 4, "height": 4, "out_width": 8, "out_height": 8}
        )
        assert too_big.status_code == 400


def test_resize_and_16_bit_downscale_keep_tone(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path), FakeEmbeddings())) as client:
        gradient = np.tile(np.linspace(0, 65535, 400, dtype=np.float64), (300, 1))
        pixels = np.stack([gradient] * 3, axis=-1).astype("<u2")
        small, _ = read_tiff16(
            export(client, pixels, band=128, format="tiff16", out_width=100, out_height=75)
        )
        assert small.shape == (75, 100, 3)
        assert abs(int(small[:, 50, 0].mean()) - int(pixels[:, 200, 0].mean())) < 700
        rgba = np.zeros((300, 400, 4), dtype=np.uint8)
        rgba[..., 0] = 180
        rgba[..., 3] = 255
        jpeg = Image.open(io.BytesIO(export(client, rgba, band=100, out_width=200, out_height=150)))
        assert jpeg.size == (200, 150) and abs(jpeg.getpixel((100, 75))[0] - 180) <= 3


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
        image = Image.open(io.BytesIO(export(client, rgba, photo_id=photo_id, quality=95)))
        profile = ImageCms.ImageCmsProfile(io.BytesIO(image.info["icc_profile"]))
        assert "sRGB" in ImageCms.getProfileDescription(profile)
        meta = image.getexif()
        assert meta[0x010F] == "TestCam" and meta[0x0112] == 1 and 0x8825 not in meta
        assert abs(image.getpixel((5, 5))[1] - 200) <= 3
        kept = export(client, rgba, photo_id=photo_id, keep_location=True)
        assert 0x8825 in Image.open(io.BytesIO(kept)).getexif()
        png = Image.open(io.BytesIO(export(client, rgba, photo_id=photo_id, format="png")))
        assert png.format == "PNG" and png.info.get("icc_profile")
        assert png.getpixel((0, 0))[:3] == (0, 200, 0)  # lossless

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


def test_camera_metadata_is_curated_and_always_fits(tmp_path: Path) -> None:
    from shotcheck.services.export_encoder import camera_exif

    exif = Image.Exif()
    exif[0x010F] = "Nikon"
    exif[0x0110] = "Z 6"
    exif[0x8769] = {
        0x829D: 4.0,
        0x8827: 400,
        0xA434: "NIKKOR Z 50mm",
        0x927C: b"x" * 200_000,
        0xA431: "SERIAL123",
    }  # MakerNote (huge) and body serial number
    exif[0x8825] = {2: (52.0, 13.0, 0.0)}
    source = tmp_path / "nikon.png"  # PNG can hold the oversized EXIF a NEF carries
    Image.new("RGB", (8, 8)).save(source, exif=exif)
    data = camera_exif(source, keep_location=False)
    assert data is not None and len(data) < 60_000
    out = Image.Exif()
    out.load(data)
    camera = out.get_ifd(0x8769)
    assert out[0x010F] == "Nikon" and out[0x0110] == "Z 6"
    assert camera[0x8827] == 400 and camera[0xA434] == "NIKKOR Z 50mm"
    assert 0x927C not in camera and 0xA431 not in camera and 0x8825 not in out
    kept = Image.Exif()
    kept.load(camera_exif(source, keep_location=True))
    assert kept.get_ifd(0x8825)
