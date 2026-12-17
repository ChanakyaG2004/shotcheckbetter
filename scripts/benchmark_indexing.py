"""Measure real inference on 1,000 paths (two repeated public photo fixtures), then add 10."""
import json
import os
import tempfile
import time
from pathlib import Path

from fastapi.testclient import TestClient

from shotcheck.core.config import Settings
from shotcheck.main import create_app

root = Path(__file__).resolve().parent.parent
fixtures = root / "artifacts" / "semantic-fixtures"
weights = root / "build" / "models" / "open_clip_model.safetensors"
if not weights.exists() or not (fixtures / "dog.jpg").exists():
    raise SystemExit("Run npm run bundle:model and npm run test:e2e first.")

with tempfile.TemporaryDirectory(prefix="shotcheck-benchmark-") as temporary:
    directory = Path(temporary)
    photos = directory / "photos"
    photos.mkdir()
    for number in range(1000):
        os.link(fixtures / ("dog.jpg" if number % 2 else "cats.jpg"), photos / f"{number:04}.jpg")
    settings = Settings(data_dir=directory / "state", model_path=weights)
    results = {"dataset": "1000 paths: 2 public photos repeated via hardlinks", "batch_size": settings.batch_size}
    with TestClient(create_app(settings)) as client:
        library_id = client.post("/api/libraries", json={"folder_path": str(photos)}).json()["id"]

        def index():
            job_id = client.post(f"/api/libraries/{library_id}/index").json()["job_id"]
            deadline = time.monotonic() + 1200
            while time.monotonic() < deadline:
                job = client.get(f"/api/index-jobs/{job_id}").json()
                if job["status"] in ("completed", "failed", "cancelled"):
                    assert job["status"] == "completed", job
                    return job
                time.sleep(0.25)
            raise AssertionError("Indexing timed out")

        results["initial"] = index()
        for number in range(1000, 1010):
            os.link(fixtures / "dog.jpg", photos / f"{number:04}.jpg")
        results["incremental"] = index()
        assert results["initial"]["indexed_files"] == 1000
        assert results["incremental"]["indexed_files"] == 10
        assert results["incremental"]["skipped_files"] == 1000
        results["search"] = client.post(f"/api/libraries/{library_id}/search", json={"query": "a fluffy white dog", "limit": 20}).json()
        results["search"].pop("results")
        results["device"] = client.get("/api/health").json()["model_device"]
    (root / "artifacts" / "benchmark.json").write_text(json.dumps(results, indent=2))
    print(json.dumps(results, indent=2))
