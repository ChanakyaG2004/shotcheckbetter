import numpy as np
import pytest

from shotcheck.services.embedding_codec import deserialize, normalize, serialize


def test_embedding_codec_round_trip_and_validation() -> None:
    vector = np.array([3, 4, 0], dtype=np.float32)
    blob = serialize(vector)
    assert len(blob) == 12
    np.testing.assert_allclose(deserialize(blob, 3), [0.6, 0.8, 0])
    with pytest.raises(ValueError):
        deserialize(blob, 4)
    with pytest.raises(ValueError):
        serialize(np.zeros(3, dtype=np.float32))
    with pytest.raises(ValueError):
        normalize(np.array([np.nan, 1], dtype=np.float32))
    with pytest.raises(ValueError):
        deserialize(np.array([0, 0, 0], dtype="<f4").tobytes(), 3)
