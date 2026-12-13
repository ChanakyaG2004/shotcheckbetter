from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def slider(minimum: float = -100, maximum: float = 100, default: float = 0) -> Any:
    return Field(default=default, ge=minimum, le=maximum)


class BasicSettings(Strict):
    """Global adjustments. Units follow familiar raw-editor conventions."""

    temperature: float = slider()  # relative: negative cooler, positive warmer
    tint: float = slider()  # negative green, positive magenta
    exposure: float = slider(-5, 5)  # stops
    contrast: float = slider()
    highlights: float = slider()
    shadows: float = slider()
    whites: float = slider()
    blacks: float = slider()
    texture: float = slider()
    clarity: float = slider()
    dehaze: float = slider()
    vibrance: float = slider()
    saturation: float = slider()


class CurvePoint(Strict):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


IDENTITY_CURVE = [CurvePoint(x=0, y=0), CurvePoint(x=1, y=1)]


class ToneCurve(Strict):
    # Parametric regions, each -100..100, and the three region boundaries.
    highlights: float = slider()
    lights: float = slider()
    darks: float = slider()
    shadows: float = slider()
    split_shadows: float = Field(default=0.25, ge=0.05, le=0.45)
    split_midtones: float = Field(default=0.5, ge=0.3, le=0.7)
    split_highlights: float = Field(default=0.75, ge=0.55, le=0.95)
    # Point curves (encoded 0..1 in, 0..1 out): composite RGB, then each channel.
    rgb: list[CurvePoint] = Field(default_factory=lambda: list(IDENTITY_CURVE))
    red: list[CurvePoint] = Field(default_factory=lambda: list(IDENTITY_CURVE))
    green: list[CurvePoint] = Field(default_factory=lambda: list(IDENTITY_CURVE))
    blue: list[CurvePoint] = Field(default_factory=lambda: list(IDENTITY_CURVE))

    @field_validator("rgb", "red", "green", "blue")
    @classmethod
    def valid_curve(cls, points: list[CurvePoint]) -> list[CurvePoint]:
        if not 2 <= len(points) <= 16:
            raise ValueError("A curve needs 2 to 16 points.")
        xs = [point.x for point in points]
        if xs != sorted(xs) or len(set(xs)) != len(xs):
            raise ValueError("Curve points must have increasing x values.")
        return points


class HslBand(Strict):
    hue: float = slider()
    saturation: float = slider()
    luminance: float = slider()


class ColorMixer(Strict):
    red: HslBand = HslBand()
    orange: HslBand = HslBand()
    yellow: HslBand = HslBand()
    green: HslBand = HslBand()
    aqua: HslBand = HslBand()
    blue: HslBand = HslBand()
    purple: HslBand = HslBand()
    magenta: HslBand = HslBand()


class GradeWheel(Strict):
    hue: float = Field(default=0, ge=0, le=360)
    saturation: float = Field(default=0, ge=0, le=100)
    luminance: float = slider()


class ColorGrading(Strict):
    shadows: GradeWheel = GradeWheel()
    midtones: GradeWheel = GradeWheel()
    highlights: GradeWheel = GradeWheel()
    global_: GradeWheel = Field(default=GradeWheel(), alias="global")
    blending: float = Field(default=50, ge=0, le=100)
    balance: float = slider()

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class DetailSettings(Strict):
    sharpen_amount: float = Field(default=0, ge=0, le=150)
    sharpen_radius: float = Field(default=1.0, ge=0.5, le=3.0)
    sharpen_detail: float = Field(default=25, ge=0, le=100)
    sharpen_masking: float = Field(default=0, ge=0, le=100)
    luminance_noise: float = Field(default=0, ge=0, le=100)
    color_noise: float = Field(default=0, ge=0, le=100)


class EffectsSettings(Strict):
    vignette_amount: float = slider()
    vignette_midpoint: float = Field(default=50, ge=0, le=100)
    vignette_roundness: float = slider()
    vignette_feather: float = Field(default=50, ge=0, le=100)
    vignette_highlights: float = Field(default=0, ge=0, le=100)
    grain_amount: float = Field(default=0, ge=0, le=100)
    grain_size: float = Field(default=25, ge=0, le=100)
    grain_roughness: float = Field(default=50, ge=0, le=100)


