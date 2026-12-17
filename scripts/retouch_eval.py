"""Phase 0 evaluation: precise object removal with LaMa + SAM 2 on synthetic ground truth.

Each fixture draws a known object (pole, wires, cable) onto a licensed photo. Where an
object passes *behind* people or animals, their SAM 2 mask is pasted back on top, as in
a real photo. Because the clean photo is kept, removal quality is measured exactly.

Run after `npm run bundle:model`, one `npm run test:e2e` (fixtures), and the Phase 0
model download. Writes artifacts/retouch-eval/ (git-ignored).
"""

import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from time import perf_counter

import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "apps/backend"))

from shotcheck.ml.lama_model import LamaInpainter
from shotcheck.ml.sam2_model import Sam2Segmenter
from shotcheck.services.retouch import (
    RetouchSettings,
    dilate,
    remove_region,
)
from shotcheck.services.segmentation import Point

models = root / "build/models"
output = root / "artifacts/retouch-eval"
SS = 4  # supersampling for anti-aliased object edges


@dataclass
class Fixture:
    name: str
    photo: Path
    draw: str  # "pole" | "wires" | "cable"
    geometry: dict
    in_front: list[tuple[int, int]] = field(default_factory=list)  # clicks on occluders
    object_clicks: list[tuple[int, int]] = field(default_factory=list)  # user clicks on object


FIXTURES = [
    Fixture("pole-beside-couple", root / "apps/website/dist/images/couple.jpg", "pole",
            {"x": 522, "width": 18, "top": 120}, object_clicks=[(531, 300)]),
    Fixture("pole-behind-groom", root / "apps/website/dist/images/couple.jpg", "pole",
            {"x": 430, "width": 18, "top": 120}, in_front=[(450, 650), (250, 750)],
            object_clicks=[(439, 300), (439, 1080)]),
    Fixture("pole-behind-guests", root / "apps/website/dist/images/celebration.jpg", "pole",
            {"x": 290, "width": 16, "top": 0}, in_front=[(285, 330), (214, 430), (120, 400)],
            object_clicks=[(298, 120)]),
    Fixture("wires-over-building", root / "apps/website/dist/images/celebration.jpg", "wires",
            {"lines": [(30, 55, 3), (60, 95, 2)]}, object_clicks=[(550, 85), (550, 125)]),
    Fixture("pole-behind-dog", root / "artifacts/semantic-fixtures/dog.jpg", "pole",
            {"x": 1100, "width": 30, "top": 0}, in_front=[(700, 600)],
            object_clicks=[(1115, 150)]),
]


