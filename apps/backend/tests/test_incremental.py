from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import select
from test_indexing import wait_for_job

from shotcheck.core.config import Settings
from shotcheck.db.models import Embedding, Photo
from shotcheck.main import create_app


def test_incremental_new_modified_unchanged_deleted_and_cache_repair(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    for name in ("keep", "modify", "delete"):
        Image.new("RGB", (40, 20), "red").save(folder / f"{name}.png")
    embeddings = FakeEmbeddings()
    settings = Settings(data_dir=tmp_path / "state")
    with TestClient(create_app(settings, embeddings)) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        prefix = f"/api/libraries/{library['id']}"

        def reindex() -> dict:
            job = client.post(f"{prefix}/index").json()
            result = wait_for_job(client, job["job_id"])
            assert result["status"] == "completed", result
            return result

        assert reindex()["new_files"] == 3
        with client.app.state.database.session() as session:
            photo = session.scalar(select(Photo).where(Photo.filename == "keep.png"))
            kept_id, cache = photo.id, Path(photo.thumbnail_path)
            stored_embedding = session.scalar(
                select(Embedding).where(Embedding.photo_id == kept_id)
            ).embedding
        timestamp = cache.stat().st_mtime_ns
        embeddings.batch_lengths.clear()
        assert reindex()["skipped_files"] == 3
        assert embeddings.batch_lengths == []
        assert cache.stat().st_mtime_ns == timestamp
        Image.new("RGB", (60, 40), "blue").save(folder / "modify.png")
        Image.new("RGB", (20, 40), "green").save(folder / "new.png")
        (folder / "delete.png").unlink()
        result = reindex()
        assert (
            result["new_files"],
            result["updated_files"],
            result["deleted_files"],
            result["skipped_files"],
        ) == (1, 1, 1, 1)
        assert embeddings.batch_lengths == [2]
        with client.app.state.database.session() as session:
            assert (
                session.scalar(select(Embedding).where(Embedding.photo_id == kept_id)).embedding
                == stored_embedding
            )
        cache.unlink()
        embeddings.batch_lengths.clear()
        assert reindex()["skipped_files"] == 3
        assert embeddings.batch_lengths == [] and cache.exists()
        (folder / "modify.png").write_bytes(b"corrupt replacement")
        assert reindex()["failed_files"] == 1
        assert client.get(f"{prefix}/photos").json()["total"] == 2
