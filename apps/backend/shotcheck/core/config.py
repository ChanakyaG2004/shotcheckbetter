from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from shotcheck.core.paths import default_data_dir


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="SHOTCHECK_")

    data_dir: Path = Field(default_factory=default_data_dir)
    port: int = Field(default=8765, ge=0, le=65535)
    api_token: str = ""
    batch_size: int = Field(default=16, ge=1, le=128)
    device: str = Field(default="auto", pattern="^(auto|cpu|mps)$")
    model_path: Path | None = None
    editing_models_dir: Path | None = None  # SAM 2, Grounding DINO, LaMa (Electron sets this)
    ready_file: Path | None = None
    parent_watch: bool = False
    allowed_origins: list[str] = ["http://127.0.0.1:5173"]

    @property
    def database_path(self) -> Path:
        return self.data_dir / "shotcheck.sqlite3"
