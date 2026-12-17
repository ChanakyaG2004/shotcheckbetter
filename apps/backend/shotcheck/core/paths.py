import sys
from pathlib import Path


def default_data_dir() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "ShotCheck"
    return Path.home() / ".local" / "share" / "ShotCheck"