class LensSettings(Strict):
    """Manual lens corrections, in the photo's own (source) geometry."""

    distortion: float = slider()  # positive corrects barrel, negative pincushion
    vignetting: float = slider()  # positive brightens dark corners
    vignette_midpoint: float = Field(default=50, ge=0, le=100)
    ca_red: float = slider()  # lateral chromatic aberration: red/cyan fringe
    ca_blue: float = slider()  # blue/yellow fringe


class TransformSettings(Strict):
    """Perspective correction and transform, applied to the oriented photo before the crop."""

    vertical: float = slider()  # keystone: positive fixes lines converging upwards
    horizontal: float = slider()
    rotate: float = Field(default=0, ge=-10, le=10)  # degrees
    aspect: float = slider()  # positive stretches vertically
    scale: float = Field(default=100, ge=50, le=150)  # percent
    offset_x: float = slider()
    offset_y: float = slider()


class CropSettings(Strict):
    """Normalised crop rectangle (0..1 of the oriented, straightened frame)."""

    left: float = Field(default=0, ge=0, le=1)
    top: float = Field(default=0, ge=0, le=1)
    right: float = Field(default=1, ge=0, le=1)
    bottom: float = Field(default=1, ge=0, le=1)
    angle: float = Field(default=0, ge=-45, le=45)
    rotation: Literal[0, 90, 180, 270] = 0  # clockwise quarter turns, applied before crop
    flip_horizontal: bool = False

    @model_validator(mode="after")
    def has_area(self) -> "CropSettings":
        if self.right - self.left < 0.01 or self.bottom - self.top < 0.01:
            raise ValueError("Crop must keep part of the photo.")
        return self


# ---- Masks (local adjustments). Geometry is in *source* space: u, v in 0..1 of the
# unrotated, uncropped photo; sizes are fractions of the photo's long edge, so masks stay
# attached to the content through crop, straighten, rotate, and flip.
Unit = Field(ge=0, le=1)


class BrushStroke(Strict):
    points: list[tuple[float, float]] = Field(min_length=1, max_length=5000)
    size: float = Field(gt=0, le=0.5)  # radius, fraction of the long edge
    feather: float = Field(default=50, ge=0, le=100)
    flow: float = Field(default=100, ge=1, le=100)
    erase: bool = False

    @field_validator("points")
    @classmethod
    def in_range(cls, points: list[tuple[float, float]]) -> list[tuple[float, float]]:
        if any(not (-0.5 <= u <= 1.5 and -0.5 <= v <= 1.5) for u, v in points):
            raise ValueError("Brush points must lie on or near the photo.")
        return points


class MaskComponent(Strict):
    kind: Literal["brush", "linear", "radial", "bitmap"]
    mode: Literal["add", "subtract", "intersect"] = "add"
    strokes: list[BrushStroke] = Field(default_factory=list, max_length=500)
    start: tuple[float, float] | None = None  # linear: fully applied at start…
    end: tuple[float, float] | None = None  # …fading to nothing at end
    center: tuple[float, float] | None = None  # radial
    radius_x: float = Field(default=0.2, gt=0, le=2)
    radius_y: float = Field(default=0.2, gt=0, le=2)
    angle: float = Field(default=0, ge=-180, le=180)
    feather: float = Field(default=50, ge=0, le=100)
    inside: bool = True  # radial: apply inside (True) or outside the ellipse
    asset: str | None = Field(default=None, pattern=r"^[0-9a-f]{24}$")  # bitmap mask file
    label: str = Field(default="", max_length=120)  # e.g. "Subject", "Describe: the pole"

    @model_validator(mode="after")
    def complete(self) -> "MaskComponent":
        needed = {"linear": ("start", "end"), "radial": ("center",), "bitmap": ("asset",)}
        for name in needed.get(self.kind, ()):
            if getattr(self, name) is None:
                raise ValueError(f"A {self.kind} mask needs {name}.")
        return self


class LocalAdjustments(Strict):
    exposure: float = slider(-4, 4)
    contrast: float = slider()
    highlights: float = slider()
    shadows: float = slider()
    whites: float = slider()
    blacks: float = slider()
    temperature: float = slider()
    tint: float = slider()
    saturation: float = slider()
    clarity: float = slider()
    texture: float = slider()
    dehaze: float = slider()
    sharpness: float = slider()


class MaskLayer(Strict):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    name: str = Field(default="Mask", min_length=1, max_length=80)
    enabled: bool = True
    invert: bool = False
    amount: float = Field(default=100, ge=0, le=100)
    components: list[MaskComponent] = Field(default_factory=list, max_length=50)
    adjustments: LocalAdjustments = LocalAdjustments()


