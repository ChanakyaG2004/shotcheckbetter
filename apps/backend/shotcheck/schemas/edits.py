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


class EditSettings(Strict):
    version: Literal[2] = 2
    basic: BasicSettings = BasicSettings()
    tone_curve: ToneCurve = ToneCurve()
    color_mixer: ColorMixer = ColorMixer()
    color_grading: ColorGrading = ColorGrading()
    detail: DetailSettings = DetailSettings()
    effects: EffectsSettings = EffectsSettings()
    crop: CropSettings = CropSettings()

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
    return EditSettings(detail=DetailSettings(sharpen_amount=40, color_noise=25))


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
