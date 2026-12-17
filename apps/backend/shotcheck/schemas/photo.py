from typing import Literal

from pydantic import BaseModel

Flag = Literal["pick", "reject"]
ColorLabel = Literal["red", "yellow", "green", "blue", "purple"]


class PhotoResponse(BaseModel):
    id: str
    filename: str
    original_path: str
    width: int
    height: int
    thumbnail_url: str
    preview_url: str
    rating: int = 0
    flag: Flag | None = None
    color_label: ColorLabel | None = None
    edited: bool = False


class PhotoPage(BaseModel):
    items: list[PhotoResponse]
    total: int
    offset: int
    limit: int
    next_cursor: str | None = None
