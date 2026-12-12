import os
import sys
import time
import types
from pathlib import Path

import numpy as np
from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.services.develop_source import (
    PROPHOTO_TO_SRGB,
    PROXY_LONG_EDGE,
    decode,
    decode_linear,
    srgb_to_linear,
)


def library_photo(tmp_path: Path, client: TestClient, name: str, image: Image.Image,
                  **save: object) -> tuple[str, Path]:
    folder = tmp_path / "photos"
    folder.mkdir(exist_ok=True)
    image.save(folder / name, **save)
    library_id = add_library(client, folder)
    reindex(client, library_id)
    photos = client.get(f"/api/libraries/{library_id}/photos").json()["items"]
    return next(p["id"] for p in photos if p["filename"] == name), folder / name


def test_srgb_linearisation_round_trips_known_values() -> None:
    encoded = np.array([0, 0.04045, 0.5, 1], dtype=np.float32)
    linear = srgb_to_linear(encoded)
    assert np.allclose(linear, [0, 0.04045 / 12.92, 0.21404, 1], atol=1e-4)
    # White maps to white through the ProPhoto -> sRGB matrix (rows sum to 1).
    assert np.allclose(PROPHOTO_TO_SRGB.sum(axis=1), 1, atol=1e-3)


def test_display_photo_source_is_exact_linear_and_oriented(tmp_path: Path) -> None:
    image = Image.new("RGB", (40, 20), (128, 64, 255))
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90° clockwise on display
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        photo_id, path = library_photo(tmp_path, client, "photo.png", image, exif=exif)
        response = client.get(f"/api/photos/{photo_id}/develop-source")
        assert response.status_code == 200
        pixels = decode(response.content)
        assert pixels.shape == (40, 20, 3)  # orientation applied: portrait
        expected = srgb_to_linear(np.array([128, 64, 255], dtype=np.float32) / 255)
        assert np.allclose(pixels[0, 0].astype(np.float32), expected, atol=2e-3)

        # Changed on disk without reindexing: refuse rather than edit stale data.
        time.sleep(0.01)
        Image.new("RGB", (40, 20), "blue").save(path)
        os.utime(path)
        assert client.get(f"/api/photos/{photo_id}/develop-source").status_code == 409


def test_proxy_is_downscaled_cached_and_full_is_full_size(tmp_path: Path) -> None:
    big = Image.new("RGB", (4000, 1000), (200, 100, 50))
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        photo_id, _ = library_photo(tmp_path, client, "wide.png", big)
        proxy = decode(client.get(f"/api/photos/{photo_id}/develop-source").content)
        assert proxy.shape == (PROXY_LONG_EDGE // 4, PROXY_LONG_EDGE, 3)
        cached = list((tmp_path / "state" / "develop").rglob("*.scf"))
        assert len(cached) == 1
        full = decode(client.get(f"/api/photos/{photo_id}/develop-source?size=full").content)
        assert full.shape == (1000, 4000, 3)
        assert np.allclose(proxy.astype(np.float64).mean(axis=(0, 1)),
                           full.astype(np.float64).mean(axis=(0, 1)), atol=2e-3)
        library_id = client.get("/api/libraries").json()[0]["id"]
        client.delete(f"/api/libraries/{library_id}")
        assert not list((tmp_path / "state" / "develop").rglob("*.scf"))


def test_raw_source_is_linear_with_headroom(tmp_path: Path, monkeypatch) -> None:
    calls: dict = {}

    class FakeRaw:
        def __enter__(self):  # type: ignore[no-untyped-def]
            return self

        def __exit__(self, *_args):  # type: ignore[no-untyped-def]
            return False

        def postprocess(self, **kwargs):  # type: ignore[no-untyped-def]
            calls.update(kwargs)
            ramp = np.linspace(0, 65535, 100 * 3).reshape(10, 10, 3)
            return ramp.astype(np.uint16)

    monkeypatch.setitem(sys.modules, "rawpy", types.SimpleNamespace(
        ColorSpace=types.SimpleNamespace(ProPhoto="ProPhoto"), imread=lambda _p: FakeRaw()))
    source = tmp_path / "camera.NEF"
    source.write_bytes(b"raw")
    linear = decode_linear(source)
    assert calls["gamma"] == (1, 1) and calls["output_bps"] == 16
    assert calls["output_color"] == "ProPhoto" and calls["no_auto_bright"] is True
    luminance = linear @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    assert np.isclose(np.percentile(luminance, 99), 1, atol=1e-3)
    assert linear.max() > 1  # highlight headroom kept, not clipped


def test_originals_cannot_be_targeted_for_export(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        _, path = library_photo(tmp_path, client, "keep.png", Image.new("RGB", (8, 8)))

        def check(target: Path | str) -> bool:
            return client.post("/api/originals/check", json={"path": str(target)}).json()[
                "is_original"]

        link = tmp_path / "alias.png"
        os.link(path, link)
        assert check(path)
        assert check(link)  # hard link to the original
        assert check(path.parent / "KEEP.png") == (path.parent / "KEEP.png").exists()
        assert not check(path.parent / "keep-edit.jpg")
        assert not check(tmp_path / "elsewhere.jpg")
