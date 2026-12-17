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
from shotcheck.services.develop_source import decode
from shotcheck.services.retouch_service import apply_patch, pixel_box
from shotcheck.services.segmentation import Segment

WIDTH, HEIGHT = 240, 120
POLE = slice(110, 118)  # columns of the "pole"
PERSON = (118, 30, 160, 120)  # x0, y0, x1, y1: a "person" touching the pole's right side


class HostileInpainter:
    """Rewrites every pixel of the crop it is given; fills holes with a context-dependent grey,
    so variants with different context differ."""

    model_name, model_version = "hostile", "1"
    calls = 0

    def inpaint(self, image, mask):  # type: ignore[no-untyped-def]
        HostileInpainter.calls += 1
        out = np.full_like(image, 7)  # garbage everywhere: the compositor must not use it
        out[mask] = int(image[~mask].mean()) if (~mask).any() else 128
        return out


class FakeSegmenter:
    model_name, model_version = "fake-sam", "1"

    def segment(self, image, points=None, box=None):  # type: ignore[no-untyped-def]
        mask = np.zeros(image.shape[:2], dtype=bool)
        if box is not None:
            x0, y0, x1, y1 = (int(round(v)) for v in box)
            mask[y0:y1, x0:x1] = True
        return Segment(mask, 0.9)


class PersonDetector:
    model_name = "fake-dino"

    def detect(self, image, text, threshold=0.3):  # type: ignore[no-untyped-def]
        sx, sy = image.shape[1] / WIDTH, image.shape[0] / HEIGHT
        x0, y0, x1, y1 = PERSON
        return [Detection((x0 * sx, y0 * sy, x1 * sx, y1 * sy), 0.9, "person")]


def photo(folder: Path) -> None:
    rng = np.random.default_rng(1)
    pixels = rng.integers(60, 200, (HEIGHT, WIDTH, 3), dtype=np.uint8)
    pixels[:, POLE] = (30, 30, 30)
    pixels[PERSON[1] : PERSON[3], PERSON[0] : PERSON[2]] = (210, 160, 140)
    Image.fromarray(pixels).save(folder / "pole.png")


def selection_png(width: int = WIDTH, height: int = HEIGHT) -> bytes:
    mask = np.zeros((HEIGHT, WIDTH), np.uint8)
    mask[:, POLE] = 255
    buffer = BytesIO()
    Image.fromarray(mask).resize((width, height), Image.Resampling.NEAREST).save(buffer, "PNG")
    return buffer.getvalue()


def setup(tmp_path: Path, inpainter=None, detector=None):  # type: ignore[no-untyped-def]
    folder = tmp_path / "photos"
    folder.mkdir(parents=True)
    photo(folder)
    settings = Settings(data_dir=tmp_path / "state")
    app = create_app(settings, FakeEmbeddings(), FakeSegmenter(), detector, inpainter)
    return app, folder


def asset(client: TestClient, name: str, mode: str) -> np.ndarray:
    response = client.get(f"/api/mask-assets/{name}")
    assert response.status_code == 200
    return np.asarray(Image.open(BytesIO(response.content)).convert(mode))


def original_linear(app, client: TestClient, library_id: str, photo_id: str) -> np.ndarray:  # type: ignore[no-untyped-def]
    response = client.get(f"/api/photos/{photo_id}/develop-source?size=full")
    assert response.status_code == 200
    return decode(response.content).astype(np.float32)


def composite(client: TestClient, base: np.ndarray, variant: dict) -> np.ndarray:
    out = base.copy()
    height, width = base.shape[:2]
    apply_patch(
        out,
        (0, 0),
        asset(client, variant["patch"], "RGB"),
        asset(client, variant["alpha"], "L"),
        pixel_box(tuple(variant["box"]), width, height),
        variant["scale"],
    )
    return out


def start(client: TestClient, folder: Path) -> tuple[str, str]:
    library_id = add_library(client, folder)
    reindex(client, library_id)
    photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
    return library_id, photo_id


