"""Compare two images for the E2E suite: prints JSON with mean/p99 absolute difference
(8-bit levels) and the median midtone ratio in linear light (A / B). B is resized to A.
An optional third argument shrinks both to that width first, so tone/colour are compared
without sampling and JPEG noise on fine texture."""
import json
import sys

import numpy as np
from PIL import Image


def linear(values: np.ndarray) -> np.ndarray:
    v = values / 255
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


a = Image.open(sys.argv[1]).convert("RGB")
b = Image.open(sys.argv[2]).convert("RGB")
if len(sys.argv) > 3:
    width = int(sys.argv[3])
    a = a.resize((width, round(a.height * width / a.width)), Image.Resampling.BOX)
if b.size != a.size:
    b = b.resize(a.size, Image.Resampling.BOX)
x, y = np.asarray(a, np.float64), np.asarray(b, np.float64)
mid = (y > 40) & (y < 140)
ratio = float(np.median(linear(x[mid]) / np.maximum(linear(y[mid]), 1e-6))) if mid.any() else None
print(json.dumps({
    "mean": round(float(np.abs(x - y).mean()), 3),
    "p99": round(float(np.percentile(np.abs(x - y), 99)), 2),
    "ratio": ratio,
}))
