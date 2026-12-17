# Validation record

Validated on 2026-09-13, using an Apple M1 Pro with 16 GB RAM, macOS 26.6.2, Node 22.13.0, and Python 3.11.1. The build targets Apple Silicon macOS 14+, but older macOS releases and Intel hardware have not been exercised.

## Automated checks

| Check | Result |
| --- | --- |
| `npm install` | Successful; lockfile committed |
| Python dependency install and `pip check` | Successful; no broken requirements |
| `npm run test:backend` | 16 passed, including RAW extension discovery and decoder boundary tests |
| `npm run check:backend` | Ruff and mypy passed |
| `npm test` | 2 React async-state tests passed |
| `npm run build` | Renderer/Electron TypeScript checks, Vite build, and Electron compilation passed |
| Managed source-mode Electron E2E | Passed with real OpenCLIP and offline model loading |
| Frozen Python backend smoke test | Passed real offline indexing and semantic search |
| RAW packaging | Frozen backend contains `rawpy`, LibRaw, and native image libraries; deterministic decoder boundary tests passed |
| Packaged Electron E2E | Passed with the bundled Python backend and bundled weights |
| `npm run dist` | PyInstaller, ad-hoc signing, DMG, and ZIP creation succeeded |
| DMG checksum verification | Passed |
| `npm run verify:dist` | ZIP integrity, DMG checksum, app signature, and full offline E2E from the read-only mounted DMG passed |
| `npm audit --omit=dev` | No known production dependency vulnerabilities reported at test time |

Backend tests cover library persistence and validation, duplicate folders, recursive scanning, corrupt files, batching, embedding serialization, search ranking, incremental new/modified/unchanged/deleted files, cache repair, cancellation, duplicate active jobs, interrupted-job recovery, missing folders, deletion cascades, origin/token/Host validation, dynamic ports, process locking, and shutdown after parent stdin closes.

The React tests cover stale-response suppression and recovery after failed searches. The Electron E2E covers actual rendering, sandbox settings, restricted preload, API token enforcement, indexing, thumbnails, preview, real semantic ranking, incremental skip behavior, persistence across a full app restart, and backend termination. E2E substitutes native dialog/Finder calls at the OS boundary; native interactions were also separately exercised below.

Two upstream deprecation warnings are emitted by the current Starlette TestClient/httpx/AnyIO combination. They do not fail tests. PyInstaller emits optional-module warnings from dependency hooks; frozen-model inference was tested to verify the required runtime resources are present.

## Native desktop verification

Using the actual running application and macOS accessibility controls:

1. Launched using the exact `npm start` command.
2. Opened the native Add Library folder picker.
3. Selected the local smoke-test photo folder and confirmed a library card appeared.
4. Started indexing and observed completion with two indexed photos.
5. Searched for “a fluffy white dog”, with the dog image ranked first.
6. Opened its larger preview.
7. Clicked Reveal in Finder and verified `dog.jpg` was selected in the correct folder.
8. Quit the app and confirmed a clean backend shutdown in the log.

No personal photo library was needed for these tests. The fixtures are the public [PyTorch dog image](https://github.com/pytorch/hub/blob/master/images/dog.jpg) and COCO validation image `000000039769.jpg` (two cats on a couch).

## Scale smoke test

The test used 1,000 paths referencing two repeated public photos through hardlinks, with real OpenCLIP inference on MPS and a batch size of 16. It then added ten more paths. These measurements describe this synthetic run, not expected performance on a representative wedding/photo library.

| Operation | Measured result |
| --- | --- |
| Initial indexing | 1,000 indexed, 0 failed, 42.903 seconds |
| Incremental indexing after adding 10 | 10 indexed, 1,000 skipped, 0 failed, 0.758 seconds |
| Search over 1,010 vectors | 115.832 milliseconds |

Reproduce using `.venv/bin/python scripts/benchmark_indexing.py` after model/fixture setup. The raw result is generated at `artifacts/benchmark.json` and is excluded from Git.

## Release limits

The distributable carries an ad-hoc signature. Public Developer ID signing and Apple notarization require the release owner's credentials and have not been performed. A separate clean Mac, Intel hardware, very large unique-photo collections, external-drive disconnects during inference, and broad accessibility behavior remain outside the completed validation.

The project's Desktop folder is synced by macOS File Provider. Packaging therefore signs/archives in a temporary directory and keeps the unpacked app in the local build cache without a symlink from the synced checkout. DMG and ZIP archives are copied into the repository without exposing their nested app files to File Provider metadata changes. The mounted DMG's nested application passed strict signature verification and the full E2E test.

## Version 0.1.1 verification — 2026-10-13

Backend tests: 17 passed. Frontend tests: 6 passed. Ruff, mypy, renderer/Electron TypeScript checks, and production build passed. Rebuilt the Python backend, DMG, and ZIP with version 0.1.1. `npm run verify:dist` passed DMG integrity, ZIP integrity, strict app signing checks, bundled model presence, and the actual offline Electron E2E from the read-only mounted DMG. The E2E additionally verifies case-insensitive filename search, no-match feedback, and clearing results when switching search modes. Existing preview/signing, hardware, and accuracy limitations still apply.

DMG SHA-256: `7a51d429abefc2eb5b95349dc14da0f3be79806d938fcfa5c573605d36ca25a9`.

ZIP SHA-256: `671d7bc3f998ab21e50e844fbac7f750fffb4ee04433927a1c0f924b80f2812b`.

## Version 0.1.2 verification — 2026-12-12

Same hardware (Apple M1 Pro, 16 GB), Node 22.13.0, Python 3.11.1, installed exactly from `requirements.lock` (Pillow 12.3.0, pillow-heif 1.8.1; `pip check` clean).

| Check | Result |
| --- | --- |
| `npm run test:backend` | 28 passed |
| `npm run check:backend` | Ruff and mypy passed |
| `npm test` | 11 passed |
| `npm run build` | Passed |
| Managed source-mode Electron E2E | Passed |
| `npm run dist` | PyInstaller (no errors), ad-hoc signing, DMG and ZIP succeeded |
| `npm run verify:dist` | DMG integrity, ZIP integrity, strict app signature, bundled model, and full offline E2E from the read-only mounted DMG passed |

New automated coverage: RAW previews and RAW thumbnail repair, unreadable-thumbnail resilience, move/rename embedding reuse, vector-cache invalidation, cursor pagination, per-file failure reasons, match labels, HEIC indexing/preview/search, preferences persistence and environment locking, and library rename. The E2E now also indexes a HEIC photo, finds and previews it, renames the library, and saves a setting — run against the frozen backend inside the mounted DMG, confirming pillow-heif and libheif are bundled.

Light and dark appearance, the failed-file list, preview navigation, match labels, and the Settings page were also checked visually in the running app. Match-label thresholds were calibrated on the two public fixtures only.

DMG SHA-256: `f255230185514ac450cafd154c3c0c9cd2587f4b1747b8b76446ba932150de0d`.

ZIP SHA-256: `2c50402c20bede85ce15896763fb9cafde64b69ebeb3a90df847e9dd86f7bee3`.
