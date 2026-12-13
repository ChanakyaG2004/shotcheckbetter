"""XMP sidecars for compatibility with other raw editors.

Writing maps every setting that has an Adobe Camera Raw (``crs:``) equivalent and embeds
ShotCheck's complete settings (masks, removals included) under its own namespace, so a
ShotCheck → sidecar → ShotCheck round trip is lossless. Reading prefers ShotCheck's own data
and otherwise maps the ``crs:`` fields. The slider *names* match; the underlying image maths
differ between editors, so looks transfer approximately, not pixel for pixel.
"""

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from xml.sax.saxutils import quoteattr

from shotcheck.core.errors import AppError
from shotcheck.schemas.edits import EditSettings

CRS = "http://ns.adobe.com/camera-raw-settings/1.0/"
RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#"
SHOTCHECK = "https://shotcheck.app/ns/xmp/1.0/"
MAX_SIDECAR = 2 * 1024 * 1024
BANDS = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"]
ADOBE_BANDS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"]

# (crs name, settings group, key). Values are copied as numbers.
SCALARS: list[tuple[str, str, str]] = [
    ("Exposure2012", "basic", "exposure"),
    ("Contrast2012", "basic", "contrast"),
    ("Highlights2012", "basic", "highlights"),
    ("Shadows2012", "basic", "shadows"),
    ("Whites2012", "basic", "whites"),
    ("Blacks2012", "basic", "blacks"),
    ("Texture", "basic", "texture"),
    ("Clarity2012", "basic", "clarity"),
    ("Dehaze", "basic", "dehaze"),
    ("Vibrance", "basic", "vibrance"),
    ("Saturation", "basic", "saturation"),
    ("IncrementalTemperature", "basic", "temperature"),
    ("IncrementalTint", "basic", "tint"),
    ("ParametricShadows", "tone_curve", "shadows"),
    ("ParametricDarks", "tone_curve", "darks"),
    ("ParametricLights", "tone_curve", "lights"),
    ("ParametricHighlights", "tone_curve", "highlights"),
    ("Sharpness", "detail", "sharpen_amount"),
    ("SharpenRadius", "detail", "sharpen_radius"),
    ("SharpenDetail", "detail", "sharpen_detail"),
    ("SharpenEdgeMasking", "detail", "sharpen_masking"),
    ("LuminanceSmoothing", "detail", "luminance_noise"),
    ("ColorNoiseReduction", "detail", "color_noise"),
    ("PostCropVignetteAmount", "effects", "vignette_amount"),
    ("PostCropVignetteMidpoint", "effects", "vignette_midpoint"),
    ("PostCropVignetteRoundness", "effects", "vignette_roundness"),
    ("PostCropVignetteFeather", "effects", "vignette_feather"),
    ("PostCropVignetteHighlightContrast", "effects", "vignette_highlights"),
    ("GrainAmount", "effects", "grain_amount"),
    ("GrainSize", "effects", "grain_size"),
    ("GrainFrequency", "effects", "grain_roughness"),
    ("ColorGradeBlending", "color_grading", "blending"),
    ("SplitToningBalance", "color_grading", "balance"),
    ("LensManualDistortionAmount", "lens", "distortion"),
    ("VignetteAmount", "lens", "vignetting"),
    ("VignetteMidpoint", "lens", "vignette_midpoint"),
    ("PerspectiveVertical", "transform", "vertical"),
    ("PerspectiveHorizontal", "transform", "horizontal"),
    ("PerspectiveRotate", "transform", "rotate"),
    ("PerspectiveAspect", "transform", "aspect"),
    ("PerspectiveScale", "transform", "scale"),
    ("PerspectiveX", "transform", "offset_x"),
    ("PerspectiveY", "transform", "offset_y"),
]
SPLITS = [
    ("ParametricShadowSplit", "split_shadows"),
    ("ParametricMidtoneSplit", "split_midtones"),
    ("ParametricHighlightSplit", "split_highlights"),
]
WHEELS = [
    ("Shadow", "shadows"),
    ("Midtone", "midtones"),
    ("Highlight", "highlights"),
    ("Global", "global"),
]
CURVES = [
    ("ToneCurvePV2012", "rgb"),
    ("ToneCurvePV2012Red", "red"),
    ("ToneCurvePV2012Green", "green"),
    ("ToneCurvePV2012Blue", "blue"),
]


