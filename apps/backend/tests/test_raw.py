import sys
import types
from pathlib import Path

import numpy as np
from PIL import Image

from shotcheck.services.image_loader import open_photo
from shotcheck.services.scanner import RAW_EXTENSIONS, scan_photos


def test_scanner_accepts_common_raw_extensions(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    (folder / "camera.CR3").write_bytes(b"raw fixture")
    (folder / "camera.NEF").write_bytes(b"raw fixture")
    (folder / "notes.txt").write_text("ignored")

    files = scan_photos(str(folder), lambda: False)

    assert {photo.extension for photo in files} == {".cr3", ".nef"}
    assert ".cr3" in RAW_EXTENSIONS


def test_raw_loader_renders_srgb_preview(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "camera.CR3"
    source.write_bytes(b"raw fixture")

    class FakeRaw:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def postprocess(self, **_kwargs):
            return np.zeros((12, 20, 3), dtype=np.uint8)

    fake_rawpy = types.SimpleNamespace(
        ColorSpace=types.SimpleNamespace(sRGB="sRGB"),
        imread=lambda _path: FakeRaw(),
    )
    monkeypatch.setitem(sys.modules, "rawpy", fake_rawpy)

    with open_photo(source) as image:
        assert image.size == (20, 12)
        assert image.mode == "RGB"
        assert image.getpixel((0, 0)) == (0, 0, 0)


def test_standard_loader_remains_pillow_based(tmp_path: Path) -> None:
    source = tmp_path / "photo.png"
    Image.new("RGB", (16, 8), "red").save(source)

    with open_photo(source) as image:
        assert image.size == (16, 8)
        assert image.getpixel((0, 0)) == (255, 0, 0)
