import { getConfig } from '../services/api';
import { catalogEvents } from '../services/catalog';
import { croppedSize, DevelopRenderer } from './renderer';
import { normalise, type EditSettings } from './settings';
import { loadSource } from './source';
import { loadMaskBitmaps } from './maskAssets';
import { loadPatches } from './retouch';

const PREVIEW_EDGE = 1600, THUMB_EDGE = 512;

/** Render preview and thumbnail JPEGs of an edit with the GPU pipeline (offscreen). */
export async function renderRendition(renderer: DevelopRenderer, settings: EditSettings): Promise<{ preview: Blob; thumb: Blob }> {
  if (!renderer.source) throw new Error('No photo loaded.');
  const frame = croppedSize(settings, renderer.source.width, renderer.source.height);
  const scale = Math.min(1, PREVIEW_EDGE / Math.max(frame.width, frame.height));
  const width = Math.max(1, Math.round(frame.width * scale)), height = Math.max(1, Math.round(frame.height * scale));
  const pixels = renderer.renderPixels(settings, width, height);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
  const preview = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
  const t = Math.min(1, THUMB_EDGE / Math.max(width, height));
  const small = new OffscreenCanvas(Math.max(1, Math.round(width * t)), Math.max(1, Math.round(height * t)));
  const context = small.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, small.width, small.height);
  return { preview, thumb: await small.convertToBlob({ type: 'image/jpeg', quality: 0.82 }) };
}

/** Upload preview first, then thumbnail (which marks the rendition current). */
export async function uploadRendition(editId: string, revision: number, blobs: { preview: Blob; thumb: Blob }): Promise<void> {
  const { baseUrl, token } = await getConfig();
  for (const [size, blob] of [['preview', blobs.preview], ['thumb', blobs.thumb]] as const) {
    const response = await fetch(`${baseUrl}/api/edits/${editId}/rendition?revision=${revision}&size=${size}`, {
      method: 'PUT', body: blob, headers: { 'Content-Type': 'image/jpeg', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) throw new Error(`Rendition upload failed (${response.status})`);
  }
}

interface Stale { edit_id: string; photo_id: string; revision: number }
interface EditSnapshot { id: string; revision: number; settings: EditSettings }

/** Background: render edits that changed without being opened in Develop (paste, sync, presets). */
export function startRenditionWorker(isPaused: () => boolean): () => void {
  let stopped = false, renderer: DevelopRenderer | null = null, timer: ReturnType<typeof setTimeout>;
  const authorised = async (path: string) => {
    const { baseUrl, token } = await getConfig();
    const response = await fetch(`${baseUrl}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  };
  async function tick() {
    let delay = 4000;
    try {
      if (!isPaused()) {
        const stale = await authorised('/api/renditions/stale?limit=6') as Stale[];
        for (const item of stale) {
          if (stopped || isPaused()) break;
          const edit = await authorised(`/api/edits/${item.edit_id}`) as EditSnapshot;
          const source = await loadSource(item.photo_id, 'proxy');
          renderer ??= new DevelopRenderer(new OffscreenCanvas(1, 1));
          const settings = normalise(edit.settings);
          renderer.setRetouch(await loadPatches(settings.retouch));
          renderer.setSource(source);
          renderer.setMasks(settings.masks, await loadMaskBitmaps(settings.masks));
          await uploadRendition(edit.id, edit.revision, await renderRendition(renderer, settings));
        }
        if (stale.length) { catalogEvents.emit(); delay = 500; }
      }
    } catch { delay = 15000; /* engine busy or offline: try again later */ }
    if (!stopped) timer = setTimeout(() => void tick(), delay);
  }
  timer = setTimeout(() => void tick(), 1500);
  return () => { stopped = true; clearTimeout(timer); renderer?.dispose(); renderer = null; };
}
