"""Download the pinned public checkpoint once, then copy it into build resources."""
import os
import shutil
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

from huggingface_hub import hf_hub_download  # noqa: E402

from shotcheck.core.config import Settings  # noqa: E402

root = Path(__file__).resolve().parent.parent
destination = root / "build" / "models" / "open_clip_model.safetensors"
destination.parent.mkdir(parents=True, exist_ok=True)
source = hf_hub_download(
    repo_id="laion/CLIP-ViT-B-32-laion2B-s34B-b79K",
    filename="open_clip_model.safetensors",
    revision="1a25a446712ba5ee05982a381eed697ef9b435cf",
    cache_dir=str(Settings().data_dir / "models"),
)
shutil.copyfile(source, destination)
