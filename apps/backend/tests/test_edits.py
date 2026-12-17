from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app


def setup(tmp_path: Path, client: TestClient) -> str:
    folder = tmp_path / "photos"
    folder.mkdir(exist_ok=True)
    Image.new("RGB", (40, 30), "red").save(folder / "photo.png")
    library_id = add_library(client, folder)
    reindex(client, library_id)
    return client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]


def settings(**basic: float) -> dict:
    return {"version": 1, "basic": basic, "crop": {}}


def save(client: TestClient, edit: dict, label: str, **basic: float) -> dict:
    response = client.put(f"/api/edits/{edit['id']}", json={
        "settings": settings(**basic), "label": label, "base_revision": edit["revision"],
    })
    assert response.status_code == 200, response.text
    return response.json()


def test_edit_history_undo_redo_and_branching(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())
    with TestClient(app) as client:
        photo_id = setup(tmp_path, client)
        assert client.get(f"/api/photos/{photo_id}/edits").json() == []
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        assert (edit["name"], edit["revision"], edit["label"]) == ("Edit 1", 0, "Original")
        assert edit["settings"]["basic"]["exposure"] == 0
        assert not edit["can_undo"] and not edit["can_redo"]

        edit = save(client, edit, "Exposure +0.50", exposure=0.5)
        edit = save(client, edit, "Contrast +20", exposure=0.5, contrast=20)
        assert (edit["revision"], edit["can_undo"]) == (2, True)
        unchanged = save(client, edit, "No-op", exposure=0.5, contrast=20)
        assert unchanged["revision"] == 2  # identical settings add no history

        edit = client.post(f"/api/edits/{edit['id']}/undo").json()
        assert edit["settings"]["basic"] == {**edit["settings"]["basic"], "contrast": 0}
        assert (edit["revision"], edit["can_redo"], edit["label"]) == (1, True, "Exposure +0.50")
        edit = client.post(f"/api/edits/{edit['id']}/redo").json()
        assert edit["settings"]["basic"]["contrast"] == 20

        edit = client.post(f"/api/edits/{edit['id']}/undo").json()
        edit = save(client, edit, "Shadows +30", exposure=0.5, shadows=30)
        history = client.get(f"/api/edits/{edit['id']}/history").json()
        assert [e["label"] for e in history["entries"]] == [
            "Original", "Exposure +0.50", "Shadows +30"]  # redo branch discarded
        assert history["current"] == 2 and not edit["can_redo"]
        assert client.post(f"/api/edits/{edit['id']}/redo").status_code == 409
        jumped = client.post(f"/api/edits/{edit['id']}/revision", json={"revision": 0}).json()
        assert jumped["revision"] == 0 and jumped["can_redo"] and jumped["label"] == "Original"
        missing = client.post(f"/api/edits/{edit['id']}/revision", json={"revision": 9})
        assert missing.status_code == 404
        edit = client.post(f"/api/edits/{edit['id']}/revision", json={"revision": 2}).json()

        stale = client.put(f"/api/edits/{edit['id']}", json={
            "settings": settings(exposure=1), "label": "Stale", "base_revision": 1})
        assert stale.status_code == 409

    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        restored = client.get(f"/api/edits/{edit['id']}").json()
        assert restored["revision"] == 2 and restored["settings"]["basic"]["shadows"] == 30