def test_removal_changes_only_the_selection_and_band(tmp_path: Path) -> None:
    app, folder = setup(tmp_path, HostileInpainter())
    with TestClient(app) as client:
        library_id, photo_id = start(client, folder)
        assert client.get("/api/masks/status").json()["remove"] is True
        # The editor uploads its selection at grid size (smaller than the photo here).
        mask = client.post("/api/mask-assets", content=selection_png(120, 60)).json()["asset"]
        response = client.post(
            f"/api/photos/{photo_id}/retouch/remove",
            json={"mask": mask, "protect_subjects": False},
        )
        assert response.status_code == 200, response.text
        result = response.json()
        assert len(result["variants"]) == 3 and result["model"].startswith("hostile")
        base = original_linear(app, client, library_id, photo_id)
        for variant in result["variants"]:
            x0, y0, x1, y1 = pixel_box(tuple(variant["box"]), WIDTH, HEIGHT)
            assert x0 >= POLE.start - 12 and x1 <= POLE.stop + 12  # grow ≤ 6 + feather 4 (+ scale)
            alpha = np.zeros((HEIGHT, WIDTH), np.uint8)
            alpha[y0:y1, x0:x1] = asset(client, variant["alpha"], "L")
            out = composite(client, base, variant)
            # I1: every pixel with zero weight is bit-identical, despite the hostile model.
            assert np.array_equal(out[alpha == 0], base[alpha == 0])
            # The pole is gone: filled with the surrounding grey, not the model's garbage.
            pole = out[:, POLE]
            assert pole.mean() > base[:, POLE].mean() * 3
        patches = {v["patch"] for v in result["variants"]}
        assert len(patches) >= 2  # different context → different fills


def test_people_touching_the_object_are_protected(tmp_path: Path) -> None:
    app, folder = setup(tmp_path, HostileInpainter(), PersonDetector())
    with TestClient(app) as client:
        library_id, photo_id = start(client, folder)
        mask = client.post("/api/mask-assets", content=selection_png()).json()["asset"]
        result = client.post(
            f"/api/photos/{photo_id}/retouch/remove", json={"mask": mask, "variants": 1}
        ).json()
        assert result["protected"] > 0.1
        base = original_linear(app, client, library_id, photo_id)
        out = composite(client, base, result["variants"][0])
        x0, y0, x1, y1 = PERSON
        # I6: the person is untouched even inside the blend band next to the pole.
        assert np.array_equal(out[y0:y1, x0:x1], base[y0:y1, x0:x1])
        assert not np.array_equal(out[:, POLE], base[:, POLE])

        # Opting out: the band may now reach into the person.
        unprotected = client.post(
            f"/api/photos/{photo_id}/retouch/remove",
            json={"mask": mask, "variants": 1, "protect_subjects": False},
        ).json()
        assert unprotected["protected"] == 0
        changed = composite(client, base, unprotected["variants"][0])
        assert not np.array_equal(changed[y0:y1, x0:x1], base[y0:y1, x0:x1])


