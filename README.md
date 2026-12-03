# ShotCheck Better — Local Photo Search and Editing

ShotCheck is a local desktop photo-search application for photographers. Add a folder, index its images, and search for a scene in plain language. Original photos stay in their folders; thumbnails, metadata, and embeddings live on your Mac.

![Adding a library, indexing it, searching by description, and stepping through the preview](docs/images/demo.gif)

Built as a software-engineering portfolio project: desktop process management, a typed React interface, a local REST API, transactional persistence, background jobs, thumbnail caching, and incremental processing. OpenCLIP is an isolated inference dependency.

## Editor development snapshot

This archive preserves the `phase-5/complete-editor` checkout, including its later non-destructive editing work: masking, retouch layers, natural-language edits with previews, lens and transform controls, XMP sidecars, and editing profiles. The search and library documentation below describes the shared ShotCheck foundation. `PLAN.md` contains the earlier design plan and may lag the preserved implementation.

## Features

- Native macOS folder selection and Finder reveal.
- Persistent, renamable libraries with nested JPEG, PNG, WebP, HEIC/HEIF, and common camera RAW support (CR3, NEF, ARW, RAF, DNG, and more).
- Background indexing with progress, cancellation, and recovery after interruption.
- Cached 512-pixel thumbnails, lazy loading, paginated browsing, and 1,600-pixel previews.
- Natural-language search with similarity ranking, plain-language match labels (strong / possible / weak), and measured latency.
- A per-job list of files that could not be indexed, with a readable reason for each.
- Light and dark appearance following macOS, arrow-key navigation in the preview, and automatic loading while scrolling.
- Case-insensitive filename search with exact-name and prefix matches first, without loading the AI model.
- Description examples, cancellable searches, and separate empty states for missing filenames and unindexed libraries.
- Incremental indexing: unchanged photos retain their embeddings and thumbnails; new/modified photos are processed; deleted records are removed.
- Offline inference on Apple Metal (MPS) or CPU, selectable in Settings along with batch size. The distributable includes model weights.
- A bundled Python backend managed by Electron, with dynamic loopback ports and a per-launch API token.

No accounts, cloud photo storage, remote inference, external vector database, or model training.

RAW files are decoded locally with LibRaw through `rawpy`. ShotCheck renders a temporary sRGB preview for thumbnails and semantic indexing, while preserving the original RAW path for preview/reveal actions. RAW support depends on the decoder's camera format support; an unreadable file is reported as an indexing failure and does not stop the rest of the library.

## Quick start from source

The supported build target is **Apple Silicon macOS 14+**, using **Node.js 22.12+** and **Python 3.11**. Run these commands from the repository root:

```sh
npm install
python3.11 -m venv .venv
.venv/bin/python -m pip install -r apps/backend/requirements.lock
.venv/bin/python -m pip install -e 'apps/backend[dev,packaging]'
npm start
```

`npm start` builds the frontend and launches Electron. Electron starts Python automatically, waits for health, and stops it when the app exits. The first source-mode index downloads approximately 600 MB of public model weights. After that, the cached checkpoint loads without network access. No photos are sent with that download.

To download the weights before indexing or running offline tests:

```sh
npm run bundle:model
```

In ShotCheck:

1. Click **Add Library** and select a photo folder.
2. Open the library and click **Reindex**.
3. Wait for the indexing job to finish. Search for a description such as “close-up of wedding rings”.
4. Click a result to preview it, then **Reveal in Finder** to locate the original.
5. Add or change photos in the folder and click **Reindex** again.

Similarity is a cosine score, not a confidence percentage. Relevance depends on the photos and the model; a search returns the closest matches even when no image exactly fits the description.

## Development with hot reload

Run the backend and desktop separately:

```sh
# Terminal 1
npm run backend
```

```sh
# Terminal 2
npm run dev
```

FastAPI binds to `127.0.0.1:8765`. Vite binds to `127.0.0.1:5173`. React changes reload automatically; restart `npm run dev` after changing Electron/preload code, and restart the backend after Python changes. Close the managed app before using a separate backend against the same data directory.

## Build the macOS application

```sh
npm run dist
```

This builds the renderer, freezes Python with PyInstaller, bundles the pinned OpenCLIP checkpoint, and runs electron-builder. Outputs:

```text
release/ShotCheck-0.1.2-arm64.dmg
release/ShotCheck-0.1.2-arm64.zip
~/Library/Caches/ShotCheck/builds/mac-arm64/ShotCheck.app
```

