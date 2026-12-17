from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient

from shotcheck.core.config import Settings
from shotcheck.main import create_app


def test_libraries_validate_deduplicate_and_persist(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    settings = Settings(data_dir=tmp_path / "state")
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        response = client.post("/api/libraries", json={"folder_path": str(folder)})
        assert response.status_code == 201
        library_id = response.json()["id"]
        assert (
            client.post("/api/libraries", json={"folder_path": str(folder / ".")}).status_code
            == 409
        )
        assert (
            client.post("/api/libraries", json={"folder_path": str(folder / "gone")}).status_code
            == 404
        )
        assert client.post("/api/libraries", json={"folder_path": ""}).status_code == 422
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        assert client.get("/api/libraries").json()[0]["id"] == library_id
        assert client.delete(f"/api/libraries/{library_id}").status_code == 204
        assert client.get("/api/libraries").json() == []
        assert folder.exists()
