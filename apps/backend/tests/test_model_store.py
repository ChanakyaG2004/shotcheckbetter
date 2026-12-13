import hashlib
import io
from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.services.model_store import ModelFile, ModelStore

FILES = {
    "sam2.1-hiera-small/model.safetensors": b"sam weights" * 100,
    "grounding-dino-tiny/model.safetensors": b"dino weights" * 100,
    "big-lama.pt": b"lama weights" * 100,
}


def manifest(corrupt: str | None = None) -> tuple[ModelFile, ...]:
    return tuple(
        ModelFile(
            path,
            f"https://example.test/{path}",
            len(data),
            hashlib.sha256(data if path != corrupt else b"other").hexdigest(),
        )
        for path, data in FILES.items()
    )


def fetch(url: str) -> io.BytesIO:
    return io.BytesIO(FILES[url.removeprefix("https://example.test/")])


def test_downloads_are_verified_and_installed(tmp_path: Path) -> None:
    installed: list[bool] = []
    store = ModelStore(tmp_path, lambda: installed.append(True), manifest(), fetch)
    assert store.status()["installed"] is False and store.status()["missing_bytes"] == sum(
        map(len, FILES.values())
    )
    store.start()
    store.wait(10)
    status = store.status()
    assert status["installed"] is True and status["error"] == "" and installed == [True]
    assert status["downloaded_bytes"] == status["total_bytes"]
    assert (tmp_path / "big-lama.pt").read_bytes() == FILES["big-lama.pt"]
    assert not list(tmp_path.rglob("*.partial"))


def test_a_corrupted_download_is_discarded(tmp_path: Path) -> None:
    store = ModelStore(tmp_path, lambda: None, manifest(corrupt="big-lama.pt"), fetch)
    store.start()
    store.wait(10)
    status = store.status()
    assert status["installed"] is False and "verification" in str(status["error"])
    assert not (tmp_path / "big-lama.pt").exists() and not list(tmp_path.rglob("*.partial"))
    assert (tmp_path / "sam2.1-hiera-small/model.safetensors").exists()  # verified files are kept


def test_the_app_uses_models_as_soon_as_they_are_installed(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())
    with TestClient(app) as client:
        assert client.get("/api/masks/status").json() == {
            "segment": False,
            "describe": False,
            "remove": False,
        }
        assert client.get("/api/models").json()["installed"] is False
        store = app.state.models
        app.state.models = ModelStore(store.directory, store.on_installed, manifest(), fetch)
        assert client.post("/api/models/download").status_code == 202
        app.state.models.wait(10)
        assert client.get("/api/models").json()["installed"] is True
        # Placeholder files: the adapters load lazily, so the app reports them available at once.
        assert client.get("/api/masks/status").json() == {
            "segment": True,
            "describe": True,
            "remove": True,
        }
