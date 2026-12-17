# PLAN: ShotCheck as a local photo editor with precise AI editing

**Goal:** grow ShotCheck from a local photo-search app into a complete, Lightroom-style, non-destructive photo editor. Natural-language search becomes one feature of the editor. AI edits change **only** the part of the photo being edited and leave everything else exactly as it was.

**Status:** Phase 0 complete (GO). Phase 1 complete apart from the polish items listed in section 9. Next: Phase 2 (masking).
**Baseline:** ShotCheck 0.1.2 (local library, indexing, natural-language search, RAW and HEIC support).

---

## 1. The core problem, and the design rule that solves it

Most AI photo editors pass the **whole image** through a generative model. Even inpainting pipelines encode the full image into a latent representation and decode it back. That round trip slightly alters every pixel: faces soften, textures shift, and small details are invented or lost. Asking the model to "only edit the pole" does not prevent this.

**Design rule: the application composites the result itself; the model is never trusted to leave pixels alone.**

1. **Mask:** determine exactly which pixels to change (e.g. the pole, and optionally its shadow).
2. **Crop:** take a region around the mask, plus surrounding context.
3. **Inpaint:** run the model on that crop only.
4. **Paste back:** copy only the masked pixels, plus a thin feathered blend band, into the original. Every other pixel comes directly from the original image.

### Invariants (enforced by automated tests in CI)

| # | Invariant |
| --- | --- |
| I1 | Pixels outside `mask ∪ feather band` are **byte-identical** to the input of the retouch step. |
| I2 | Original photo files are never modified. All edits are stored separately and can be undone. |
| I3 | The feather band is bounded and configurable (target: a few pixels), and it is part of the stored edit. |
| I4 | Every AI edit is shown to the user as a mask preview before it is applied, and can be toggled or deleted afterwards. |
| I5 | All inference runs locally. No photo, mask or prompt leaves the machine. |
| I6 | Pixels in a **protected** area (e.g. a person the user marked "keep") never change, even where they touch the object or fall in the feather band. Added after Phase 0 showed the blend band reaching into adjacent people. |

I1 is the product's key differentiator. It must have a dedicated test from Phase 0 onwards (e.g. run removal on fixtures and assert `diff == 0` outside the band).

---

## 2. Target architecture (how it fits today's code)

```
Electron main (existing: process supervision, native dialogs, secure IPC)
  └─ React renderer
       ├─ Library module   ← today's ShotCheck: libraries, gallery, search (+ ratings, flags, collections)
       └─ Develop module   ← NEW: canvas, adjustment panels, masks, history, before/after, export
            └─ WebGL2 render pipeline (GPU): preview on a downscaled proxy; full-res export in tiles
FastAPI backend (existing)
  ├─ services/  library, photo, indexing, search            (existing)
  ├─ services/  edits (edit stacks, history, virtual copies)  NEW
  ├─ services/  masking (brush, SAM 2 click, text grounding)  NEW
  ├─ services/  retouch (crop → inpaint → paste-back)         NEW
  └─ ml/        openclip (existing) + sam2 + grounding + lama  NEW, behind protocols like EmbeddingService
SQLite: + edit_stacks, edit_history, masks, retouch_layers, virtual copies
App data: + masks/ and retouch patch files (per photo, per layer)
```

**Principles carried over from today's codebase:**
- Every model sits behind a small protocol (as `EmbeddingService` does), so tests use deterministic fakes and models can be swapped.
- Thin API routes, logic in services, durable records in SQLite, and atomic file writes.
- Originals stay in place. Everything derived lives in app data.

### The edit model (non-destructive)

A photo's edit is an **ordered stack of operations stored as data**, not pixels:

```
EditStack(photo_id, version)
  1. retouch layers   (AI remove / heal: mask + generated patch, applied early on the base image)
  2. crop / rotate / straighten
  3. global adjustments (white balance, exposure, contrast, highlights/shadows, whites/blacks, tone curve, HSL, …)
  4. local adjustments  (mask + adjustment parameters)
  5. detail             (sharpening, noise reduction)
```

**Pipeline order rationale:** retouch is applied early, on the base image, so later exposure or colour changes affect the patch and its surroundings equally and no seams appear. This mirrors where healing sits in professional editors.

