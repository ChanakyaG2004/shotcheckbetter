import os
import sys
import types
from pathlib import Path

import numpy as np
import pytest
from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from test_indexing import wait_for_job

from shotcheck import __version__
from shotcheck.core.config import Settings
from shotcheck.db.models import Photo
from shotcheck.main import create_app


def reindex(client: TestClient, library_id: str) -> dict:
    job = client.post(f"/api/libraries/{library_id}/index").json()
    result = wait_for_job(client, job["job_id"])
    assert result["status"] == "completed", result
    return result


def add_library(client: TestClient, folder: Path) -> str:
    return client.post("/api/libraries", json={"folder_path": str(folder)}).json()["id"]


@pytest.fixture
def fake_rawpy(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeRaw:
        def __enter__(self):  # type: ignore[no-untyped-def]
            return self

        def __exit__(self, *_args):  # type: ignore[no-untyped-def]
            return False

        def postprocess(self, **_kwargs):  # type: ignore[no-untyped-def]
            rendered = np.zeros((300, 400, 3), dtype=np.uint8)
            rendered[..., 0] = 255
            return rendered

    monkeypatch.setitem(
        sys.modules,
        "rawpy",
        types.SimpleNamespace(
            ColorSpace=types.SimpleNamespace(sRGB="sRGB"), imread=lambda _path: FakeRaw()
        ),
    )


def test_raw_preview_and_thumbnail_repair_use_raw_decoder(tmp_path: Path, fake_rawpy) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    (folder / "camera.CR3").write_bytes(b"not readable by Pillow")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        assert reindex(client, library_id)["indexed_files"] == 1
        photo = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]
        # The 1,600-pixel preview is not built during indexing; it must decode RAW on demand.
        assert client.get(photo["preview_url"]).status_code == 200
        with client.app.state.database.session() as session:
            thumbnail = Path(session.scalar(select(Photo.thumbnail_path)))
        thumbnail.unlink()
        result = reindex(client, library_id)
        assert result["skipped_files"] == 1 and thumbnail.is_file()


def test_unreadable_thumbnail_repair_does_not_fail_job(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    source = folder / "photo.png"
    Image.new("RGB", (20, 20), "red").save(source)
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        with client.app.state.database.session() as session:
            Path(session.scalar(select(Photo.thumbnail_path))).unlink()
        # Same size and mtime, unreadable contents: classified unchanged, repair fails.
        stat = source.stat()
        source.write_bytes(b"x" * stat.st_size)
        os.utime(source, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        assert reindex(client, library_id)["skipped_files"] == 1


def test_rename_and_move_reuse_embeddings(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    (folder / "sub").mkdir(parents=True)
    Image.new("RGB", (40, 20), "red").save(folder / "before.png")
    Image.new("RGB", (40, 20), "blue").save(folder / "other.png")
    embeddings = FakeEmbeddings()
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), embeddings)) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        with client.app.state.database.session() as session:
            original_id = session.scalar(select(Photo.id).where(Photo.filename == "before.png"))
        os.rename(folder / "before.png", folder / "sub" / "after.png")
        embeddings.batch_lengths.clear()
        result = reindex(client, library_id)
        assert embeddings.batch_lengths == []
        assert (result["new_files"], result["deleted_files"], result["skipped_files"]) == (0, 0, 2)
        with client.app.state.database.session() as session:
            photo = session.get(Photo, original_id)
            assert photo is not None
            assert photo.filename == "after.png"
            assert Path(photo.thumbnail_path).is_file()
        found = client.post(
            f"/api/libraries/{library_id}/search", json={"query": "red", "limit": 1}
        ).json()
        assert found["results"][0]["filename"] == "after.png"
        assert client.get(found["results"][0]["preview_url"]).status_code == 200


def test_search_cache_tracks_index_changes(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    Image.new("RGB", (20, 20), "red").save(folder / "red.png")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)

        def search(query: str) -> dict:
            return client.post(
                f"/api/libraries/{library_id}/search", json={"query": query, "limit": 5}
            ).json()

        assert search("blue")["searched_photos"] == 1
        Image.new("RGB", (20, 20), "blue").save(folder / "blue.png")
        reindex(client, library_id)
        result = search("blue")
        assert result["searched_photos"] == 2
        assert result["results"][0]["filename"] == "blue.png"
        (folder / "red.png").unlink()
        reindex(client, library_id)
        assert [photo["filename"] for photo in search("red")["results"]] == ["blue.png"]


def test_cursor_pagination_walks_gallery_in_order(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    names = [f"{index:02}.png" for index in range(7)]
    for name in names:
        Image.new("RGB", (10, 10), "red").save(folder / name)
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        seen, cursor = [], None
        while True:
            params = {"limit": 3, **({"cursor": cursor} if cursor else {})}
            page = client.get(f"/api/libraries/{library_id}/photos", params=params).json()
            assert page["total"] == 7
            seen += [photo["filename"] for photo in page["items"]]
            cursor = page["next_cursor"]
            if not cursor:
                break
        assert seen == names
        bad = client.get(f"/api/libraries/{library_id}/photos", params={"cursor": "%%%"})
        assert bad.status_code == 400


def test_health_reports_package_version(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path), FakeEmbeddings())) as client:
        assert client.get("/api/health").json()["version"] == __version__
        assert client.app.version == __version__


