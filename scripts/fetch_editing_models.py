"""Download the Phase 0 editing models into build/models/ with pinned versions.

- SAM 2.1 hiera-small: Meta's official weights (facebook/sam2.1-hiera-small, Apache 2.0),
  pinned to a Hugging Face revision, safetensors format.
- Grounding DINO tiny: IDEA-Research weights (Apache 2.0), pinned revision, safetensors.
- LaMa big-lama.pt: TorchScript conversion distributed by IOPaint (LaMa, Apache 2.0),
  verified against a pinned SHA-256 before use.
"""
import hashlib
import os
import sys
import urllib.request
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
from huggingface_hub import snapshot_download

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "apps/backend"))
from shotcheck.ml.lama_model import LAMA_SHA256

models = root / "build" / "models"
models.mkdir(parents=True, exist_ok=True)
snapshot_download(
    "facebook/sam2.1-hiera-small",
    revision="ee5bba1d82bb8749febdf90f45e84b687142ba03",
    allow_patterns=["model.safetensors", "config.json", "preprocessor_config.json",
                    "processor_config.json"],
    local_dir=models / "sam2.1-hiera-small",
)
snapshot_download(  # open-vocabulary detection for "select by description" (Apache 2.0)
    "IDEA-Research/grounding-dino-tiny",
    revision="a2bb814dd30d776dcf7e30523b00659f4f141c71",
    allow_patterns=["model.safetensors", "config.json", "preprocessor_config.json",
                    "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json",
                    "added_tokens.json"],
    local_dir=models / "grounding-dino-tiny",
)
lama = models / "big-lama.pt"
if not lama.exists():
    partial = lama.with_suffix(".partial")
    urllib.request.urlretrieve(
        "https://github.com/Sanster/models/releases/download/add_big_lama/big-lama.pt", partial)
    partial.replace(lama)
if hashlib.sha256(lama.read_bytes()).hexdigest() != LAMA_SHA256:
    lama.unlink()
    raise SystemExit("big-lama.pt failed checksum verification and was deleted.")
print(f"Editing models ready in {models}")
