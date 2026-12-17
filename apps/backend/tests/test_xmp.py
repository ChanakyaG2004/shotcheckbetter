from pathlib import Path

from conftest import FakeEmbeddings
from fastapi.testclient import TestClient
from PIL import Image
from test_improvements import add_library, reindex

from shotcheck.core.config import Settings
from shotcheck.main import create_app
from shotcheck.schemas.edits import EditSettings
from shotcheck.services.xmp import from_xmp, is_ours, to_xmp

LIGHTROOM = """<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    crs:Exposure2012="+0.65" crs:Contrast2012="+12" crs:Highlights2012="-48" crs:Shadows2012="+31"
    crs:Texture="+10" crs:Dehaze="+5" crs:Vibrance="+18" crs:HueAdjustmentBlue="-12"
    crs:SaturationAdjustmentOrange="+20" crs:ColorGradeShadowHue="220" crs:ColorGradeShadowSat="15"
    crs:Sharpness="40" crs:PostCropVignetteAmount="-20" crs:HasCrop="True" crs:CropLeft="0.1"
    crs:CropTop="0.05" crs:CropRight="0.9" crs:CropBottom="0.95" crs:CropAngle="1.5"
    crs:PerspectiveVertical="+25" crs:LensManualDistortionAmount="+8"
    crs:Exposure2012Extra="ignored">
   <crs:Clarity2012>+22</crs:Clarity2012>
   <crs:ToneCurvePV2012><rdf:Seq>
    <rdf:li>0, 0</rdf:li><rdf:li>64, 50</rdf:li><rdf:li>255, 255</rdf:li>
   </rdf:Seq></crs:ToneCurvePV2012>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>"""


def test_shotcheck_round_trip_is_lossless_including_masks() -> None:
    settings = EditSettings.model_validate(
        {
            "basic": {"exposure": 0.7, "temperature": -12},
            "transform": {"vertical": 20},
            "masks": [
                {
                    "id": "m1",
                    "name": "Sky",
                    "components": [{"kind": "linear", "start": [0.5, 0], "end": [0.5, 0.4]}],
                    "adjustments": {"exposure": -0.5},
                }
            ],
        }
    )
    text = to_xmp(settings)
    assert (
        is_ours(text)
        and 'crs:Exposure2012="+0.7"' in text
        and 'crs:PerspectiveVertical="+20"' in text
    )
    assert from_xmp(text) == settings


def test_reads_lightroom_sidecars() -> None:
    assert not is_ours(LIGHTROOM)
    s = from_xmp(LIGHTROOM)
    assert s.basic.exposure == 0.65 and s.basic.highlights == -48 and s.basic.clarity == 22
    assert s.color_mixer.blue.hue == -12 and s.color_mixer.orange.saturation == 20
    assert s.color_grading.shadows.hue == 220 and s.detail.sharpen_amount == 40
    assert (s.crop.left, s.crop.bottom, s.crop.angle) == (0.1, 0.95, 1.5)
    assert s.transform.vertical == 25 and s.lens.distortion == 8
    assert [(round(p.x * 255), round(p.y * 255)) for p in s.tone_curve.rgb] == [
        (0, 0),
        (64, 50),
        (255, 255),
    ]


def test_sidecars_are_written_beside_originals_but_never_over_other_apps(tmp_path: Path) -> None:
    folder = tmp_path / "photos"
    folder.mkdir()
    Image.new("RGB", (64, 48), (120, 90, 60)).save(folder / "a.jpg")
    Image.new("RGB", (64, 48), (60, 90, 120)).save(folder / "b.jpg")
    (folder / "b.xmp").write_text(LIGHTROOM)
    app = create_app(Settings(data_dir=tmp_path / "state"), FakeEmbeddings())
    with TestClient(app) as client:
        library = add_library(client, folder)
        reindex(client, library)
        photos = {
            p["filename"]: p["id"]
            for p in client.get(f"/api/libraries/{library}/photos").json()["items"]
        }
        a, b = photos["a.jpg"], photos["b.jpg"]
        assert client.get(f"/api/photos/{a}/xmp").json() == {
            "name": "a.xmp",
            "exists": False,
            "ours": False,
        }
        edit = client.post(f"/api/photos/{a}/edits", json={}).json()
        client.put(
            f"/api/edits/{edit['id']}",
            json={
                "settings": {"version": 2, "basic": {"exposure": 1}},
                "label": "Exposure",
                "base_revision": 0,
            },
        )
        assert client.post(f"/api/edits/{edit['id']}/xmp").status_code == 200
        written = (folder / "a.xmp").read_text()
        assert 'crs:Exposure2012="+1"' in written
        assert client.get(f"/api/photos/{a}/xmp").json()["ours"] is True
        assert client.post(f"/api/edits/{edit['id']}/xmp").status_code == 200  # ours: may update
        assert client.get(f"/api/edits/{edit['id']}/xmp").text == written

        other = client.post(f"/api/photos/{b}/edits", json={}).json()
        refused = client.post(f"/api/edits/{other['id']}/xmp")
        assert refused.status_code == 409 and "another app" in refused.json()["detail"]
        assert (folder / "b.xmp").read_text() == LIGHTROOM  # untouched
        imported = client.post(f"/api/photos/{b}/xmp/import")
        assert imported.status_code == 201
        body = imported.json()
        assert body["name"] == "From XMP" and body["settings"]["basic"]["exposure"] == 0.65
        assert len(client.get(f"/api/photos/{b}/edits").json()) == 2  # existing version kept
        assert (
            client.post(f"/api/photos/{a}/xmp/import").json()["settings"]["basic"]["exposure"] == 1
        )
        (folder / "a.xmp").unlink()
        assert client.post(f"/api/photos/{a}/xmp/import").status_code == 404