**Colour:** decode RAW into linear colour and process in a wide-gamut working space (float), then convert to the output space on export. Retouch patches are generated from a neutral rendering of the base image and converted back into the working space before compositing. Validate this conversion in Phase 3.

---

## 3. Phases

Each phase lists its scope and the **exit criteria** that define "done". Phases are ordered by risk: the most uncertain idea is proven first.

### Phase 0: Spike: prove precise AI removal (≈1–2 weeks)

Validate the core idea before building the editor around it.

**Scope**
- Run **LaMa** (object removal) and **SAM 2** (click-to-mask) locally on Apple Silicon: MPS (Apple GPU) and CPU.
- Implement `mask → crop with context → inpaint → feathered paste-back` as a backend service and endpoint.
- Add the **I1 test** (byte-identical outside the band) using fixture photos and synthetic masks.
- Build a small fixture set: pole near people, power lines across sky, signs, small blemishes, and objects overlapping subjects.
- Record model sizes, load times, inference times and memory per photo size.
- Confirm the licence of every model and weight file used.

**Exit criteria**
- I1 passes in CI.
- Removal quality is acceptable on the fixture set, judged visually and documented with before/after images.
- SAM 2 cleanly separates the pole from adjacent people in the fixtures.
- Timing, memory and size numbers are recorded in this file (see section 6).
- A go / no-go decision for LaMa vs. alternatives is written in the decision log (section 5).

### Phase 1: Non-destructive editor foundation (the largest phase; no AI)

**Scope**
- **Data model:** `edit_stacks` with versioned JSON operations, history (undo/redo), virtual copies, and copy/paste/sync settings.
- **Render pipeline (WebGL2):** RAW decode → linear working space → crop/rotate → white balance, exposure, contrast, highlights/shadows, whites/blacks, tone curve, HSL, sharpening and noise reduction → output transform.
- **Preview** on a downscaled proxy at interactive frame rates. **Export** at full resolution through the same shaders, processed in tiles (JPEG/TIFF, colour profile, metadata, resize, presets).
- **Develop UI:** canvas with zoom and pan, adjustment panels, histogram, before/after, history panel, and keyboard shortcuts.
- **Library additions:** ratings, flags, colour labels and collections. Today's search moves into the Library module.

**Exit criteria**
- Slider changes update the preview without visible lag on a typical 24–45 MP RAW on an M-series Mac. Define the target in Phase 0 and measure it.
- Export matches the preview: an automated comparison of a downscaled export against the proxy render stays within tolerance.
- Undo/redo, virtual copies and settings survive restart.
- No original file is ever written (I2), verified by tests that checksum the originals before and after editing and export.

### Phase 2: Masking (shared by manual and AI edits)

**Scope**
- Mask tools:
  - Brush and eraser (size, feather, flow).
  - **Click to select** (SAM 2).
  - **Type to select**: an open-vocabulary detector (Grounding DINO or OWLv2) finds "the pole" as a box, then SAM 2 produces the exact mask.
- Mask operations: add, subtract, intersect, grow/shrink, feather, invert. Overlay display with opacity.
- **Local adjustments** driven by masks (e.g. brighten only the subject, warm only the sky).
- Masks are stored as data or compressed bitmaps tied to the edit stack and scale with crop and rotation.

**Exit criteria**
- Click-to-select and type-to-select produce correct masks on the fixture set, including objects touching people.
- Local adjustments render identically in preview and export.

### Phase 3: AI remove with the precision guarantee

**Scope**
- Integrate the Phase 0 service as **retouch layers**: each removal stores its mask, feather settings, a generated patch and model metadata. It can be toggled, re-run or deleted.
- Mask review step before applying (I4), with a suggestion to include detected shadows or reflections.
- **Offer 2–3 variants** per removal so the user can pick one.
- Handle large photos: crop around the mask at a resolution the model handles well. If the crop must be downscaled, upscale only the **patch**. The surroundings are always original pixels.
- Validate the colour round trip (working space → model input → back) so patches match the surrounding area.

**Exit criteria**
- I1 holds through the full editor pipeline, not just the standalone service: pixels outside the band are unchanged after retouch, given identical downstream adjustments.
- Removals look seamless after later exposure and colour changes.
- Retouch layers survive restart, can be undone, and export correctly.

