from fastapi import APIRouter, Request

from shotcheck.schemas.preferences import Preferences, PreferencesResponse

router = APIRouter(prefix="/api", tags=["preferences"])


@router.get("/preferences", response_model=PreferencesResponse)
def get_preferences(request: Request) -> PreferencesResponse:
    return request.app.state.preferences.get()


@router.put("/preferences", response_model=PreferencesResponse)
def update_preferences(data: Preferences, request: Request) -> PreferencesResponse:
    return request.app.state.preferences.update(data)