def object_layer(fixture: Fixture, size: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    """Return (RGB float, alpha float) at native size, anti-aliased by supersampling."""
    width, height = size
    W, H = width * SS, height * SS
    alpha = np.zeros((H, W), np.float32)
    color = np.zeros((H, W, 3), np.float32)
    g = fixture.geometry
    if fixture.draw == "pole":
        x0, x1 = g["x"] * SS, (g["x"] + g["width"]) * SS
        top = g["top"] * SS
        across = np.linspace(-1, 1, x1 - x0)
        shade = 70 + 110 * np.clip(np.cos(across * 1.3), 0, 1) ** 1.5  # cylinder shading
        alpha[top:, x0:x1] = 1
        color[top:, x0:x1] = np.stack([shade * 0.95, shade, shade * 1.05], -1)
    else:  # sagging wires across the frame
        xs = np.arange(W)
        for left_y, right_y, thickness in g["lines"]:
            sag = 30 * SS * np.sin(np.pi * xs / W)
            ys = (left_y + (right_y - left_y) * xs / W) * SS + sag
            for dy in range(-thickness * SS // 2, thickness * SS // 2 + 1):
                rows = np.clip(np.rint(ys + dy).astype(int), 0, H - 1)
                alpha[rows, xs] = 1
                color[rows, xs] = 35
    small = lambda a: np.asarray(
        Image.fromarray(a).resize((width, height), Image.Resampling.BOX), np.float32)
    alpha_small = small(alpha)
    rgb = np.stack([small(color[..., c]) for c in range(3)], -1)
    with np.errstate(invalid="ignore", divide="ignore"):
        rgb = np.where(alpha_small[..., None] > 0, rgb / np.maximum(alpha_small[..., None], 1e-6), 0)
    return rgb, alpha_small


def psnr(a: np.ndarray, b: np.ndarray) -> float:
    mse = float(np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2))
    return float("inf") if mse == 0 else 10 * np.log10(255**2 / mse)


def overlay(image: np.ndarray, mask: np.ndarray, color=(255, 40, 40)) -> np.ndarray:
    out = image.astype(np.float32).copy()
    out[mask] = 0.45 * out[mask] + 0.55 * np.array(color, np.float32)
    return out.astype(np.uint8)


def crop_view(images: list[np.ndarray], box: tuple[int, int, int, int]) -> Image.Image:
    top, left, bottom, right = box
    tiles = [Image.fromarray(i[top:bottom, left:right]) for i in images]
    h = 420
    tiles = [t.resize((max(1, round(t.width * h / t.height)), h)) for t in tiles]
    sheet = Image.new("RGB", (sum(t.width for t in tiles) + 8 * len(tiles), h), "white")
    x = 0
    for t in tiles:
        sheet.paste(t, (x, 0))
        x += t.width + 8
    return sheet


def main() -> None:
    output.mkdir(parents=True, exist_ok=True)
    lama = LamaInpainter(models / "big-lama.pt")
    sam = Sam2Segmenter(models / "sam2.1-hiera-small")
    settings = RetouchSettings()
    results = []
    for fixture in FIXTURES:
        clean = np.asarray(Image.open(fixture.photo).convert("RGB"))
        rgb, alpha = object_layer(fixture, (clean.shape[1], clean.shape[0]))
        composed = clean * (1 - alpha[..., None]) + rgb * alpha[..., None]
        front = np.zeros(alpha.shape, bool)
        for x, y in fixture.in_front:  # people/animals in front of the object
            front |= sam.segment(clean, [Point(x, y)]).mask
        composed[front] = clean[front]
        photo = np.clip(np.rint(composed), 0, 255).astype(np.uint8)
        truth = (alpha > 0.01) & ~front  # visible object pixels

        # UI model (best in Phase 0 comparison): the user drags a box around the object,
        # may click on it, and clicks the people/animals to keep. Keep clicks are negative
        # points for SAM and their masks become the protected area.
        keep_clicks = [Point(x, y, include=False) for x, y in fixture.in_front]
        rows_, cols_ = np.nonzero(alpha > 0.01)
        box = (cols_.min() - 4, rows_.min() - 4, cols_.max() + 4, rows_.max() + 4)
        started = perf_counter()
        clicked = sam.segment(
            photo, [Point(x, y) for x, y in fixture.object_clicks] + keep_clicks, box=box)
        protect = np.zeros(alpha.shape, bool)
        for x, y in fixture.in_front:
            protect |= sam.segment(photo, [Point(x, y)]).mask
        sam_ms = (perf_counter() - started) * 1000
        iou = float((clicked.mask & truth).sum() / max(1, (clicked.mask | truth).sum()))

        row = {"fixture": fixture.name, "size": list(photo.shape[:2]), "sam_ms": round(sam_ms),
               "sam_score": round(clicked.score, 3), "sam_iou_vs_truth": round(iou, 3),
               "sam_pixels_on_occluders": int((clicked.mask & front).sum())}
        for label, mask, keep in (("truth_mask", truth, None),
                                  ("truth_mask_protected", truth, protect),
                                  ("sam_mask", clicked.mask, protect)):
            started = perf_counter()
            result = remove_region(photo, mask, lama, settings, protect=keep)
            elapsed = (perf_counter() - started) * 1000
            outside = ~result.changed
            identical = bool(np.array_equal(result.image[outside], photo[outside]))
            assert identical, f"I1 violated for {fixture.name} / {label}"
            if keep is not None:
                assert not ((result.image != photo).any(-1) & keep).any(), "protected pixel changed"
            region = dilate(truth, 2)
            row[label] = {
                "remove_ms": round(elapsed),
                "i1_outside_identical": identical,
                "changed_pixels": int(result.changed.sum()),
                "occluder_pixels_changed": int(((result.image != photo).any(-1) & front).sum()),
                "protected_pixels_changed": int(((result.image != photo).any(-1) & keep).sum())
                if keep is not None else None,
                "psnr_object_region_vs_clean": round(psnr(result.image[region], clean[region]), 2),
                "psnr_before_removal": round(psnr(photo[region], clean[region]), 2),
            }
            if label == "sam_mask":
                # What the raw model does outside the mask if its output were used directly.
                top, left, bottom, right = result.crop
                raw = lama.inpaint(photo[top:bottom, left:right].copy(),
                                   dilate(mask, settings.grow_px)[top:bottom, left:right].copy())
                drift = np.abs(raw.astype(int) - photo[top:bottom, left:right].astype(int)).max(-1)
                untouched = ~result.changed[top:bottom, left:right]
                row["raw_model_pixels_changed_outside_mask_pct"] = round(
                    float((drift[untouched] > 2).mean() * 100), 2)
                rows, cols = np.nonzero(result.changed)
                pad = 60
                box = (max(0, rows.min() - pad), max(0, cols.min() - pad),
                       min(photo.shape[0], rows.max() + pad), min(photo.shape[1], cols.max() + pad))
                diff = (np.abs(result.image.astype(int) - photo.astype(int)) * 4).clip(0, 255)
                crop_view([photo, overlay(photo, mask), result.image,
                           diff.astype(np.uint8), clean], box).save(output / f"{fixture.name}.jpg")
                Image.fromarray(result.image).save(output / f"{fixture.name}-result.png")
        results.append(row)
        print(json.dumps(row))
    (output / "results.json").write_text(json.dumps(
        {"device": {"lama": lama.device, "sam": sam.device}, "fixtures": results}, indent=2))
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