def _number(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return f"+{text}" if value > 0 else text


def to_xmp(settings: EditSettings) -> str:
    data = settings.model_dump(by_alias=True)
    attributes: dict[str, str] = {"crs:Version": "15.0", "crs:ProcessVersion": "11.0"}
    for name, group, key in SCALARS:
        attributes[f"crs:{name}"] = _number(data[group][key])
    for name, key in SPLITS:
        attributes[f"crs:{name}"] = str(round(data["tone_curve"][key] * 100))
    for adobe, band in zip(ADOBE_BANDS, BANDS, strict=True):
        hsl = data["color_mixer"][band]
        attributes[f"crs:HueAdjustment{adobe}"] = _number(hsl["hue"])
        attributes[f"crs:SaturationAdjustment{adobe}"] = _number(hsl["saturation"])
        attributes[f"crs:LuminanceAdjustment{adobe}"] = _number(hsl["luminance"])
    for adobe, wheel in WHEELS:
        grade = data["color_grading"][wheel]
        attributes[f"crs:ColorGrade{adobe}Hue"] = str(round(grade["hue"]))
        attributes[f"crs:ColorGrade{adobe}Sat"] = str(round(grade["saturation"]))
        attributes[f"crs:ColorGrade{adobe}Lum"] = _number(grade["luminance"])
    crop = data["crop"]
    # Adobe's crop is in the photo's stored orientation; ours is after rotation/flip, so it
    # maps directly only for unrotated, unflipped photos (the full settings below are exact).
    if crop["rotation"] == 0 and not crop["flip_horizontal"]:
        has_crop = (crop["left"], crop["top"], crop["right"], crop["bottom"]) != (
            0,
            0,
            1,
            1,
        ) or crop["angle"]
        attributes.update(
            {
                "crs:HasCrop": "True" if has_crop else "False",
                "crs:CropLeft": f"{crop['left']:.6f}",
                "crs:CropTop": f"{crop['top']:.6f}",
                "crs:CropRight": f"{crop['right']:.6f}",
                "crs:CropBottom": f"{crop['bottom']:.6f}",
                "crs:CropAngle": _number(crop["angle"]),
            }
        )
    attributes["shotcheck:Settings"] = settings.dump()
    curves = "".join(
        f"\n   <crs:{name}><rdf:Seq>"
        + "".join(
            f"<rdf:li>{round(p['x'] * 255)}, {round(p['y'] * 255)}</rdf:li>"
            for p in data["tone_curve"][key]
        )
        + f"</rdf:Seq></crs:{name}>"
        for name, key in CURVES
    )
    attrs = "".join(f"\n    {name}={quoteattr(value)}" for name, value in attributes.items())
    return (
        '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="ShotCheck">\n'
        f' <rdf:RDF xmlns:rdf="{RDF}">\n'
        f'  <rdf:Description rdf:about=""\n    xmlns:crs="{CRS}"\n'
        f'    xmlns:shotcheck="{SHOTCHECK}"{attrs}>'
        f"{curves}\n  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n"
    )


def _fields(text: str) -> tuple[dict[str, str], dict[str, list[str]], str | None]:
    """crs: attributes/elements, crs: sequences, and ShotCheck's embedded settings."""
    try:
        root = ET.fromstring(text)
    except ET.ParseError as error:
        raise AppError("The XMP sidecar is not valid XML.", 422) from error
    values: dict[str, str] = {}
    sequences: dict[str, list[str]] = {}
    ours: str | None = None
    for element in root.iter():
        for name, value in element.attrib.items():
            if name.startswith(f"{{{CRS}}}"):
                values[name[len(CRS) + 2 :]] = value
            elif name == f"{{{SHOTCHECK}}}Settings":
                ours = value
        if element.tag.startswith(f"{{{CRS}}}"):
            name = element.tag[len(CRS) + 2 :]
            items = [li.text or "" for li in element.iter(f"{{{RDF}}}li")]
            if items:
                sequences[name] = items
            elif element.text and element.text.strip():
                values[name] = element.text.strip()
        elif element.tag == f"{{{SHOTCHECK}}}Settings" and element.text:
            ours = element.text
    return values, sequences, ours


def is_ours(text: str) -> bool:
    return _fields(text)[2] is not None


def from_xmp(text: str) -> EditSettings:
    values, sequences, ours = _fields(text)
    if ours is not None:
        return EditSettings.model_validate(json.loads(ours))
    data: dict[str, Any] = EditSettings().model_dump(by_alias=True)

    def number(name: str) -> float | None:
        try:
            return float(values[name])
        except (KeyError, ValueError):
            return None

    def put(group: dict[str, Any], key: str, value: float | None, lo: float, hi: float) -> None:
        if value is not None:
            group[key] = min(hi, max(lo, value))

    limits = {
        "exposure": (-5, 5),
        "sharpen_amount": (0, 150),
        "sharpen_radius": (0.5, 3),
        "rotate": (-10, 10),
        "scale": (50, 150),
        "vignette_midpoint": (0, 100),
        "vignette_feather": (0, 100),
        "vignette_highlights": (0, 100),
        "grain_amount": (0, 100),
        "grain_size": (0, 100),
        "grain_roughness": (0, 100),
        "blending": (0, 100),
        "sharpen_detail": (0, 100),
        "sharpen_masking": (0, 100),
        "luminance_noise": (0, 100),
        "color_noise": (0, 100),
    }
    for name, group, key in SCALARS:
        put(data[group], key, number(name), *limits.get(key, (-100, 100)))
    for name, key in SPLITS:
        value = number(name)
        bounds = {
            "split_shadows": (0.05, 0.45),
            "split_midtones": (0.3, 0.7),
            "split_highlights": (0.55, 0.95),
        }[key]
        put(data["tone_curve"], key, None if value is None else value / 100, *bounds)
    for adobe, band in zip(ADOBE_BANDS, BANDS, strict=True):
        for prefix, key in (
            ("Hue", "hue"),
            ("Saturation", "saturation"),
            ("Luminance", "luminance"),
        ):
            put(data["color_mixer"][band], key, number(f"{prefix}Adjustment{adobe}"), -100, 100)
    for adobe, wheel in WHEELS:
        put(data["color_grading"][wheel], "hue", number(f"ColorGrade{adobe}Hue"), 0, 360)
        put(data["color_grading"][wheel], "saturation", number(f"ColorGrade{adobe}Sat"), 0, 100)
        put(data["color_grading"][wheel], "luminance", number(f"ColorGrade{adobe}Lum"), -100, 100)
    for name, key in CURVES:
        points = []
        for item in sequences.get(name, []):
            try:
                x, y = (float(part) for part in item.split(","))
            except ValueError:
                continue
            points.append({"x": min(1, max(0, x / 255)), "y": min(1, max(0, y / 255))})
        points = sorted({p["x"]: p for p in points}.values(), key=lambda p: p["x"])
        if 2 <= len(points) <= 16:
            data["tone_curve"][key] = points
    if values.get("HasCrop", "").lower() == "true":
        crop = {k: number(f"Crop{k.title()}") for k in ("left", "top", "right", "bottom")}
        if all(v is not None for v in crop.values()):
            data["crop"].update({k: min(1, max(0, v)) for k, v in crop.items() if v is not None})
        put(data["crop"], "angle", number("CropAngle"), -45, 45)
    try:
        return EditSettings.model_validate(data)
    except ValueError as error:
        raise AppError("The XMP sidecar has settings ShotCheck cannot use.", 422) from error


def sidecar_path(original: Path) -> Path:
    """``photo.xmp`` beside ``photo.CR3`` (the convention other raw editors use)."""
    for candidate in (original.with_suffix(".xmp"), original.with_suffix(".XMP")):
        if candidate.exists():
            return candidate
    return original.with_suffix(".xmp")


def read_sidecar(path: Path) -> str:
    if path.stat().st_size > MAX_SIDECAR:
        raise AppError("The XMP sidecar is too large.", 422)
    return path.read_text(encoding="utf-8", errors="replace")


def write_sidecar(path: Path, settings: EditSettings) -> None:
    """Write atomically; never replace a sidecar another application wrote."""
    if path.exists() and not is_ours(read_sidecar(path)):
        raise AppError(
            f"{path.name} was written by another app. ShotCheck will not overwrite it.", 409
        )
    temporary = path.with_name(f".{path.name}.shotcheck-tmp")
    try:
        temporary.write_text(to_xmp(settings), encoding="utf-8")
        temporary.replace(path)
    except OSError as error:
        temporary.unlink(missing_ok=True)
        raise AppError(f"Could not write {path.name}: {error.strerror or error}.", 403) from error