def test_virtual_copies_validation_and_cascade(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        photo_id = setup(tmp_path, client)
        first = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        first = save(client, first, "Warmer", temperature=25)
        copy = client.post(
            f"/api/photos/{photo_id}/edits", json={"copy_from": first["id"], "name": "B&W try"}
        ).json()
        assert copy["name"] == "B&W try" and copy["revision"] == 0
        assert copy["settings"]["basic"]["temperature"] == 25
        assert copy["label"] == "Copied from Edit 1"
        assert len(client.get(f"/api/photos/{photo_id}/edits").json()) == 2

        bad = [
            settings(exposure=9),  # out of range
            {"version": 1, "basic": {"glow": 5}, "crop": {}},  # unknown field
            {"version": 2, "tone_curve": {"rgb": [{"x": 0.5, "y": 0}, {"x": 0.2, "y": 1}]}},
            {"version": 2, "detail": {"sharpen_amount": 200}},
            {"version": 2, "crop": {"rotation": 45}},
            {"version": 1, "basic": {}, "crop": {"left": 0.6, "right": 0.6}},  # no area
            {"version": 3, "basic": {}, "crop": {}},  # unknown schema version
        ]
        for body in bad:
            response = client.put(f"/api/edits/{first['id']}", json={
                "settings": body, "label": "x", "base_revision": first["revision"]})
            assert response.status_code == 422, body

        renamed = client.patch(f"/api/edits/{copy['id']}", json={"name": "Moody"}).json()
        assert renamed["name"] == "Moody"
        assert client.delete(f"/api/edits/{copy['id']}").status_code == 204
        assert client.get(f"/api/edits/{copy['id']}").status_code == 404
        assert client.post("/api/photos/missing/edits", json={}).status_code == 404

        library_id = client.get("/api/libraries").json()[0]["id"]
        assert client.delete(f"/api/libraries/{library_id}").status_code == 204
        assert client.get(f"/api/edits/{first['id']}").status_code == 404


def test_v1_settings_upgrade_and_raw_defaults(tmp_path: Path, monkeypatch) -> None:
    from shotcheck.schemas.edits import EditSettings

    upgraded = EditSettings.model_validate(
        {"version": 1, "basic": {"exposure": 1}, "crop": {"angle": 2}})
    assert upgraded.version == 2 and upgraded.basic.exposure == 1 and upgraded.crop.angle == 2
    assert upgraded.tone_curve.rgb[0].x == 0 and upgraded.detail.sharpen_amount == 0
    assert '"global"' in upgraded.dump()  # serialised with the API name, not global_

    import sys
    import types

    import numpy as np

    class FakeRaw:
        def __enter__(self):  # type: ignore[no-untyped-def]
            return self

        def __exit__(self, *_a):  # type: ignore[no-untyped-def]
            return False

        def postprocess(self, **_k):  # type: ignore[no-untyped-def]
            return np.full((20, 30, 3), 120, dtype=np.uint8)

    monkeypatch.setitem(sys.modules, "rawpy", types.SimpleNamespace(
        ColorSpace=types.SimpleNamespace(sRGB="sRGB"), imread=lambda _p: FakeRaw()))
    folder = tmp_path / "raw"
    folder.mkdir()
    (folder / "shot.NEF").write_bytes(b"raw")
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        library_id = add_library(client, folder)
        reindex(client, library_id)
        photo_id = client.get(f"/api/libraries/{library_id}/photos").json()["items"][0]["id"]
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        assert edit["settings"]["detail"]["sharpen_amount"] == 40
        assert edit["settings"]["detail"]["color_noise"] == 25
        assert edit["settings"]["color_grading"]["global"]["saturation"] == 0


def test_presets_save_list_and_delete(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        body = {"name": " Warm film ", "groups": ["basic", "color_grading", "basic"],
                "settings": {"version": 2, "basic": {"temperature": 20}}}
        created = client.post("/api/presets", json=body)
        assert created.status_code == 201
        preset = created.json()
        assert preset["name"] == "Warm film" and preset["groups"] == ["basic", "color_grading"]
        assert preset["settings"]["basic"]["temperature"] == 20
        assert client.post("/api/presets", json={**body, "name": "Warm film"}).status_code == 409
        assert client.post("/api/presets", json={**body, "groups": []}).status_code == 422
        assert client.post("/api/presets", json={**body, "groups": ["masks"]}).status_code == 422
        assert [p["name"] for p in client.get("/api/presets").json()] == ["Warm film"]
        assert client.delete(f"/api/presets/{preset['id']}").status_code == 204
        assert client.get("/api/presets").json() == []
