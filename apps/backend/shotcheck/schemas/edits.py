from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def slider(minimum: float = -100, maximum: float = 100) -> float:
    return Field(default=0, ge=minimum, le=maximum)  # type: ignore[no-any-return]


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
    vibrance: float = slider()
    saturation: float = slider()


class CropSettings(Strict):
    """Normalised crop rectangle (0..1 of the rotated image) and straighten angle."""

    left: float = Field(default=0, ge=0, le=1)
    top: float = Field(default=0, ge=0, le=1)
    right: float = Field(default=1, ge=0, le=1)
    bottom: float = Field(default=1, ge=0, le=1)
    angle: float = Field(default=0, ge=-45, le=45)

    @model_validator(mode="after")
    def has_area(self) -> "CropSettings":
        if self.right - self.left < 0.01 or self.bottom - self.top < 0.01:
            raise ValueError("Crop must keep part of the photo.")
        return self


class EditSettings(Strict):
    version: Literal[1] = 1
    basic: BasicSettings = BasicSettings()
    crop: CropSettings = CropSettings()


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
