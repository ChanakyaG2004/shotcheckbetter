import logging
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter

from shotcheck.core.errors import AppError
from shotcheck.services.library_service import validate_folder

logger = logging.getLogger(__name__)
# RAW files are decoded into an RGB preview during indexing. The original file
# remains the source path stored in SQLite and is never modified.
RAW_EXTENSIONS = frozenset(
    {
        ".3fr",
        ".arw",
        ".cr2",
        ".cr3",
        ".dng",
        ".erf",
        ".iiq",
        ".kdc",
        ".mef",
        ".mos",
        ".mrw",
        ".nef",
        ".nrw",
        ".orf",
        ".pef",
        ".raf",
        ".raw",
        ".rw2",
        ".rwl",
        ".srw",
        ".x3f",
    }
)
# HEIC/HEIF (iPhone and many recent cameras) are opened by Pillow via pillow-heif.
HEIF_EXTENSIONS = frozenset({".heic", ".heif", ".hif"})
SUPPORTED_EXTENSIONS = (
    frozenset({".jpg", ".jpeg", ".png", ".webp"}) | HEIF_EXTENSIONS | RAW_EXTENSIONS
)


@dataclass(frozen=True)
class PhotoMetadata:
    path: Path
    filename: str
    extension: str
    file_size: int
    modified_at: int

    @classmethod
    def from_path(cls, path: Path) -> "PhotoMetadata":
        stat = path.stat()
        return cls(path, path.name, path.suffix.lower(), stat.st_size, stat.st_mtime_ns)


class ScanCancelled(Exception):
    pass


def scan_photos(folder: str, cancelled: Callable[[], bool]) -> list[PhotoMetadata]:
    root = validate_folder(folder)
    started = perf_counter()
    photos: list[PhotoMetadata] = []
    logger.info("Scan started: %s", root)

    def on_error(exc: OSError) -> None:
        # An incomplete scan must never be used to infer deletions.
        raise AppError(f"Scan could not read a folder: {exc.filename}. Check permissions.") from exc

    for directory, dirs, files in os.walk(root, followlinks=False, onerror=on_error):
        if cancelled():
            raise ScanCancelled()
        dirs[:] = sorted(
            d for d in dirs if not d.startswith(".") and not Path(directory, d).is_symlink()
        )
        for filename in sorted(files):
            if cancelled():
                raise ScanCancelled()
            path = Path(directory, filename)
            if filename.startswith(".") or path.suffix.lower() not in SUPPORTED_EXTENSIONS:
                continue
            if path.is_symlink():
                continue
            try:
                photos.append(PhotoMetadata.from_path(path))
            except FileNotFoundError:
                logger.warning("File disappeared during scan: %s", path)
            except OSError as exc:
                on_error(exc)
    logger.info("Scan completed: %d files in %.3fs", len(photos), perf_counter() - started)
    return photos