### Phase 4: Natural-language editing

**Scope**
- **Interpret commands as operations:**
  - "remove the pole" → **retouch layer** (generative).
  - "make the sky bluer" → **sky mask + HSL/white-balance adjustment** (no generative model).
  - "brighten her face" → **face mask + exposure** (no generative model).
- Start with a rule-based or small local-model parser that only emits known operation types. Unknown requests get a clear "not supported yet".
- **Always show the proposed mask and adjustment and ask the user to confirm** before applying (I4).
- Reuse the existing CLIP search to find photos across the library ("all photos with a pole near people").

**Key insight:** most language-based edits are **local adjustments**, which are exact and predictable. Generative fill is only needed when pixels must be invented, i.e. when content is removed or added.

**Exit criteria**
- A defined command set (documented here) maps reliably to masks and operations on the fixture set.
- No command applies without confirmation.

### Phase 5: Complete the editor

- Generative **replace/fill** ("replace the pole with a tree") using a permissively licensed inpainting model, under the same I1 paste-back guarantee.
- Batch editing and presets.
- XMP sidecar read/write for compatibility with other software.
- Lens corrections, perspective and transform tools.
- Optional on-demand model downloads to keep the installer small. Notarization, as already deferred.

---

## 4. Model candidates (to confirm in Phase 0)

| Purpose | Candidate | Notes |
| --- | --- | --- |
| Object removal | **LaMa** | Removal-focused, deterministic, Apache 2.0. Primary candidate. |
| Click-to-mask | **SAM 2** | Apache 2.0. Pick the model size based on Phase 0 speed and quality. |
| Text-to-region | **Grounding DINO** or **OWLv2** | Grounding DINO is Apache 2.0. Check the licence of the exact weights used. |
| Generative replace (Phase 5) | Permissively licensed inpainting model | Avoid non-commercial weights (e.g. FLUX.1 Fill [dev]). Confirm the licence before adopting. |
| Search (existing) | OpenCLIP ViT-B-32 (laion2b_s34b_b79k) | Already bundled. |

Every model runs locally behind a service protocol with a deterministic fake for tests.

---

## 5. Decision log

| Date | Decision | Reason |
| --- | --- | --- |
| 2026-12-12 | Stay fully local for all AI features. | Matches ShotCheck's privacy promise; feasible on Apple Silicon. |
| 2026-12-12 | Precision comes from compositing (mask → crop → inpaint → paste-back), not from model behaviour. | Only this guarantees unchanged pixels outside the mask (I1). |
| 2026-12-12 | Phase 0 (removal spike) comes before the editor foundation. | Proves the riskiest, most differentiating idea first. |
| 2026-12-12 | One GPU render pipeline (WebGL2) for both preview and export. | Interactive sliders and a single implementation, so preview always matches export. |
| 2026-12-12 | **Phase 0: GO with LaMa** (`big-lama.pt`, TorchScript, SHA-256 pinned) for removal. | Clean removals on all pole fixtures; I1 held on every real-model run; ~0.5 s per 512 px crop on MPS. The file is IOPaint's third-party conversion: before a public release, consider converting Meta-independent official LaMa weights to safetensors ourselves. |
| 2026-12-12 | SAM 2.1 hiera-small via `transformers` 5.24.1, from `facebook/` on Hugging Face (safetensors, pinned revision). | The PyPI `sam2` package is **not** published by Meta (third-party fork with CUDA build code), so it is not used. transformers 5.24.1 is the newest release compatible with the locked `huggingface_hub`. |
| 2026-12-12 | `simple-lama-inpainting` rejected. | Pins NumPy < 2 and Pillow < 10; the model is loaded directly with `torch.jit.load` instead. |
| 2026-12-12 | Primary selection UX: **drag a box around the object** (+ optional clicks), and **click people to keep**. | Box + clicks + keep: mean IoU 0.97 on pole fixtures, vs 0.85 for clicks alone, 0.82 clicks + negatives, 0.73 per-piece clicks. Fixed the pole-touching-groom case (0.52 → 0.98). |
| 2026-12-12 | Add protected areas (I6) to the compositor. | Even with a perfect mask, the grow + feather band changed 200–300 edge pixels of adjacent people. With protection: 0 protected pixels changed in every case. |
| 2026-12-12 | Thin structures (wires, cables) need a **brush/line tool** (Phase 2), not SAM. | SAM IoU on wires: 0.02 with clicks, 0.46 at best with a box. |
| 2026-12-12 | Long objects (e.g. full-height poles on 45 MP) must be **tiled along their length at native resolution** (Phase 3). | Current context rule expands the crop to the whole frame, which is then downscaled 4× for the model, so the fill is soft (the rest of the photo is still untouched). |
| 2026-12-12 | Develop pipeline: one WebGL2 shader, scene-linear float16 source, Bradford white balance, Oklab colour work, size-relative mip levels for clarity/texture/dehaze. | Identity at defaults verified exactly; preview = export verified in E2E. |
| 2026-12-12 | Exports are streamed in bands to an engine-side memory-mapped buffer; the main process saves the file straight to disk. | Whole-image buffers in the renderer/browser process do not scale to 45 MP. |
| 2026-12-12 | Exported EXIF is curated (no MakerNotes, no serial numbers, GPS only when kept). | Nikon NEF EXIF is ~210 KB, beyond JPEG's 64 KB limit; privacy. |
| 2026-12-12 | The compositor stays mandatory for every model. | This LaMa build already keeps pixels outside its own mask (0% drift measured), but diffusion-based fill models (Phase 5) re-encode the whole crop; I1 must not depend on model behaviour. |

