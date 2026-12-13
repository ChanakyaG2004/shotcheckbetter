from io import BytesIO
from pathlib import Path

import numpy as np
from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.services.detection import Detection
from shotcheck.services.segmentation import Segment


class FakeSegmenter:
    """Box prompt → that box; point prompt → a disc of radius 10 px around the first point."""

    model_name, model_version = "fake-sam", "1"

    def segment(self, image, points=None, box=None):  # type: ignore[no-untyped-def]
        mask = np.zeros(image.shape[:2], dtype=bool)
        if box is not None:
            x0, y0, x1, y1 = (int(round(v)) for v in box)
            mask[y0:y1, x0:x1] = True
        elif points:
            yy, xx = np.mgrid[: image.shape[0], : image.shape[1]]
            mask = (xx - points[0].x) ** 2 + (yy - points[0].y) ** 2 <= 100
        return Segment(mask, 0.9)


class FakeDetector:
    """Finds the strongly red region, if the text mentions red."""

    model_name = "fake-dino"

    def detect(self, image, text, threshold=0.3):  # type: ignore[no-untyped-def]
        if "red" not in text:
            return []
        rows, cols = np.nonzero((image[..., 0] > 150) & (image[..., 1] < 100))
        return [Detection((cols.min(), rows.min(), cols.max() + 1, rows.max() + 1), 0.8, "red")]


def setup(tmp_path: Path, segmenter=None, detector=None):  # type: ignore[no-untyped-def]
    folder = tmp_path / "photos"
    folder.mkdir()
    image = Image.new("RGB", (200, 100), (40, 90, 160))
    image.paste((220, 30, 30), (0, 0, 100, 100))  # left half red
    image.save(folder / "half.png")
    app = create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings(), segmenter, detector)
    return app, folder


def test_click_box_and_describe_selections_become_mask_assets(tmp_path: Path) -> None:
    app, folder = setup(tmp_path, FakeSegmenter(), FakeDetector())
    with TestClient(app) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
        base = f"/api/photos/{photo_id}/masks"
        assert client.get("/api/masks/status").json() == {
            "segment": True,
            "describe": True,
            "remove": False,
        }

        clicked = client.post(f"{base}/segment", json={"points": [{"u": 0.5, "v": 0.5}]}).json()
        assert (clicked["width"], clicked["height"]) == (200, 100)
        assert 0.01 < clicked["coverage"] < 0.03  # a disc of radius 10 in 200x100
        boxed = client.post(f"{base}/segment", json={"box": [0.5, 0, 1, 1]}).json()
        assert abs(boxed["coverage"] - 0.5) < 0.02
        png = client.get(f"/api/mask-assets/{boxed['asset']}")
        mask = np.asarray(Image.open(BytesIO(png.content)))
        assert mask.shape == (100, 200) and mask[50, 150] == 255 and mask[50, 50] == 0
        again = client.post(f"{base}/segment", json={"box": [0.5, 0, 1, 1]}).json()
        assert again["asset"] == boxed["asset"]  # content-addressed

        described = client.post(f"{base}/describe", json={"text": "the red part"}).json()
        assert abs(described["coverage"] - 0.5) < 0.02 and described["labels"] == ["red"]
        assert described["boxes"][0][0] == 0 and abs(described["boxes"][0][2] - 0.5) < 0.01
        nothing = client.post(f"{base}/describe", json={"text": "a giraffe"})
        assert nothing.status_code == 422 and "giraffe" in nothing.json()["detail"]
        assert client.post(f"{base}/segment", json={}).status_code == 400
        assert client.get("/api/mask-assets/not-a-hash").status_code == 404


def test_missing_models_explain_how_to_install(tmp_path: Path) -> None:
    app, folder = setup(tmp_path)
    with TestClient(app) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
        assert client.get("/api/masks/status").json() == {
            "segment": False,
            "describe": False,
            "remove": False,
        }
        response = client.post(f"/api/photos/{photo_id}/masks/sky")
        assert response.status_code == 503 and "fetch:editing-models" in response.json()["detail"]


def test_mask_layers_validate_and_persist_in_edits(tmp_path: Path) -> None:
    app, folder = setup(tmp_path)
    with TestClient(app) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        layer = {
            "id": "m1",
            "name": "Sky",
            "components": [
                {"kind": "linear", "start": [0.5, 0], "end": [0.5, 0.4]},
                {
                    "kind": "brush",
                    "mode": "subtract",
                    "strokes": [{"points": [[0.2, 0.2], [0.3, 0.25]], "size": 0.02, "feather": 80}],
                },
                {"kind": "radial", "center": [0.5, 0.5], "radius_x": 0.1, "inside": False},
                {"kind": "bitmap", "asset": "0" * 24, "mode": "intersect", "label": "Subject"},
            ],
            "adjustments": {"exposure": -0.5, "temperature": -20},
        }

        def save(masks: list, base: int) -> object:
            return client.put(
                f"/api/edits/{edit['id']}",
                json={
                    "settings": {"version": 2, "masks": masks},
                    "label": "Mask",
                    "base_revision": base,
                },
            )

        saved = save([layer], 0)
        assert saved.status_code == 200
        stored = saved.json()["settings"]["masks"][0]
        assert stored["adjustments"]["exposure"] == -0.5 and stored["amount"] == 100
        assert len(stored["components"]) == 4 and stored["components"][1]["mode"] == "subtract"
        assert save([layer, layer], 1).status_code == 422  # duplicate ids
        assert save([{**layer, "id": f"m{i}"} for i in range(9)], 1).status_code == 422
        assert save([{"id": "x", "components": [{"kind": "bitmap"}]}], 1).status_code == 422
        assert (
            save([{"id": "x", "components": [{"kind": "linear", "start": [0, 0]}]}], 1).status_code
            == 422
        )
        assert save([{"id": "x", "adjustments": {"exposure": 9}}], 1).status_code == 422