def test_job_failures_are_listed_with_readable_reasons(tmp_path: Path, fake_rawpy) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    Image.new("RGB", (10, 10), "red").save(folder / "good.png")
    (folder / "broken.jpg").write_bytes(b"not an image")

    def broken_raw(_path):  # type: ignore[no-untyped-def]
        raise RuntimeError("LibRaw: unsupported file format")

    sys.modules["rawpy"].imread = broken_raw  # type: ignore[attr-defined]
    (folder / "camera.CR3").write_bytes(b"unsupported raw")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        job = client.post(f"/api/libraries/{library_id}/index").json()
        result = wait_for_job(client, job["job_id"])
        assert (result["indexed_files"], result["failed_files"]) == (1, 2)
        failures = client.get(f"/api/index-jobs/{job['job_id']}/failures").json()
        reasons = {failure["filename"]: failure["reason"] for failure in failures}
        assert reasons.keys() == {"broken.jpg", "camera.CR3"}
        assert "damaged" in reasons["broken.jpg"]
        assert "RAW" in reasons["camera.CR3"]
        assert client.get("/api/index-jobs/unknown/failures").status_code == 404


def test_search_results_carry_match_strength_from_model_thresholds(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    for color in ("red", "green"):
        Image.new("RGB", (10, 10), color).save(folder / f"{color}.png")
    embeddings = FakeEmbeddings()
    embeddings.match_thresholds = (0.9, 0.5)  # type: ignore[attr-defined]
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), embeddings)) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        results = client.post(
            f"/api/libraries/{library_id}/search", json={"query": "red"}
        ).json()["results"]
        assert [(photo["filename"], photo["match"]) for photo in results] == [
            ("red.png", "strong"),
            ("green.png", "weak"),
        ]


def test_heic_photos_are_indexed_previewed_and_searchable(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    Image.new("RGB", (800, 600), "red").save(folder / "iphone.HEIC", format="HEIF")
    Image.new("RGB", (40, 20), "blue").save(folder / "other.jpg")
    (folder / "broken.heic").write_bytes(b"not heic")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        job = client.post(f"/api/libraries/{library_id}/index").json()
        result = wait_for_job(client, job["job_id"])
        assert (result["indexed_files"], result["failed_files"]) == (2, 1)
        failures = client.get(f"/api/index-jobs/{job['job_id']}/failures").json()
        assert failures[0]["filename"] == "broken.heic" and "HEIC" in failures[0]["reason"]
        top = client.post(
            f"/api/libraries/{library_id}/search", json={"query": "red", "limit": 1}
        ).json()["results"][0]
        assert top["filename"] == "iphone.HEIC" and (top["width"], top["height"]) == (800, 600)
        assert client.get(top["preview_url"]).status_code == 200


def test_preferences_persist_apply_and_respect_environment(tmp_path: Path, monkeypatch) -> None:
    class DeviceAwareEmbeddings(FakeEmbeddings):
        def __init__(self) -> None:
            super().__init__()
            self.devices: list[str] = []

        def configure_device(self, device: str) -> None:
            self.devices.append(device)

    state = tmp_path / "state"
    embeddings = DeviceAwareEmbeddings()
    with TestClient(create_app(Settings(data_dir=state), embeddings)) as client:
        current = client.get("/api/preferences").json()
        assert (current["device"], current["batch_size"], current["locked"]) == ("auto", 16, [])
        updated = client.put("/api/preferences", json={"device": "cpu", "batch_size": 4})
        assert updated.status_code == 200 and updated.json()["device"] == "cpu"
        assert embeddings.devices[-1] == "cpu"
        assert client.app.state.indexing.batch_size == 4
        bad = client.put("/api/preferences", json={"device": "gpu", "batch_size": 4})
        assert bad.status_code == 422
        too_small = client.put("/api/preferences", json={"device": "cpu", "batch_size": 0})
        assert too_small.status_code == 422
    restarted = DeviceAwareEmbeddings()
    with TestClient(create_app(Settings(data_dir=state), restarted)) as client:
        assert client.get("/api/preferences").json()["batch_size"] == 4
        assert restarted.devices == ["cpu"] and client.app.state.indexing.batch_size == 4
    monkeypatch.setenv("SHOTCHECK_DEVICE", "mps")
    with TestClient(create_app(Settings(data_dir=state), DeviceAwareEmbeddings())) as client:
        current = client.get("/api/preferences").json()
        assert current["device"] == "mps" and current["locked"] == ["device"]
        locked = client.put("/api/preferences", json={"device": "cpu", "batch_size": 8})
        assert locked.status_code == 409 and "SHOTCHECK_DEVICE" in locked.json()["detail"]
        allowed = client.put("/api/preferences", json={"device": "mps", "batch_size": 8})
        assert allowed.status_code == 200


def test_library_can_be_renamed(tmp_path: Path) -> None:
    folder = tmp_path / "Shoot 2026-06"
    folder.mkdir()
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        renamed = client.patch(f"/api/libraries/{library_id}", json={"name": "  Smith wedding  "})
        assert renamed.status_code == 200 and renamed.json()["name"] == "Smith wedding"
        assert client.get(f"/api/libraries/{library_id}").json()["name"] == "Smith wedding"
        assert client.patch(f"/api/libraries/{library_id}", json={"name": "   "}).status_code == 422
        assert client.patch("/api/libraries/missing", json={"name": "x"}).status_code == 404
