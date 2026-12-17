from io import BytesIO
from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_indexing import wait_for_job

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.services.scanner import PhotoMetadata
from shotcheck.services.thumbnail_service import ThumbnailService


def test_thumbnail_size_cache_and_api(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    source = folder / "portrait.png"
    Image.new("RGBA", (1200, 2400), (255, 0, 0, 128)).save(source)
    settings = Settings(data_dir=tmp_path / "state")
    service = ThumbnailService(settings)
    metadata = PhotoMetadata.from_path(source)
    with Image.open(source) as image:
        cached = service.ensure("test", metadata, image)
    before = cached.stat().st_mtime_ns
    with Image.open(source) as image:
        assert service.ensure("test", metadata, image).stat().st_mtime_ns == before
    with Image.open(cached) as thumbnail:
        assert thumbnail.size == (256, 512)
        assert thumbnail.mode == "RGB"
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        job = client.post(f"/api/libraries/{library['id']}/index").json()
        assert wait_for_job(client, job["job_id"])["status"] == "completed"
        photo = client.get(f"/api/libraries/{library['id']}/photos").json()["items"][0]
        response = client.get(photo["thumbnail_url"])
        assert response.status_code == 200
        assert Image.open(BytesIO(response.content)).size == (256, 512)
        assert client.get("/api/photos/unknown/thumbnail").status_code == 404