def test_removals_stack_and_persist_as_retouch_layers(tmp_path: Path) -> None:
    app, folder = setup(tmp_path, HostileInpainter())
    with TestClient(app) as client:
        _, photo_id = start(client, folder)
        mask = client.post("/api/mask-assets", content=selection_png()).json()["asset"]
        first = client.post(
            f"/api/photos/{photo_id}/retouch/remove",
            json={"mask": mask, "variants": 1, "protect_subjects": False},
        ).json()["variants"][0]
        # A second removal sees the first one applied (passed as "below").
        second = client.post(
            f"/api/photos/{photo_id}/retouch/remove",
            json={"mask": mask, "variants": 1, "protect_subjects": False, "below": [first]},
        )
        assert second.status_code == 200
        layer = {
            "id": "r1",
            "name": "Remove pole",
            "components": [{"kind": "bitmap", "asset": mask, "label": "Object"}],
            "variants": [first, second.json()["variants"][0]],
            "selected": 1,
            "model": "hostile@1",
        }
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()

        def save(retouch: list, base: int):  # type: ignore[no-untyped-def]
            return client.put(
                f"/api/edits/{edit['id']}",
                json={
                    "settings": {"version": 2, "retouch": retouch},
                    "label": "Remove",
                    "base_revision": base,
                },
            )

        saved = save([layer], 0)
        assert saved.status_code == 200
        stored = saved.json()["settings"]["retouch"][0]
        assert stored["selected"] == 1 and stored["enabled"] and stored["protect_subjects"]
        assert save([{**layer, "selected": 2}], 1).status_code == 422
        bad_box = {**first, "box": [0.5, 0, 0.4, 1]}
        assert save([{**layer, "variants": [bad_box], "selected": 0}], 1).status_code == 422
        assert save([layer, layer], 1).status_code == 422  # duplicate ids
        history = client.get(f"/api/edits/{edit['id']}").json()
        assert history["settings"]["retouch"][0]["name"] == "Remove pole"


def test_removal_inputs_are_validated(tmp_path: Path) -> None:
    app, folder = setup(tmp_path)  # no inpainter installed
    with TestClient(app) as client:
        _, photo_id = start(client, folder)
        assert client.get("/api/masks/status").json()["remove"] is False
        assert client.post("/api/mask-assets", content=b"not an image").status_code == 400
        assert client.post("/api/mask-assets", content=b"").status_code == 413
        mask = client.post("/api/mask-assets", content=selection_png()).json()["asset"]
        missing = client.post(f"/api/photos/{photo_id}/retouch/remove", json={"mask": mask})
        assert missing.status_code == 503 and "fetch:editing-models" in missing.json()["detail"]

    app, folder2 = setup(tmp_path / "b", HostileInpainter())
    with TestClient(app) as client:
        _, photo_id = start(client, folder2)
        empty = BytesIO()
        Image.new("L", (WIDTH, HEIGHT), 0).save(empty, "PNG")
        blank = client.post("/api/mask-assets", content=empty.getvalue()).json()["asset"]
        assert (
            client.post(f"/api/photos/{photo_id}/retouch/remove", json={"mask": blank}).status_code
            == 400
        )
        unknown = client.post(f"/api/photos/{photo_id}/retouch/remove", json={"mask": "a" * 24})
        assert unknown.status_code == 404


class OverlappingDetector:
    """A "person" whose (approximate) mask also covers part of the pole in front of them."""

    model_name = "fake-dino"

    def detect(self, image, text, threshold=0.3):  # type: ignore[no-untyped-def]
        sx, sy = image.shape[1] / WIDTH, image.shape[0] / HEIGHT
        return [Detection((100 * sx, 30 * sy, 160 * sx, 120 * sy), 0.9, "person")]


def test_selection_wins_inside_automatic_protection(tmp_path: Path) -> None:
    app, folder = setup(tmp_path, HostileInpainter(), OverlappingDetector())
    with TestClient(app) as client:
        library_id, photo_id = start(client, folder)
        mask = client.post("/api/mask-assets", content=selection_png()).json()["asset"]
        result = client.post(
            f"/api/photos/{photo_id}/retouch/remove", json={"mask": mask, "variants": 1}
        ).json()
        base = original_linear(app, client, library_id, photo_id)
        out = composite(client, base, result["variants"][0])
        # The whole pole is removed, also where the person mask wrongly covered it.
        assert (out[40:, POLE] != base[40:, POLE]).all()
        # Beyond the selection, the person is untouched (no blend band into them).
        assert np.array_equal(out[30:, POLE.stop : 160], base[30:, POLE.stop : 160])
        assert np.array_equal(out[30:, 100 : POLE.start], base[30:, 100 : POLE.start])
