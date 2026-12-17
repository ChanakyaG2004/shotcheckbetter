"""Streamed exports: the renderer sends rendered rows in bands; they are assembled in a
disk-backed buffer (memory-mapped), then resized and encoded here. Neither the renderer nor
the browser process ever holds a whole full-resolution image, and the finished file is
fetched by the main process straight to disk."""

import logging
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import numpy as np

from shotcheck.core.errors import AppError
from shotcheck.services.export_encoder import Format, encode_array, resize

logger = logging.getLogger(__name__)
MAX_PIXELS = 160_000_000
STALE_SECONDS = 6 * 3600
EXTENSIONS = {"jpeg": "jpg", "png": "png", "tiff16": "tif"}


@dataclass
class Session:
    id: str
    directory: Path
    width: int
    height: int
    format: Format
    quality: int
    out_width: int
    out_height: int
    original: Path | None
    keep_location: bool
    rows_received: int = 0
    lock: threading.Lock = field(default_factory=threading.Lock)

    @property
    def channels(self) -> int:
        return 3 if self.format == "tiff16" else 4

    @property
    def dtype(self) -> type:
        return np.uint16 if self.format == "tiff16" else np.uint8

    @property
    def buffer(self) -> Path:
        return self.directory / "pixels.raw"

    @property
    def result(self) -> Path:
        return self.directory / f"export.{EXTENSIONS[self.format]}"

    def mapped(self, mode: Literal["r", "r+", "w+"]) -> "np.memmap[Any, Any]":
        shape = (self.height, self.width, self.channels)
        return np.memmap(self.buffer, dtype=np.dtype(self.dtype).newbyteorder("<"), mode=mode,
                         shape=shape)


class ExportSessions:
    def __init__(self, data_dir: Path):
        self.root = data_dir / "exports"
        self.root.mkdir(parents=True, exist_ok=True)
        self.sessions: dict[str, Session] = {}
        self.lock = threading.Lock()
        for stale in self.root.iterdir():  # leftovers from a crash or quit mid-export
            if stale.is_dir() and time.time() - stale.stat().st_mtime > STALE_SECONDS:
                shutil.rmtree(stale, ignore_errors=True)

    def create(self, width: int, height: int, fmt: Format, quality: int, out_width: int,
               out_height: int, original: Path | None, keep_location: bool) -> Session:
        if width * height > MAX_PIXELS:
            raise AppError("That export is larger than ShotCheck supports.", 413)
        if out_width > width or out_height > height:
            raise AppError("Exports can be made smaller, not larger.", 400)
        session = Session(uuid.uuid4().hex, self.root / uuid.uuid4().hex, width, height, fmt,
                          quality, out_width, out_height, original, keep_location)
        session.directory.mkdir()
        session.mapped("w+").flush()  # allocates a sparse file of the right size
        with self.lock:
            self.sessions[session.id] = session
        return session

    def get(self, session_id: str) -> Session:
        with self.lock:
            session = self.sessions.get(session_id)
        if session is None:
            raise AppError("Export not found. Start the export again.", 404)
        return session

    def write_rows(self, session_id: str, y: int, rows: int, data: bytes) -> None:
        session = self.get(session_id)
        if y < 0 or rows < 1 or y + rows > session.height:
            raise AppError("Rows are outside the image.", 400)
        expected = session.width * rows * session.channels * np.dtype(session.dtype).itemsize
        if len(data) != expected:
            raise AppError(f"Expected {expected} bytes for {rows} rows, got {len(data)}.", 400)
        band = np.frombuffer(data, dtype=np.dtype(session.dtype).newbyteorder("<")).reshape(
            rows, session.width, session.channels)
        with session.lock:
            pixels = session.mapped("r+")
            pixels[y:y + rows] = band
            pixels.flush()
            del pixels
            session.rows_received += rows

    def finish(self, session_id: str) -> Path:
        session = self.get(session_id)
        with session.lock:
            if session.rows_received < session.height:
                raise AppError("The export is missing rows. Start it again.", 409)
            started = time.perf_counter()
            pixels = np.asarray(session.mapped("r"))[..., :3]
            pixels = resize(pixels, session.out_width, session.out_height)
            data = encode_array(pixels, session.format, session.quality, session.original,
                                session.keep_location)
            session.result.write_bytes(data)
            session.buffer.unlink(missing_ok=True)  # the large raw buffer is no longer needed
            logger.info("Export %s encoded %dx%d %s in %.2fs (%d bytes)", session.id,
                        session.out_width, session.out_height, session.format,
                        time.perf_counter() - started, len(data))
            return session.result

    def discard(self, session_id: str) -> None:
        with self.lock:
            session = self.sessions.pop(session_id, None)
        if session is not None:
            shutil.rmtree(session.directory, ignore_errors=True)