Asset = Field(pattern=r"^[0-9a-f]{24}$")


class RetouchVariant(Strict):
    """One generated fill: an RGB patch and its blend weights over ``box`` (source-normalised
    u0, v0, u1, v1 of the full-resolution photo). Linear value = linear(patch) × scale."""

    patch: str = Asset
    alpha: str = Asset
    box: tuple[float, float, float, float]
    scale: float = Field(default=1, ge=1, le=1000)

    @field_validator("box")
    @classmethod
    def valid_box(cls, box: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
        u0, v0, u1, v1 = box
        if not (0 <= u0 < u1 <= 1 and 0 <= v0 < v1 <= 1):
            raise ValueError("A retouch box must lie inside the photo.")
        return box


class RetouchLayer(Strict):
    """An AI removal. Applied to the photo itself, before crop and every adjustment."""

    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    name: str = Field(default="Remove", min_length=1, max_length=80)
    enabled: bool = True
    components: list[MaskComponent] = Field(default_factory=list, max_length=50)  # the selection
    protect_subjects: bool = True
    variants: list[RetouchVariant] = Field(min_length=1, max_length=3)
    selected: int = Field(default=0, ge=0)
    model: str = Field(default="", max_length=80)

    @model_validator(mode="after")
    def selected_exists(self) -> "RetouchLayer":
        if self.selected >= len(self.variants):
            raise ValueError("The selected variant does not exist.")
        return self


class EditSettings(Strict):
    version: Literal[2] = 2
    # Base look applied before the sliders (sliders stay at 0): RAW files start on "standard",
    # display-referred files (and edits made before profiles existed) on "neutral".
    profile: Literal["neutral", "standard", "vivid"] = "neutral"
    basic: BasicSettings = BasicSettings()
    tone_curve: ToneCurve = ToneCurve()
    color_mixer: ColorMixer = ColorMixer()
    color_grading: ColorGrading = ColorGrading()
    detail: DetailSettings = DetailSettings()
    effects: EffectsSettings = EffectsSettings()
    crop: CropSettings = CropSettings()
    lens: LensSettings = LensSettings()
    transform: TransformSettings = TransformSettings()
    masks: list[MaskLayer] = Field(default_factory=list, max_length=8)
    retouch: list[RetouchLayer] = Field(default_factory=list, max_length=16)

    @field_validator("masks", "retouch")
    @classmethod
    def unique_ids(cls, masks: list[Any]) -> list[Any]:
        ids = [mask.id for mask in masks]
        if len(ids) != len(set(ids)):
            raise ValueError("Layer ids must be unique.")
        return masks

    @model_validator(mode="before")
    @classmethod
    def upgrade(cls, data: Any) -> Any:
        """Version 1 had only basic and crop; every other group starts at defaults."""
        if isinstance(data, dict) and data.get("version") == 1:
            return {**data, "version": 2}
        return data

    def dump(self) -> str:
        return self.model_dump_json(by_alias=True)


def raw_defaults() -> EditSettings:
    """Starting point for camera RAW files: capture sharpening and colour noise reduction,
    as raw developers apply by default. Display-referred files start at identity."""
    return EditSettings(
        profile="standard", detail=DetailSettings(sharpen_amount=40, color_noise=25)
    )


class EditCreate(Strict):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    copy_from: str | None = None  # edit id to duplicate (virtual copy)


class EditUpdate(Strict):
    settings: EditSettings
    label: str = Field(min_length=1, max_length=200)
    base_revision: int = Field(ge=0)  # optimistic concurrency: the revision being edited


class EditRename(Strict):
    name: str = Field(min_length=1, max_length=200)


class EditResponse(BaseModel):
    id: str
    photo_id: str
    name: str
    revision: int
    latest_revision: int
    label: str
    settings: EditSettings
    can_undo: bool
    can_redo: bool

    @field_serializer("settings")
    def serialize_settings(self, value: EditSettings) -> dict[str, Any]:
        return value.model_dump(by_alias=True)


class HistoryEntry(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    revision: int
    label: str
    created_at: datetime

    @field_serializer("created_at")
    def serialize_date(self, value: datetime) -> str:
        return value.replace(tzinfo=UTC).isoformat()


class HistoryResponse(BaseModel):
    current: int
    entries: list[HistoryEntry]
