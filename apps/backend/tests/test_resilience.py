import threading
from pathlib import Path
from unittest.mock import patch

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import func, select
from test_indexing import wait_for_job

from shotcheck.core.config import Settings
from shotcheck.db.models import Embedding, IndexingJob, JobStatus, Photo
from shotcheck.main import create_app


def test_local_api_rejects_remote_origin_missing_token_and_bad_host(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path, api_token="local-test-token"), FakeEmbeddings())
    with TestClient(app) as client:
        assert client.get("/api/libraries").status_code == 401
        headers = {"Authorization": "Bearer local-test-token"}
        assert client.get("/api/libraries", headers=headers).status_code == 200
        assert (
            client.post(
                "/api/libraries",
                headers={**headers, "Origin": "https://evil.example"},
                json={"folder_path": str(tmp_path)},
            ).status_code
            == 403
        )
        assert (
            client.get("/api/libraries", headers={**headers, "Host": "evil.example"}).status_code
            == 400
        )


def test_duplicate_job_cancellation_and_restart_recovery(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    settings = Settings(data_dir=tmp_path / "state")
    gate, entered = threading.Event(), threading.Event()

    def blocked_scan(_folder, cancelled):
        entered.set()
        assert gate.wait(5)
        from shotcheck.services.scanner import ScanCancelled

        if cancelled():
            raise ScanCancelled()
        return []

    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        library_id = client.post("/api/libraries", json={"folder_path": str(folder)}).json()["id"]
        prefix = f"/api/libraries/{library_id}"
        with patch("shotcheck.services.indexing_service.scan_photos", blocked_scan):
            try:
                job_id = client.post(f"{prefix}/index").json()["job_id"]
                assert entered.wait(5)
                assert client.post(f"{prefix}/index").status_code == 409
                assert client.delete(prefix).status_code == 409
                assert client.post(f"/api/index-jobs/{job_id}/cancel").status_code == 200
            finally:
                gate.set()
            assert wait_for_job(client, job_id)["status"] == "cancelled"
        with client.app.state.database.session() as session:
            interrupted = IndexingJob(library_id=library_id, status=JobStatus.INDEXING)
            session.add(interrupted)
            session.flush()
            interrupted_id = interrupted.id
    with TestClient(create_app(settings, FakeEmbeddings())) as client:
        job = client.get(f"/api/index-jobs/{interrupted_id}").json()
        assert job["status"] == "failed" and "interrupted" in job["error_message"]


def test_missing_folder_does_not_remove_photos_and_delete_cascades(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    Image.new("RGB", (10, 10), "red").save(folder / "test.png")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = client.post("/api/libraries", json={"folder_path": str(folder)}).json()["id"]
        prefix = f"/api/libraries/{library_id}"
        job_id = client.post(f"{prefix}/index").json()["job_id"]
        assert wait_for_job(client, job_id)["status"] == "completed"
        folder.rename(tmp_path / "moved")
        job_id = client.post(f"{prefix}/index").json()["job_id"]
        assert wait_for_job(client, job_id)["status"] == "failed"
        assert client.get(f"{prefix}/photos").json()["total"] == 1
        assert client.delete(prefix).status_code == 204
        with client.app.state.database.session() as session:
            for model in (Photo, Embedding, IndexingJob):
                assert session.scalar(select(func.count(model.id))) == 0
        assert (tmp_path / "moved" / "test.png").exists()
