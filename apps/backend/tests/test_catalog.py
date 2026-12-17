from io import BytesIO
from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app


def library_with(
    tmp_path: Path, client: TestClient, names: list[str], folder: str = "photos"
) -> dict[str, str]:
    directory = tmp_path / folder
    directory.mkdir()
    for name in names:
        Image.new("RGB", (40, 30), "red").save(directory / name)
    library_id = add_library(client, directory)
    reindex(client, library_id)
    items = client.get(f"/api/libraries/{library_id}/photos").json()["items"]
    return {"library": library_id, **{p["filename"]: p["id"] for p in items}}


def jpeg(color: str = "blue") -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (64, 48), color).save(buffer, format="JPEG")
    return buffer.getvalue()


def test_culling_updates_in_bulk_and_filters(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        ids = library_with(tmp_path, client, ["a.png", "b.png", "c.png", "d.png"])
        lib = ids["library"]
        patch = lambda body: client.patch("/api/photos/culling", json=body)  # noqa: E731
        assert patch({"photo_ids": [ids["a.png"], ids["b.png"]], "rating": 4}).json() == {
            "updated": 2
        }
        patch({"photo_ids": [ids["c.png"]], "rating": 2, "flag": "pick", "color_label": "red"})
        patch({"photo_ids": [ids["d.png"]], "flag": "reject"})
        assert patch({"photo_ids": [ids["a.png"]], "rating": 6}).status_code == 422
        assert patch({"photo_ids": [ids["a.png"]]}).status_code == 400
        assert patch({"photo_ids": []}).status_code == 422

        def names(**params: object) -> list[str]:
            page = client.get(f"/api/libraries/{lib}/photos", params=params).json()
            assert page["total"] == len(page["items"])
            return [p["filename"] for p in page["items"]]

        assert names(min_rating=3) == ["a.png", "b.png"]
        assert names(min_rating=2) == ["a.png", "b.png", "c.png"]
        assert names(flag="pick") == ["c.png"]
        assert names(flag="reject") == ["d.png"]
        assert names(flag="unflagged") == ["a.png", "b.png"]
        assert names(color_label="red") == ["c.png"]
        assert names(color_label="none") == ["a.png", "b.png", "d.png"]
        photo = client.get(f"/api/photos/{ids['c.png']}").json()
        assert (photo["rating"], photo["flag"], photo["color_label"]) == (2, "pick", "red")
        patch({"photo_ids": [ids["c.png"]], "flag": "none", "color_label": "none"})
        photo = client.get(f"/api/photos/{ids['c.png']}").json()
        assert (photo["flag"], photo["color_label"]) == (None, None)


def test_collections_span_libraries_and_clean_up(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        first = library_with(tmp_path, client, ["one.png", "two.png"], "first")
        second = library_with(tmp_path, client, ["three.png"], "second")
        created = client.post("/api/collections", json={"name": " Portfolio "}).json()
        assert created == {"id": created["id"], "name": "Portfolio", "photo_count": 0}
        assert client.post("/api/collections", json={"name": "Portfolio"}).status_code == 409
        assert client.post("/api/collections", json={"name": "  "}).status_code == 422
        cid = created["id"]
        added = client.post(
            f"/api/collections/{cid}/photos",
            json={"photo_ids": [first["one.png"], second["three.png"], "missing"]},
        )
        assert added.json()["photo_count"] == 2
        again = client.post(
            f"/api/collections/{cid}/photos", json={"photo_ids": [first["one.png"]]}
        )
        assert again.json()["photo_count"] == 2  # adding twice is harmless
        page = client.get(f"/api/collections/{cid}/photos").json()
        assert [p["filename"] for p in page["items"]] == ["one.png", "three.png"]
        removed = client.post(
            f"/api/collections/{cid}/photos/remove", json={"photo_ids": [first["one.png"]]}
        )
        assert removed.json()["photo_count"] == 1
        renamed = client.patch(f"/api/collections/{cid}", json={"name": "Best of"}).json()
        assert renamed["name"] == "Best of"
        client.delete(f"/api/libraries/{second['library']}")
        assert client.get("/api/collections").json()[0]["photo_count"] == 0  # cascade
        assert client.delete(f"/api/collections/{cid}").status_code == 204
        assert client.get(f"/api/collections/{cid}/photos").status_code == 404
        assert client.get(f"/api/photos/{first['two.png']}").status_code == 200  # photos kept


def test_renditions_serve_edits_and_report_staleness(tmp_path: Path) -> None:
    state = tmp_path / "state"
    with TestClient(create_app(Settings(data_dir=state), FakeEmbeddings())) as client:
        ids = library_with(tmp_path, client, ["shot.png"])
        photo_id = ids["shot.png"]
        original_thumb = client.get(f"/api/photos/{photo_id}/thumbnail").content
        edit = client.post(f"/api/photos/{photo_id}/edits", json={}).json()
        assert client.get("/api/renditions/stale").json() == []  # unedited: nothing to render
        edit = client.put(
            f"/api/edits/{edit['id']}",
            json={
                "settings": {"version": 2, "basic": {"exposure": 1}},
                "label": "Exposure +1.00",
                "base_revision": 0,
            },
        ).json()
        assert client.get(f"/api/photos/{photo_id}").json()["edited"] is True
        stale = client.get("/api/renditions/stale").json()
        assert stale == [{"edit_id": edit["id"], "photo_id": photo_id, "revision": 1}]

        url = f"/api/edits/{edit['id']}/rendition"
        assert (
            client.put(url, params={"revision": 1, "size": "thumb"}, content=b"png?").status_code
            == 400
        )
        assert (
            client.put(url, params={"revision": 5, "size": "thumb"}, content=jpeg()).status_code
            == 409
        )
        assert (
            client.put(
                url, params={"revision": 1, "size": "preview"}, content=jpeg("green")
            ).status_code
            == 204
        )
        assert (
            client.put(
                url, params={"revision": 1, "size": "thumb"}, content=jpeg("blue")
            ).status_code
            == 204
        )
        assert client.get("/api/renditions/stale").json() == []
        listed = client.get(f"/api/libraries/{ids['library']}/photos").json()["items"][0]
        served = client.get(listed["thumbnail_url"])
        assert served.content != original_thumb
        assert Image.open(BytesIO(served.content)).getpixel((5, 5))[2] > 150  # the blue rendition
        assert "r1" in listed["thumbnail_url"]  # cache-busting version includes the revision
        preview = client.get(listed["preview_url"]).content
        assert Image.open(BytesIO(preview)).getpixel((5, 5))[1] > 100  # the green preview

        client.put(
            f"/api/edits/{edit['id']}",
            json={
                "settings": {"version": 2, "basic": {"exposure": 2}},
                "label": "x",
                "base_revision": 1,
            },
        )
        assert client.get("/api/renditions/stale").json()[0]["revision"] == 2
        for _ in range(2):  # undo everything: the original thumbnail returns immediately
            client.post(f"/api/edits/{edit['id']}/undo")
        assert client.get(f"/api/photos/{photo_id}/thumbnail").content == original_thumb
        assert client.get(f"/api/photos/{photo_id}").json()["edited"] is False
        assert client.delete(f"/api/edits/{edit['id']}").status_code == 204
        assert not list((state / "renditions").glob("*.jpg"))
        assert client.get(f"/api/photos/{photo_id}/thumbnail").content == original_thumb


def test_apply_settings_to_many_photos(tmp_path: Path) -> None:
    with TestClient(create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())) as client:
        ids = library_with(tmp_path, client, ["a.png", "b.png"])
        existing = client.post(f"/api/photos/{ids['a.png']}/edits", json={}).json()
        existing = client.put(
            f"/api/edits/{existing['id']}",
            json={
                "settings": {"version": 2, "basic": {"exposure": 1}, "crop": {"angle": 3}},
                "label": "mine",
                "base_revision": 0,
            },
        ).json()
        body = {
            "photo_ids": [ids["a.png"], ids["b.png"]],
            "groups": ["basic"],
            "settings": {"version": 2, "basic": {"contrast": 30}, "crop": {"angle": -5}},
            "label": "Sync settings",
        }
        assert client.post("/api/edits/apply", json=body).json() == {"updated": 2}
        a = client.get(f"/api/edits/{existing['id']}").json()
        assert a["settings"]["basic"]["contrast"] == 30 and a["settings"]["basic"]["exposure"] == 0
        assert a["settings"]["crop"]["angle"] == 3  # groups not chosen are kept
        assert a["label"] == "Sync settings" and a["can_undo"]
        undone = client.post(f"/api/edits/{existing['id']}/undo").json()
        assert undone["settings"]["basic"]["exposure"] == 1
        b_edits = client.get(f"/api/photos/{ids['b.png']}/edits").json()
        assert len(b_edits) == 1 and b_edits[0]["settings"]["basic"]["contrast"] == 30
        assert client.post(
            "/api/edits/apply", json={**body, "photo_ids": [ids["b.png"]]}
        ).json() == {"updated": 0}  # already identical: no extra history
        assert client.post("/api/edits/apply", json={**body, "groups": ["lens"]}).status_code == 422
        names = [
            p["filename"]
            for p in client.get(
                f"/api/libraries/{ids['library']}/photos", params={"edited": True}
            ).json()["items"]
        ]
        assert names == ["a.png", "b.png"]
