import numpy as np

from shotcheck.services.embedding_service import Vector


def normalize(vector: Vector) -> Vector:
    array = np.asarray(vector, dtype=np.float32)
    if array.ndim not in (1, 2) or not np.isfinite(array).all():
        raise ValueError("Embedding must be a finite vector or matrix")
    norms = np.linalg.norm(array, axis=-1, keepdims=True)
    if (norms < 1e-12).any():
        raise ValueError("Embedding has zero magnitude")
    return np.asarray(array / norms, dtype=np.float32)


def serialize(vector: Vector) -> bytes:
    if vector.ndim != 1 or vector.size == 0:
        raise ValueError("Expected one nonempty embedding")
    return normalize(vector).astype("<f4").tobytes()


def deserialize(blob: bytes, dimensions: int) -> Vector:
    if dimensions < 1 or len(blob) != dimensions * 4:
        raise ValueError("Stored embedding length does not match its dimensions")
    vector = np.frombuffer(blob, dtype="<f4").copy()
    if not np.isfinite(vector).all() or not np.isclose(np.linalg.norm(vector), 1, atol=1e-4):
        raise ValueError("Stored embedding is not a finite unit vector")
    return vector
