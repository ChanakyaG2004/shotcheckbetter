from pathlib import Path

import numpy as np
from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import delete
from test_indexing import wait_for_job

from shotcheck.core.config import Settings
from shotcheck.db.models import Embedding
from shotcheck.main import create_app
from shotcheck.services.search_service import rank_vectors


def test_ranking_math() -> None:
    matrix = np.array([[1, 0], [0, 1], [-1, 0]], dtype=np.float32)
    indices, scores = rank_vectors(matrix, np.array([1, 0], dtype=np.float32), 3)
    assert indices == [0, 1, 2]
    assert scores == [1, 0, -1]


def test_search_returns_ranked_photos_and_validates_query(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    for color in ("red", "blue"):
        Image.new("RGB", (40, 20), color).save(folder / f"{color}.png")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        prefix = f"/api/libraries/{library['id']}"
        job = client.post(f"{prefix}/index").json()
        assert wait_for_job(client, job["job_id"])["status"] == "completed"
        result = client.post(f"{prefix}/search", json={"query": "red", "limit": 1})
        assert result.status_code == 200
        assert result.json()["results"][0]["filename"] == "red.png"
        assert result.json()["searched_photos"] == 2
        assert result.json()["duration_ms"] > 0
        assert client.post(f"{prefix}/search", json={"query": "   "}).status_code == 422
        assert client.post(f"{prefix}/search", json={"query": "red", "limit": 0}).status_code == 422


def test_filename_search_is_literal_case_insensitive_and_model_free(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    for name in ("Wedding.JPG", "wedding-detail.png", "my-wedding.png", "100%_done.png", "ÉTÉ.png"):
        Image.new("RGB", (40, 20), "red").save(folder / name)
    embeddings = FakeEmbeddings()
    app = create_app(Settings(data_dir=tmp_path / "state"), embeddings)
    with TestClient(app) as client:
        library = client.post("/api/libraries", json={"folder_path": str(folder)}).json()
        prefix = f"/api/libraries/{library['id']}"
        job = client.post(f"{prefix}/index").json()
        assert wait_for_job(client, job["job_id"])["status"] == "completed"
        with app.state.database.session() as session:
            session.execute(delete(Embedding))
            session.commit()

        def fail_if_text_model_is_used(query: str) -> None:
            raise AssertionError("Filename search must not run text inference")

        embeddings.embed_text = fail_if_text_model_is_used  # type: ignore[method-assign,assignment]
        result = client.post(
            f"{prefix}/search", json={"query": "  WEDDING  ", "mode": "filename", "limit": 2}
        ).json()
        assert result["mode"] == "filename"
        assert result["query"] == "WEDDING"
        assert result["searched_photos"] == 5
        assert result["total_matches"] == 3
        assert [photo["filename"] for photo in result["results"]] == [
            "Wedding.JPG",
            "wedding-detail.png",
        ]
        assert all(photo["score"] is None for photo in result["results"])
        exact = client.post(
            f"{prefix}/search", json={"query": "wedding.jpg", "mode": "filename"}
        ).json()
        assert exact["results"][0]["filename"] == "Wedding.JPG"
        for query, expected in [("%_", "100%_done.png"), ("été", "ÉTÉ.png")]:
            found = client.post(
                f"{prefix}/search", json={"query": query, "mode": "filename"}
            ).json()
            assert [photo["filename"] for photo in found["results"]] == [expected]
        missing = client.post(
            f"{prefix}/search", json={"query": "missing", "mode": "filename"}
        ).json()
        assert missing["results"] == [] and missing["searched_photos"] == 5
        assert missing["total_matches"] == 0
        assert (
            client.post(f"{prefix}/search", json={"query": "x", "mode": "invalid"}).status_code
            == 422
        )
