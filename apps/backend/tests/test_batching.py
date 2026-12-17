from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import func, select
from test_indexing import wait_for_job

from shotcheck.core.config import Settings
from shotcheck.db.models import Embedding
from shotcheck.main import create_app


def test_indexing_batches_and_persists_embeddings(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    for number in range(7):
        Image.new("RGB", (30, 20), "red").save(folder / f"{number}.jpg")
    embeddings = FakeEmbeddings()
    settings = Settings(data_dir=tmp_path / "state", batch_size=3)
    with TestClient(create_app(settings, embeddings)) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        job = client.post(f"/api/libraries/{library['id']}/index").json()
        assert wait_for_job(client, job["job_id"])["indexed_files"] == 7
        assert embeddings.batch_lengths == [3, 3, 1]
    with TestClient(create_app(settings, embeddings)) as client:
        with client.app.state.database.session() as session:
            assert session.scalar(select(func.count(Embedding.id))) == 7