Add a row for every significant decision (model choice, colour space, storage format, etc.).

---

## 6. Measurements

Measured 2026-12-12 on an Apple M1 Pro (16 GB), torch 2.14, MPS unless noted. Reproduce with `npm run fetch:editing-models` then `npm run eval:retouch` (results in `artifacts/retouch-eval/`).

| Item | Target | Measured |
| --- | --- | --- |
| LaMa load | < 2 s | 0.4–0.6 s (+ SHA-256 check of the 206 MB file) |
| LaMa fill, 512 × 512 crop | < 1 s | **469 ms MPS**, 2,088 ms CPU |
| End-to-end removal, ~1,100 px photos | < 2 s | 0.65–1.35 s |
| End-to-end removal, 45 MP photo, small object | < 5 s | 1.9 s (model sees a ~1,000 px crop) |
| End-to-end removal, 45 MP, full-height pole | < 5 s | 5.1 s, but soft fill (whole-frame crop downscaled), so tile in Phase 3 |
| SAM 2.1 small load | < 2 s | ~0.5 s |
| SAM 2.1 click/box → mask, ~1,100 px | < 0.5 s | **366 ms MPS**, 841 ms CPU |
| SAM 2.1 → mask, 45 MP | < 1 s | 0.74 s |
| Peak memory, 45 MP removal (incl. models) | < 4 GB | ~2.6 GB (image + models ≈ 0.9 GB) |
| Model sizes | — | LaMa 206 MB, SAM 2.1 small 184 MB (+390 MB over today's 605 MB CLIP) |
| Preview update latency (Phase 1), real RAW | ≤ 33 ms (30 fps) | **16.7 ms** (one 60 Hz frame) at fit and 100% on Canon R5 45 MP, Sony A7R III 42 MP, Nikon Z6 24 MP |
| Open RAW in Develop (decode + proxy) | < 5 s | 1.9–3.6 s |
| Load full resolution for 100% view | < 5 s | 1.5–3.2 s |
| Full-size export, JPEG / 16-bit TIFF | < 15 s | 1.6–2.8 s / 6.9–12.1 s |

### Phase 0 quality results (synthetic objects on licensed photos, ground truth known)

| Fixture | SAM IoU (box + clicks + keep) | Protected pixels changed | Object-region PSNR vs clean (SAM mask / exact mask) |
| --- | --- | --- | --- |
| Pole beside couple | 1.00 | 0 | 18.5 / 18.5 dB |
| Pole over/behind groom | 0.98 | 0 | 17.6 / 17.6 dB |
| Pole behind guests | 0.92 | 0 | 18.8 / 19.0 dB |
| Pole behind dog | 0.99 | 0 | 21.5 / 21.6 dB |
| Wires over building | 0.25 (SAM unsuitable) | 0 | 20.1 / 22.4 dB |

I1 held (byte-identical outside mask ∪ band) on **every** real-model run. Visually, poles disappear with plausible background. Where the pole covered part of a person, LaMa reconstructs plausible but slightly softer detail (e.g. jacket plaid, a lost collar line); that region is necessarily invented and is where a stronger fill model could help later.

---

## 7. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Removal quality is poor on large or complex areas. | Offer variants. Fall back to a larger generative inpainting model under the same paste-back guarantee (Phase 5). Phase 0 go/no-go. |
| Visible seams at the mask edge. | Feathered blend band (I3), colour-matched patches, and retouch applied early in the pipeline. |
| Preview does not match export. | One shader pipeline for both, plus an automated preview-vs-export comparison test. |
| Large photos exhaust memory. | Process crops around masks, render in tiles, and keep the batch-size and device settings already in ShotCheck. |
| Installer size grows by several hundred MB with models. | Optional on-demand downloads with checksums (Phase 5). |
| Model licences restrict use. | Licence check is an explicit Phase 0 exit criterion. Prefer Apache/MIT weights. |
| Scope creep (Lightroom is huge). | Strict phase exit criteria. Ship the editor foundation and AI removal before anything else. |

---

## 8. Open questions

- Is this for personal and portfolio use only, or eventually for commercial distribution? This affects which model licences are acceptable.
- Minimum supported hardware: which M-series chips and how much RAM?
- Should edits be compatible with Lightroom (XMP) from the start, or later (Phase 5)?
- How is the AI model download handled: bundled in the installer, or fetched on first use?

---

## 9. Progress and next steps

**Phase 0: done** (branch `phase-0/precise-removal`, stacked on PR #1):
- `services/retouch.py`: compositor (grow, crop with context, inpaint, feathered paste-back, protected areas, downscale-for-model only). Covered by `tests/test_retouch.py` (I1 and I6 with a hostile fake inpainter).
- `services/segmentation.py` protocol; `ml/lama_model.py`, `ml/sam2_model.py`, `ml/devices.py` adapters.
- `scripts/fetch_editing_models.py` (pinned downloads), `scripts/retouch_eval.py` (fixtures + metrics).
- Not yet in the packaged app: models are not in the PyInstaller spec, and no API endpoint exists yet. Both are Phase 3 integration work. Note: `build/models/` now holds the editing models, and electron-builder copies that whole folder into the app, so the next `npm run dist` must either exclude them or intentionally ship them.

**Phase 1: complete** (branch `phase-1/editor-foundation`). Delivered and tested (backend 57 tests, renderer 27 tests, real-app E2E, real-RAW measurements):
- Non-destructive edits: snapshots per revision, history, undo/redo, jump to step, virtual copies, presets (built-in with hover preview, user presets), copy/paste settings, bulk paste/sync to many photos.
- Develop: white balance (temperature/tint, eyedropper), exposure, tone (contrast/highlights/shadows/whites/blacks), Auto, texture, clarity, dehaze, vibrance, saturation, tone curve (regions + RGB/R/G/B points), colour mixer (8 bands H/S/L), colour grading (3-way + global), sharpening, noise reduction, vignette, grain, crop with aspect ratios constrained inside the straightened image, rotate/flip; zoom to 100%+ with full-resolution source; before/split; clipping overlay; filmstrip; keyboard shortcuts.
- Library: ratings, flags, colour labels (keyboard culling), filters, collections, GPU-rendered thumbnails of edits.
- Export: JPEG/PNG/16-bit TIFF, sRGB profile, curated camera EXIF, resize, batch export to a folder; originals never written (I2).

Polish still open before calling Phase 1 "Lightroom-level":
- Default RAW camera profile: RAW renders are colour-accurate but flatter than Lightroom's default (which applies an S-curve profile). Add a tasteful default "standard" profile for RAW.
- Lens corrections (distortion/vignetting/CA) need lens profiles; not started.
- RAW EXIF for CR3/ARW (Pillow cannot read them): needs a metadata reader (e.g. exiftool-compatible parser).
- Wide-gamut export (Display P3 / Adobe RGB) and soft-proofing.
- Targeted adjustment tool (drag on the photo to adjust a curve or colour band).

**Phase 2: done** (branch `phase-2/masking`, commit 968ad05). Exit criteria met:
- Masks: up to 8 layers per edit, each with components (brush, linear, radial, AI bitmap) combined by add/subtract/intersect, plus invert, amount, and 13 local adjustments (temp, tint, exposure, contrast, highlights, shadows, whites, blacks, texture, clarity, dehaze, saturation, sharpness). Geometry lives in source space, so masks follow crop, straighten, rotate and flip.
- AI selection: Subject, Sky, Object (click or box, SAM 2.1), Describe (Grounding DINO tiny → SAM). Masks are stored as content-addressed PNGs under `data_dir/masks`. `GET /api/masks/status` reports which models are installed, and the UI disables AI buttons when they are missing.
- GPU: masks are composed per layer (cached, 1024 px while dragging, 2048 px on release) into an R8 texture array and applied in the single develop shader. Preview and export use the same path.
- UI: a Masks panel and an on-canvas overlay (brush cursor, ⌥ erase, `[ ]` size, gradient handles with move/resize/rotate, box select). Shortcuts: K brush, M linear, ⇧M radial, O overlay, Esc.
- Tests: backend 60, renderer 33 (including crop⇄source round-trip), E2E adds radial-local (outside unchanged), masked preview = export, brush, and AI subject with the real models.
- Type-to-select on the pole fixtures (IoU vs truth): 0.999 / 0.969 / 0.921 / 0.976. Thin wires: 0.46 (SAM fills boxes poorly on thin lines; use the brush or a line model later). DINO runs in ~1 s per prompt after a ~10 s first load. Small spill onto occluders (150–450 px) is what Phase 3's protect step handles.
- Open: grow/shrink a mask, overlay opacity and colour, auto-mask "Objects" list (detect everything, pick), and mask previews in the panel.

Environment note: the repository is excluded from iCloud with the `com.apple.fileprovider.ignore#P` attribute on the project folder (iCloud had offloaded source and `.git` files). `build`/`artifacts` are `*.nosync` with symlinks; `.venv` and `node_modules` are real folders.

**Phase 3: done** (branch `phase-3/ai-remove`, commit 17d4146). Exit criteria met:
- Retouch layers (`EditSettings.retouch`, up to 16): selection components, protect flag, 3 variants (RGB patch + 8-bit weight PNG + source box + scale), chosen variant, model id. Toggle, choose fill, re-run, delete; all in history and undoable. Not part of presets or copy/paste (photo-specific).
- Backend `POST /api/photos/{id}/retouch/remove`: full-resolution linear source → window with earlier removals applied → encoded for LaMa at linear / scale (keeps RAW highlight headroom) → Phase 0 compositor → tight patch + weights. `POST /api/mask-assets` takes the editor's selection (up to 4096 px).
- Variants: default; mirrored model input; wider margin (grow 6) with more context.
- Protection (I6): people/animals detected with Grounding DINO + SAM, minus anything that is mostly the selection. The reviewed selection wins inside itself (the 1 px "edge stays protected" rule left pole fringes that LaMa copied as blue streaks; removed). Protection keeps the grow and blend band out of people.
- Editor: patches are composited in the GPU upload pass, before every adjustment, so later exposure/colour changes treat patch and surroundings alike. Exact texel reads at full resolution, filtered on the proxy; CPU mirror `applyPatches` for GPUs without float targets (and tests). "Before" (\) shows the photo without removals.
- I4: the selection is always shown in red during the removal session; Remove needs an explicit click.
- Tests: backend 65 (I1 with a hostile inpainter that rewrites its whole crop, I6, stacking, persistence, validation, selection-wins); renderer 37 (half floats, CPU compositor I1, placement); E2E removes a brushed area in the real app and asserts every changed export pixel lies inside the fill's box (PNG, full pipeline).
- Real models on the pole fixtures: pixels outside the patch weight identical in all 12 removals; object-region PSNR vs the clean photo 8–11 dB → 17–21 dB; visually seamless across trees, grass, dress, trousers and fur.
- Open: about 200–550 changed pixels on people where auto-protection is less precise than a manual "keep" click (add a "Protect" click tool); cast shadows/reflections suggestion; thin wires; mask-based removal at 45 MP not yet timed on real RAW.

**Phase 4: done** (branch `phase-4/natural-language`, commit 855abb7). Exit criteria met:
- A local, deterministic parser (`develop/commands.ts`, no model, nothing leaves the machine) maps requests to known operations only; anything else is reported as unsupported with a reason.
- Every request becomes a proposal: AI masks are found, removals generated, and the result is previewed on the photo with the mask in red. Nothing is saved until **Apply** (I4); Cancel or Esc discards it. Applied edits are one history step (named after the request) and stay fully editable as normal masks, sliders and retouch layers.
- UI: "Describe an edit" bar above the photo (`/` to focus).

Command set (clauses split on "and", "then", commas; a clause without a target or effect inherits it from the one before):

| Say | Becomes |
| --- | --- |
| target: *the sky / clouds* | Sky mask (Grounding DINO + SAM) |
| target: *the subject / foreground* · *the background* | Subject mask · inverted subject mask |
| target: *everything except X* | X's mask, inverted |
| target: any other noun phrase (*her face*, *the dog*, *the trees*) | "Describe" mask of that phrase |
| no target, or *it / the photo / the colours* | Global sliders (relative to the current edit) |
| brighter / darker (*by N stops*) | Exposure ±0.5 (or ±N) |
| warmer / cooler · bluer · greener · more magenta | Temp ±20 · Temp −20 Sat +10 · Tint −20 Sat +10 · Tint +20 |
| more / less contrast · punchier · flatter | Contrast ±25 |
| recover highlights · brighter highlights · lift / deepen shadows | Highlights −50 / +30 · Shadows +50 / −40 |
| brighter whites · deeper blacks | Whites +25 · Blacks −25 |
| more / less saturated · vibrant / muted · black and white | Saturation ±25/30 · −100 |
| more clarity · more texture / crisper · sharpen · soften / smooth | Clarity +25 · Texture +25 · Sharpness +40 · Texture −35 Clarity −15 |
| dehaze / remove the haze · dreamy / hazier | Dehaze +30 · −25 |
| slightly / a little · very / much | ×0.5 · ×1.75 |
| remove / erase / get rid of X | Retouch layer: describe X → LaMa fill with people/animals protected |
| blur, add/replace content, crop/rotate | Unsupported (clear message) |

- Tests: 15 parser/proposal unit tests (renderer total 45); E2E: unsupported request cannot be applied, two-step request previewed with real models, Esc leaves history unchanged, Apply creates the “dog” mask (+0.25 EV) and inverted Background mask (−0.5 EV) as one history step.
- Open: a small local language model for phrasing the rules miss (still emitting only these operation types); "it" after a target currently means that target; library-wide commands ("all photos with a pole") via the existing CLIP search.

**Phase 5: done except generative replace, not committed yet** (branch `phase-5/complete-editor`):
- Lens corrections (manual): distortion, vignetting + midpoint, lateral chromatic aberration (red/cyan, blue/yellow). Transform: vertical/horizontal perspective, rotate, aspect, scale, offset. All in the GPU geometry (`sourceCoord`) with an exact TypeScript mirror and inverse, so masks, removals, the eyedropper and overlays stay attached. Preview = export verified in E2E.
- XMP sidecars: write `<name>.xmp` beside the original (Adobe `crs:` fields for every mappable setting + ShotCheck's full settings for a lossless round trip); never overwrites another app's sidecar (409); import creates a new "From XMP" version (ShotCheck data if present, else mapped `crs:` fields incl. HSL, colour grading, point curves, crop, perspective, lens).
- On-demand AI models: Settings → "AI editing models" downloads SAM 2.1, Grounding DINO and LaMa (1.08 GB) with per-file SHA-256 pinning, progress, cancel, and hot reload (no restart). The installer now bundles only the search model; the packaged app stores editing models in the data folder.
- Profiles: Neutral / Standard / Vivid base looks applied before the sliders. RAW files start on Standard (fixes "RAW looks flatter than Lightroom"); JPEG/PNG/HEIC and all existing edits stay Neutral.
- Batch editing and presets: already in Phase 1 (presets now include Lens and Transform groups).
- Tests: backend 71, renderer 49, E2E adds lens & transform and XMP write/import. Real RAW timings unchanged (slider 16.7 ms; JPEG export 1.7–2.3 s).
- Not done, needs a decision: generative replace/fill (licence and multi-GB model choice). Notarization still deferred.
