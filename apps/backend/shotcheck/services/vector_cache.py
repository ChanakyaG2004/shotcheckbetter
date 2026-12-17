"""Process-wide cache of per-library embedding matrices for semantic search.

Entries are validated against a cheap fingerprint (embedding count and newest
embedding timestamp) on every search. Indexing always writes a new embedding
row with a fresh timestamp and deletions change the count, so a stale entry is
detected without explicit invalidation hooks in every write path.
"""

import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

from shotcheck.services.embedding_service import Vector

CacheKey = tuple[str, str, str]  # library_id, model_name, model_version


@dataclass(frozen=True)
class CachedVectors:
    fingerprint: tuple[Any, ...]
    photo_ids: list[str]
    matrix: Vector | None


class VectorCache:
    def __init__(self, max_libraries: int = 4):
        self.max_libraries = max_libraries
        self._entries: OrderedDict[CacheKey, CachedVectors] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: CacheKey, fingerprint: tuple[Any, ...]) -> CachedVectors | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None or entry.fingerprint != fingerprint:
                return None
            self._entries.move_to_end(key)
            return entry

    def put(self, key: CacheKey, entry: CachedVectors) -> None:
        with self._lock:
            self._entries[key] = entry
            self._entries.move_to_end(key)
            while len(self._entries) > self.max_libraries:
                self._entries.popitem(last=False)
