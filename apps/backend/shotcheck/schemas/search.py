from typing import Literal

from pydantic import BaseModel, Field, field_validator

from shotcheck.schemas.photo import PhotoResponse


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(default=20, ge=1, le=200)
    mode: Literal["semantic", "filename"] = "semantic"

    @field_validator("query")
    @classmethod
    def meaningful_query(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Describe the photo you are looking for.")
        return value


MatchStrength = Literal["strong", "possible", "weak"]


class SearchResult(PhotoResponse):
    score: float | None = None
    match: MatchStrength | None = None


class SearchResponse(BaseModel):
    query: str
    results: list[SearchResult]
    searched_photos: int
    duration_ms: float
    mode: Literal["semantic", "filename"] = "semantic"
    total_matches: int | None = None
