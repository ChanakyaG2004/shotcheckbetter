from typing import Literal

from pydantic import BaseModel, Field

Device = Literal["auto", "mps", "cpu"]


class Preferences(BaseModel):
    device: Device = "auto"
    batch_size: int = Field(default=16, ge=1, le=128)


class PreferencesResponse(Preferences):
    # Fields fixed by an environment variable; the UI shows them read-only.
    locked: list[str] = []
    active_device: str | None = None
    model_status: str | None = None
