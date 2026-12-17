# ShotCheck architecture

ShotCheck is one desktop application with a local HTTP backend. It does not use remote photo processing, accounts, or distributed services. The ML integration is a replaceable inference adapter.

## Component boundaries

```mermaid
flowchart TD
  Main[Electron main] -->|contextBridge| UI[React renderer]
  Main -->|spawn / health / terminate| Backend[Python backend]
  UI -->|loopback REST| Routes[FastAPI routes]
  Routes --> Libraries[LibraryService]
  Routes --> Photos[PhotoService]
  Routes --> Indexing[IndexingService]
  Routes --> Search[SearchService]
  Indexing --> Pipeline[IndexingPipeline]
  Pipeline --> Thumbnails[ThumbnailService]
  Pipeline --> Embedding[EmbeddingService protocol]
  Search --> Embedding
  Embedding --> CLIP[OpenClipEmbeddingService]
  Libraries --> DB[(SQLAlchemy + SQLite)]
  Photos --> DB
  Pipeline --> DB
  Search --> DB
  Thumbnails --> Files[Application cache]
```

**Electron** owns windows, native folder dialogs, Finder reveal, and backend supervision. Its renderer is sandboxed, has context isolation, and has no Node integration. The preload exposes three narrow functions: backend connection information, folder selection, and revealing a photo by ID. IPC verifies the calling web contents and main frame. Navigation, popups, webviews, and permission requests are blocked. Finder reveal asks the backend to resolve an indexed photo ID to a valid original under its library root; the renderer cannot ask the main process to reveal an arbitrary path.

**React** owns presentation and transient interaction state. Pages compose components and hooks for libraries, indexing progress, paginated browsing, search, and previews. It uses HTTP for application behavior. Async search aborts superseded requests and ignores stale responses. Image requests carry the API token in a header, return blob URLs, and revoke those URLs when unmounted. IntersectionObserver defers thumbnail requests until near the viewport.

**FastAPI** validates Pydantic requests, maps expected application errors to status codes, and delegates to services. SQLAlchemy errors are logged and return a controlled response. Routes contain no scanning or inference logic. Synchronous service routes run outside the ASGI event loop, while the indexing executor performs long-running work independently.

## Persistence

SQLite uses foreign keys, WAL journaling, a 30-second busy timeout, and short transactions. Embedding inference and image decoding do not hold a write transaction open. A process-level file lock prevents multiple backend processes from using one data directory. The schema is initialized at startup with version 1; unsupported newer versions fail explicitly. Versioned schema migrations will be required when the schema changes after this initial release.

| Table | Data and constraints |
| --- | --- |
| `libraries` | UUID, name, unique canonical folder path, created/updated/last-indexed timestamps |
| `photos` | Library FK, unique `(library_id, path)`, filename/type, byte size, nanosecond mtime, optional hash, dimensions, thumbnail path, timestamps |
| `embeddings` | Photo FK, model/checkpoint identity, dimension count, normalized float32 blob, timestamp; unique `(photo_id, model_name, model_version)` |
| `indexing_jobs` | Library FK, enum status, total/processed/indexed/skipped/failed/new/updated/deleted counts, timestamps, error and duration |

Foreign-key cascades delete photo vectors and job records when a library is removed. Original files are never deleted. Counts are nonnegative where constrained, and processed files cannot exceed the discovered total. A partial unique index allows at most one queued/scanning/indexing job per library. SQLite timestamps are stored in UTC and serialized with explicit UTC offsets.

## Indexing lifecycle

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> scanning
  scanning --> indexing
  indexing --> completed
  queued --> cancelled
  scanning --> cancelled
  indexing --> cancelled
  scanning --> failed
  indexing --> failed