Launch the built app without Python, Node, or a terminal dependency:

```sh
open "$HOME/Library/Caches/ShotCheck/builds/mac-arm64/ShotCheck.app"
```

Or open the DMG in Finder and drag ShotCheck into Applications. The current build uses an ad-hoc signature. Developer ID signing and Apple notarization are still needed for a normal public download experience; they require the release owner's Apple credentials. See [release notes](docs/releasing.md). Intel Mac builds are not provided by this configuration.

The unpacked bundle stays under `~/Library/Caches/ShotCheck/builds/mac-arm64/`. Keeping it outside synced Desktop/Documents folders prevents File Provider metadata from invalidating its signature; even a `.app` symlink in a synced folder can cause this problem. The DMG and ZIP in `release/` are standalone distribution files. Close the build-cache application before rebuilding it.

## Data and configuration

Application data defaults to `~/Library/Application Support/ShotCheck/`:

```text
shotcheck.sqlite3       Libraries, photos, vectors, and jobs
thumbnails/<library>/  Thumbnails and preview cache
models/                Source-mode model download cache
logs/backend.log       Rotating operational log
preferences.json       Device and batch size chosen in Settings
backend.lock           Prevents multiple writers from separate backend processes
```

Removing a library removes its database records and cached images, preserving originals. A missing or unreadable root folder fails the indexing job without inferring that its photos were deleted. Jobs interrupted by a crash are marked failed at the next startup; reindexing reuses completed work.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `SHOTCHECK_DATA_DIR` | Platform application-data folder | Isolate development/test libraries |
| `SHOTCHECK_BATCH_SIZE` | `16` | Maximum images per inference batch (overrides and locks the Settings value) |
| `SHOTCHECK_DEVICE` | `auto` | `auto`, `mps`, or `cpu`; unavailable MPS uses CPU (overrides and locks the Settings value) |
| `SHOTCHECK_MODEL_PATH` | Cached pinned checkpoint | Explicit local checkpoint path for development |
| `SHOTCHECK_PORT` | `8765` | Separate development backend port; managed mode assigns its own |
| `SHOTCHECK_API_TOKEN` | Empty in separate development mode | Optional development token; managed mode always generates one |

For example, to reduce inference memory use:

```sh
SHOTCHECK_BATCH_SIZE=4 SHOTCHECK_DEVICE=cpu npm start
```

For separate development, set the same API token in both terminals if using one. The renderer's separate-development port is intentionally fixed at 8765. Managed startup sets its own port, token, allowed origins, and parent-watch settings.

## Architecture

```mermaid
flowchart TD
    Main[Electron main + secure preload] --> UI[React + TypeScript]
    UI -->|REST over loopback| API[FastAPI + Pydantic]
    API --> Services[Library / Photo / Indexing / Search services]
    Services --> DB[(SQLAlchemy + SQLite)]
    Services --> Cache[ThumbnailService + local cache]
    Services --> Boundary[EmbeddingService protocol]
    Boundary --> ML[OpenCLIP + PyTorch: MPS / CPU]
```

The main process handles native dialogs, Finder reveal, backend startup and shutdown. The renderer has no Node access. Thin API routes delegate to services. A single worker serializes indexing jobs, and a database constraint prevents duplicate active jobs for one library.

Indexing completes a directory scan before comparing normalized path, byte size, and nanosecond modification time against stored records. It batches new/changed images, normalizes and stores their embeddings as little-endian float32 blobs, and commits each batch. A successful scan/job removes deleted records and unused thumbnails. Unchanged files are not decoded or hashed when both caches are intact.

Search embeds the text once, scores it against the library's cached vector matrix with NumPy dot products, and returns ranked photo metadata. The matrix is rebuilt only when the library's embeddings change. Filename search runs entirely in SQLite with Unicode case folding and never loads the model. The gallery uses keyset (cursor) pagination. See [architecture details](docs/architecture.md).

## Checks and tests

```sh
npm run test:backend     # Backend integration and unit tests; deterministic embeddings
npm run check:backend    # Ruff + mypy
npm test                 # React async search state tests
npm run typecheck        # Renderer + Electron TypeScript
npm run build            # Type checks + Vite + Electron compilation
npm run bundle:model
npm run test:e2e         # Actual Electron + real OpenCLIP, offline after fixture setup
```

To exercise the frozen backend inside the packaged app:

```sh
SHOTCHECK_TEST_EXECUTABLE="$HOME/Library/Caches/ShotCheck/builds/mac-arm64/ShotCheck.app/Contents/MacOS/ShotCheck" npm run test:e2e
```

