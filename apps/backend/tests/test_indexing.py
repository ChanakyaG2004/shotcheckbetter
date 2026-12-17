import time
from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.services.scanner import scan_photos


def wait_for_job(client: TestClient, job_id: str) -> dict:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        job = client.get(f"/api/index-jobs/{job_id}").json()
        if job["status"] in ("completed", "failed", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("Indexing did not finish")


def test_scanning_and_corrupt_images(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    (folder / "nested").mkdir(parents=True)
    Image.new("RGB", (40, 20), "red").save(folder / "ONE.JPG")
    Image.new("RGB", (20, 40), "blue").save(folder / "nested" / "two.png")
    (folder / "bad.jpg").write_bytes(b"not an image")
    (folder / "notes.txt").write_text("ignored")
    (folder / ".hidden.jpg").write_bytes(b"ignored")
    (folder / "loop").symlink_to(folder, target_is_directory=True)
    assert len(scan_photos(str(folder), lambda: False)) == 3
    settings = Settings(data_dir=tmp_path / "state")
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        response = client.post(f"/api/libraries/{library['id']}/index")
        assert response.status_code == 202
        job = wait_for_job(client, response.json()["job_id"])
        assert job["status"] == "completed", job
        assert (job["total_files"], job["indexed_files"], job["failed_files"]) == (3, 2, 1)
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        assert client.get(f"/api/libraries/{library['id']}").json()["photo_count"] == 2