```

`POST /api/libraries/{id}/index` inserts a durable queued job and returns `202` with its ID. One in-process worker executes jobs in order. Duplicate active jobs return `409`, and a library cannot be removed while indexing it. On restart, queued/running records are marked failed with an interruption explanation.

1. Validate the root folder and recursively scan standard formats (`.jpg`, `.jpeg`, `.png`, `.webp`) plus common camera RAW extensions (`.cr3`, `.cr2`, `.nef`, `.arw`, `.raf`, `.orf`, `.rw2`, `.dng`, and others), case-insensitively. Hidden files/directories, unsupported extensions, and symlinks are skipped. Walking does not follow symlink loops or leave the selected tree.
2. Build structured metadata from canonical paths, byte size, and nanosecond modification time. A directory permission error aborts the scan so an incomplete traversal cannot produce false deletions.
3. Compare metadata and valid current-model embeddings to stored photos. Partition into pending, unchanged, renamed, and deleted records. A vanished record and a new path with identical size, nanosecond mtime, and extension (exactly one candidate on each side) is treated as a move: the record's path is updated and its embedding and cached images are reused. A missing/damaged vector is scheduled for repair. A missing thumbnail alone is rebuilt without new inference (RAW files through the RAW decoder); a thumbnail that cannot be rebuilt is logged and does not fail the job.
4. Prepare pending images in configurable batches (default 16). Standard images are opened with Pillow. RAW files are decoded locally with LibRaw through `rawpy` into an 8-bit sRGB preview; that preview is used for EXIF orientation, thumbnail creation, and model preprocessing while the original RAW path remains unchanged. A corrupt or unsupported RAW image increments the failure count; other images continue.
Each unreadable or mid-batch-changed file is recorded in `indexing_failures` with a short user-facing reason, served by `GET /api/index-jobs/{id}/failures`.

5. Generate a normalized vector batch through `EmbeddingService`. Recheck source metadata after inference; files changed mid-batch are not committed as valid. Commit photo records, vectors, and job counters transactionally per batch. Corrupt replacements remove the previous searchable record.
6. After all batches succeed, revalidate the root, remove records inferred deleted by the full scan, and remove obsolete cached images. Update the last-indexed timestamp and terminal job status.

Cancellation is cooperative at scan/file/batch boundaries. An in-progress batch may finish before cancellation takes effect. Completed batches remain durable; reindexing reuses them. Deletion reconciliation does not run for cancelled/failed jobs. A model failure marks the job failed with an actionable message; it does not corrupt previously committed work.

Metadata-only change detection intentionally avoids hashing unchanged libraries. Edits preserving both size and mtime are outside this strategy; ambiguous renames (several files with identical size/mtime) are treated as new/deleted paths. Files changing concurrently with scans may need a subsequent reindex.

## Thumbnails and previews

Cached filenames hash the library-local source identity, size, mtime, output size, and cache-format version. Immutable names naturally invalidate after changes. ThumbnailService writes a temporary JPEG and atomically replaces the cache destination. Cached images preserve aspect ratio, apply EXIF orientation, flatten alpha, and omit original EXIF metadata. RAW previews follow the same cache path and are regenerated only when source metadata changes.

The grid uses a 512-pixel longest edge. A detail dialog fetches a separate 1,600-pixel cached preview on demand; on a cache miss the original is decoded with the same loader as indexing, so RAW previews work. The API never accepts arbitrary cache paths. Cached thumbnails remain usable if an external drive is disconnected; reading an uncached preview or revealing a missing original returns a clear error. Successful reindexing and library removal clean unused cached JPEGs.

## Embedding boundary and model lifecycle

`EmbeddingService` is a Python protocol with `embed_images(images)` and `embed_text(query)`, plus model/checkpoint identifiers. Application services depend on this protocol and NumPy arrays. Only `ml/openclip_model.py` imports OpenCLIP or performs PyTorch inference. Tests inject a deterministic RGB-based implementation.

The production adapter uses `ViT-B-32` with `laion2b_s34b_b79k`, pinned to Hugging Face revision `1a25a446712ba5ee05982a381eed697ef9b435cf`. It loads lazily once per process, calls `eval()`, and uses `torch.inference_mode()`. MPS is selected when available; otherwise CPU is used. MPS allocation failures fall back to CPU; inference memory failures tell the user how to lower batch size or force CPU.

A lock serializes inference and model initialization across indexing/search threads. Vectors are finite, normalized float32. The codec owns little-endian serialization, dimension validation, and normalization checks. The database distinguishes model versions so incompatible vectors are not mixed.

Source mode downloads a pinned public checkpoint once, then directly loads the cached file offline. The application bundle includes that same checkpoint and never needs to download it. Model status is exposed through health so the UI can explain first-load delays and failures.

## Search lifecycle

`POST /api/libraries/{id}/search` accepts a nonblank query (maximum 500 characters) and a bounded result limit (1–200). SearchService validates the library, retrieves vectors for the configured model, calls `embed_text`, computes NumPy dot products, and returns descending matches with stable tie ordering. Responses contain photo metadata, image URLs, cosine similarity, a match label (`strong`/`possible`/`weak`, from thresholds calibrated for the bundled checkpoint and defined in the model adapter), the number of searched photos, and elapsed milliseconds.

No embedding arithmetic reaches React. A process-wide `VectorCache` keeps up to four library matrices in memory. Each search runs a cheap fingerprint query (embedding count and newest embedding timestamp); any reindex, deletion, or library removal changes the fingerprint and the matrix is rebuilt. Only the top-ranked photo rows are then loaded. Database reads finish before inference.

Filename search runs in SQLite: a registered `casefold()` function provides Unicode case-insensitive matching (`instr`, so `%`/`_` are literal), with exact names, then prefixes, then shorter names ranked first, and `LIMIT` applied in SQL.

`GET /api/libraries/{id}/photos` accepts an opaque `cursor` (keyset on `(filename, id)`, backed by an index) and returns `next_cursor`; `offset` remains for compatibility. Corrupt serialized data produces an actionable reindex error, and reindexing detects and repairs it.

## Process lifecycle

Development supports a separately launched backend on port 8765 and Vite on port 5173. `npm start` uses a built renderer and has Electron manage the development Python interpreter. Packaged mode uses only the bundled executable and resources.

For managed startup, Electron generates a random token and a private temporary readiness directory, spawns Python, and passes settings through the child environment. Python binds a single socket to `127.0.0.1:0`, records its assigned port, and passes that same socket to Uvicorn. Electron polls an authenticated health endpoint before loading the window. No port-probe/rebind race is introduced.

Closing ShotCheck closes the child's stdin and sends SIGTERM. Python's parent-watch thread also detects EOF if the parent crashes. Shutdown requests job cancellation and closes the database. If Python does not exit within ten seconds, Electron terminates it forcibly; durable jobs recover on next launch. Backend startup and unexpected exit errors appear in native error dialogs. Rotating logs are retained in the application-data directory.

## Local privacy and trust

All image decoding, thumbnail generation, vector storage, and inference happen locally. There is no telemetry or photo-upload code. Public checkpoint downloads are the only required application network access in source mode; E2E fixture downloads are test tooling only.

The backend binds to IPv4 loopback, validates Host and Origin, and managed mode requires a per-launch bearer token on all requests. Tokens are passed through the preload and request headers, never image query strings or logs. CORS is restricted to the local renderer's origins. Separate development mode defaults to no token and accepts origin-less local tools; it is intended for local development only.

Library paths, search queries, and error filenames appear in local operational logs. Cache files and SQLite contain private library information, so app data should be treated with the same care as the original collection. They are excluded from Git.

## Instrumentation and validation

Logs record startup/database location, library mutations, scan file counts and duration, batch inference device/count/duration, job progress/failure/duration, and query duration. Thumbnail creation has debug-level timing. No embedding arrays are logged. Search and job responses expose timings for the UI and repeatable measurements.

See [validation](validation.md) for actual test results and [release procedure](releasing.md) for packaging and signing.

References: [Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation), [FastAPI lifespan](https://fastapi.tiangolo.com/advanced/events/), and [OpenCLIP](https://github.com/mlfoundations/open_clip).
