"""On-demand download of the AI editing models, so the installer stays small.

Every file is pinned by URL and SHA-256 and written to ``<name>.partial`` first; only a
verified file is renamed into place. Downloads run in a background thread; the editor polls
``status()``. Nothing is downloaded unless the user asks (the app otherwise works offline).
"""

import hashlib
import logging
import threading
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

logger = logging.getLogger(__name__)
HF = "https://huggingface.co"
SAM = f"{HF}/facebook/sam2.1-hiera-small/resolve/ee5bba1d82bb8749febdf90f45e84b687142ba03"
DINO = f"{HF}/IDEA-Research/grounding-dino-tiny/resolve/a2bb814dd30d776dcf7e30523b00659f4f141c71"
LAMA = "https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt"


@dataclass(frozen=True)
class ModelFile:
    path: str  # relative to the models directory
    url: str
    size: int
    sha256: str


def _hf(base: str, folder: str, name: str, size: int, sha256: str) -> ModelFile:
    return ModelFile(f"{folder}/{name}", f"{base}/{name}", size, sha256)


S, D = "sam2.1-hiera-small", "grounding-dino-tiny"
MANIFEST: tuple[ModelFile, ...] = (
    _hf(
        SAM,
        S,
        "config.json",
        5698,
        "97ff9f65b76d107acda4247885f0a5555d0048850ae3c5f97183df289aaecde9",
    ),
    _hf(
        SAM,
        S,
        "preprocessor_config.json",
        683,
        "6ebf229ee259368ce4a8d4f2fe893a72b053023710853e257253939e601f583d",
    ),
    _hf(
        SAM,
        S,
        "processor_config.json",
        95,
        "f8a68e865cfad115c1c2763f3d93eca7b1c622da06da2a9273eb437fb2389b6d",
    ),
    _hf(
        SAM,
        S,
        "model.safetensors",
        184305280,
        "0a4067b11ce1e23d5229203f11c718a823060d15a4b23fa2372a7d4b77cbbc60",
    ),
    _hf(
        DINO,
        D,
        "added_tokens.json",
        82,
        "909e96cb32d92ce728a01bc99850cbba26196d74115c17ebeb019275412588f2",
    ),
    _hf(
        DINO,
        D,
        "config.json",
        1644,
        "eec82c5ab66e16df12a9a212e68ac011779927c2536cf9078658e35d85f0c67a",
    ),
    _hf(
        DINO,
        D,
        "preprocessor_config.json",
        457,
        "8454179ba95e2ad22947835aad7b45862a601fc0055ab88bf1ee70892d3aea60",
    ),
    _hf(
        DINO,
        D,
        "special_tokens_map.json",
        125,
        "b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3",
    ),
    _hf(
        DINO,
        D,
        "tokenizer.json",
        711396,
        "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    ),
    _hf(
        DINO,
        D,
        "tokenizer_config.json",
        1237,
        "d40ab645b68211910b9170d22433d43186a6ec8ee6fd10ba170524b25bf4fb56",
    ),
    _hf(
        DINO,
        D,
        "model.safetensors",
        689359096,
        "1a2412ef99bd74bcd3c2a246fa1e48581f8889a1300c9051974741314fc042f3",
    ),
    ModelFile(
        "big-lama.pt",
        LAMA,
        205669692,
        "344c77bbcb158f17dd143070d1e789f38a66c04202311ae3a258ef66667a9ea9",
    ),
)
CHUNK = 1 << 20

Fetch = Callable[[str], BinaryIO]


def _fetch(url: str) -> BinaryIO:
    request = urllib.request.Request(url, headers={"User-Agent": "ShotCheck"})
    return urllib.request.urlopen(request, timeout=60)  # type: ignore[no-any-return]


class ModelStore:
    def __init__(
        self,
        directory: Path,
        on_installed: Callable[[], None],
        manifest: tuple[ModelFile, ...] = MANIFEST,
        fetch: Fetch = _fetch,
    ):
        self.directory, self.on_installed, self.manifest, self.fetch = (
            directory,
            on_installed,
            manifest,
            fetch,
        )
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.downloaded = 0
        self.error = ""
        self.cancelled = threading.Event()

    def _present(self, item: ModelFile) -> bool:
        path = self.directory / item.path
        return path.is_file() and path.stat().st_size == item.size

    @property
    def total(self) -> int:
        return sum(item.size for item in self.manifest)

    def status(self) -> dict[str, object]:
        missing = [item for item in self.manifest if not self._present(item)]
        with self.lock:
            downloading = self.thread is not None and self.thread.is_alive()
            return {
                "installed": not missing,
                "total_bytes": self.total,
                "missing_bytes": sum(item.size for item in missing),
                "downloading": downloading,
                "downloaded_bytes": self.downloaded,
                "error": self.error,
            }

    def start(self) -> None:
        with self.lock:
            if self.thread is not None and self.thread.is_alive():
                return
            self.error, self.downloaded = "", 0
            self.cancelled.clear()
            self.thread = threading.Thread(target=self._run, name="model-download", daemon=True)
            self.thread.start()

    def cancel(self) -> None:
        self.cancelled.set()

    def wait(self, timeout: float | None = None) -> None:
        thread = self.thread
        if thread is not None:
            thread.join(timeout)

    def _download(self, item: ModelFile) -> None:
        target = self.directory / item.path
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.partial")
        digest = hashlib.sha256()
        try:
            with self.fetch(item.url) as response, partial.open("wb") as out:
                while chunk := response.read(CHUNK):
                    if self.cancelled.is_set():
                        raise InterruptedError("cancelled")
                    out.write(chunk)
                    digest.update(chunk)
                    with self.lock:
                        self.downloaded += len(chunk)
            if digest.hexdigest() != item.sha256 or partial.stat().st_size != item.size:
                raise ValueError(f"{item.path} failed verification")
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)

    def _run(self) -> None:
        try:
            for item in self.manifest:
                if self._present(item):
                    with self.lock:
                        self.downloaded += item.size
                    continue
                self._download(item)
            logger.info("Editing models installed in %s", self.directory)
            self.on_installed()
        except InterruptedError:
            with self.lock:
                self.error = "Download cancelled."
        except Exception as error:  # network, disk, verification: report, keep partial-free
            logger.warning("Model download failed: %s", error)
            with self.lock:
                self.error = (
                    "A model file failed verification and was discarded. Try again."
                    if isinstance(error, ValueError)
                    else "The download failed. Check your internet connection and try again."
                )