To verify archive integrity and the application signature, and run the full E2E directly from a read-only mounted DMG:

```sh
npm run verify:dist
```

This also writes `release/SHA256SUMS` for the installers.

E2E tests create temporary libraries using two public image fixtures. They exercise the real preload and IPC handlers; native folder-dialog responses and Finder calls are substituted at the OS boundary to keep the tests unattended. All generated data is excluded from Git. Routine backend tests never download or load a model.

A repeatable scale smoke test indexes 1,000 file paths, adds 10, and asserts only 10 more embeddings are generated:

```sh
.venv/bin/python scripts/benchmark_indexing.py
```

This uses two public photos repeated as hardlinks. It measures real inference and filesystem/database work, but is not a representative photography benchmark. Results are written to `artifacts/benchmark.json`. See [validation](docs/validation.md) for actual run results and limits.

## Project structure

```text
apps/
  desktop/
    electron/             Main process, backend supervisor, IPC, preload
    src/
      components/         Library cards, search, grid, progress, preview
      hooks/              Health, library polling, browsing, search state
      pages/              Libraries and individual library
      services/           Typed HTTP client
      types/              API and preload contracts
    electron-builder.yml  macOS distribution configuration
  backend/
    shotcheck/
      api/                Thin REST routes and dependencies
      core/               Configuration, paths, security, process runtime
      db/                 SQLAlchemy schema and SQLite lifecycle
      schemas/            Pydantic request/response contracts
      services/           Application behavior and embedding protocol
      ml/                 OpenCLIP adapter only
    tests/                Persistence, indexing, search, failure-path tests
    requirements.lock     Versions used for the macOS validation build
scripts/                  PyInstaller, model bundling, E2E, screenshots, scale test
docs/                     Architecture, validation, release guidance, README images
```

## Screenshots

**Search by description.** Results are ranked by similarity and labelled as strong, possible, or weak matches.

![Library search results for "bride and groom in a forest" with match labels](docs/images/search-light.png)

**Preview with arrow-key navigation** (dark appearance follows macOS).

![Photo preview dialog in dark mode showing a strong match for "two hands with rings"](docs/images/preview-dark.png)

**Settings.** Processing device and batch size, applied without restarting.

![Settings page in dark mode](docs/images/settings-dark.png)

All images and the demo above come from the real app and bundled model, captured by `npm run screenshots` (which requires `npm run build`, `npm run bundle:model`, one `npm run test:e2e` run for the fixtures, and `ffmpeg`). Search timings shown are from warm searches; the first search after launch also loads the model.

Demo photos: wedding images by Danik Prihodko ([Pexels](https://www.pexels.com/photo/bride-with-groom-in-forest-15865411/)), Désirée Fawn ([Unsplash](https://unsplash.com/photos/two-person-showing-silver-colored-rings-0tkmbWNLm9E)), and Nikolay Osipenko ([Pexels](https://www.pexels.com/photo/people-throwing-confetti-on-the-newlyweds-8695488/)), used under the [Pexels](https://www.pexels.com/license/) and [Unsplash](https://unsplash.com/license) licenses; the dog is the public [PyTorch Hub sample](https://github.com/pytorch/hub/blob/master/images/dog.jpg) and the cats are COCO validation image `000000039769.jpg`.

## Current limits and roadmap

- JPEG, PNG, WebP, HEIC/HEIF, and common camera RAW formats. Real-camera RAW compatibility has not been broadly validated.
- Metadata comparison cannot detect edits that preserve both byte size and modification time. Moves/renames inside a library reuse the existing embedding when size, nanosecond mtime, and extension match exactly one vanished record; ambiguous matches are re-indexed. No filesystem watcher; click Reindex after changes.
- One worker and batch-boundary cancellation. A running inference/download cannot be immediately interrupted; shutdown has a bounded force-stop fallback.
- Semantic search keeps an in-memory matrix per library (up to four libraries, validated on every query) and scores it with a brute-force dot product. Collections far beyond ~100k photos may need an approximate nearest-neighbour index.
- Schema version 1 is initialized automatically. Future schema changes need explicit migrations; newer unknown versions are rejected.
- Developer ID signing/notarization, broader accessibility testing, Intel support, and testing on clean Macs remain release work.
- CI (`.github/workflows/ci.yml`) runs lint, types, backend and renderer tests, and the production build on Apple Silicon. The real-model Electron E2E and packaging still run locally.
