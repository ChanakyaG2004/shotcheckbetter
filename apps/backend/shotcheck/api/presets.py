import json
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from shotcheck.core.errors import AppError
from shotcheck.db.models import Preset
from shotcheck.schemas.edits import EditSettings

router = APIRouter(prefix="/api/presets", tags=["presets"])
Group = Literal[
    "basic",
    "tone_curve",
    "color_mixer",
    "color_grading",
    "detail",
    "effects",
    "crop",
    "lens",
    "transform",
]


class PresetCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    groups: list[Group] = Field(min_length=1)
    settings: EditSettings

    @field_validator("name")
    @classmethod
    def strip(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Preset name must not be blank.")
        return value.strip()


class PresetResponse(BaseModel):
    id: str
    name: str
    groups: list[Group]
    settings: dict


def _response(preset: Preset) -> PresetResponse:
    return PresetResponse(
        id=preset.id,
        name=preset.name,
        groups=json.loads(preset.groups),
        settings=EditSettings.model_validate_json(preset.settings).model_dump(by_alias=True),
    )


@router.get("", response_model=list[PresetResponse])
def list_presets(request: Request) -> list[PresetResponse]:
    with request.app.state.database.session() as session:
        return [_response(p) for p in session.scalars(select(Preset).order_by(Preset.name))]


@router.post("", response_model=PresetResponse, status_code=201)
def create_preset(data: PresetCreate, request: Request) -> PresetResponse:
    try:
        with request.app.state.database.session() as session:
            preset = Preset(
                name=data.name,
                groups=json.dumps(sorted(set(data.groups))),
                settings=data.settings.dump(),
            )
            session.add(preset)
            session.flush()
            return _response(preset)
    except IntegrityError as exc:
        raise AppError("A preset with that name already exists.", 409) from exc


@router.delete("/{preset_id}", status_code=204)
def delete_preset(preset_id: str, request: Request) -> Response:
    with request.app.state.database.session() as session:
        preset = session.get(Preset, preset_id)
        if preset is None:
            raise AppError("Preset not found.", 404)
        session.delete(preset)
    return Response(status_code=204)
