import { getConfig } from '../services/api';
import { croppedSize, DevelopRenderer } from './renderer';
import { normalise, type EditSettings } from './settings';
import { loadSource, type DevelopSource } from './source';
import { loadMaskBitmaps } from './maskAssets';
import { loadPatches } from './retouch';

export type ExportFormat = 'jpeg' | 'tiff16' | 'png';
export interface ExportOptions { format: ExportFormat; quality: number; longEdge: number | null; keepLocation: boolean }
export const EXTENSIONS: Record<ExportFormat, string> = { jpeg: 'jpg', tiff16: 'tif', png: 'png' };
export const DEFAULT_EXPORT: ExportOptions = { format: 'jpeg', quality: 92, longEdge: null, keepLocation: false };

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const { baseUrl, token } = await getConfig();
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers: { ...(init.headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const detail = body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string' ? body.detail : null;
    throw new Error(detail ?? `Export failed (${response.status}).`);
  }
  return response;
}

export const cancelExport = (sessionId: string) => api(`/api/export/sessions/${sessionId}`, { method: 'DELETE' }).catch(() => {});

/** Render an edit at full resolution with the preview's GPU pipeline and stream it, band by band,
 * to the engine, which assembles, resizes, and encodes it with colour profile and metadata.
 * Returns an export session; the main process saves its file straight to disk. */
export async function exportPhoto(photoId: string, settings: EditSettings, options: ExportOptions, onStatus: (status: string) => void,
  renderer?: DevelopRenderer, loaded?: DevelopSource, cancelled?: () => boolean): Promise<string> {
  performance.mark('export:start');
  onStatus('Preparing the full-resolution photo…');
  const source = loaded ?? await loadSource(photoId, 'full'); // reuse what Develop already has
  const owned = !renderer;
  const active = renderer ?? new DevelopRenderer(new OffscreenCanvas(1, 1));
  let session = '';
  let lastPercent = -5;
  try {
    active.setRetouch(await loadPatches(normalise(settings).retouch)); // before the upload: one pass
    active.setSource(source);
    active.setMasks(normalise(settings).masks, await loadMaskBitmaps(normalise(settings).masks));
    performance.mark('export:source-ready');
    const full = croppedSize(normalise(settings), source.width, source.height);
    const scale = options.longEdge ? Math.min(1, options.longEdge / Math.max(full.width, full.height)) : 1;
    const start = await api('/api/export/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ width: full.width, height: full.height, format: options.format, quality: options.quality,
        out_width: Math.max(1, Math.round(full.width * scale)), out_height: Math.max(1, Math.round(full.height * scale)),
        photo_id: photoId, keep_location: options.keepLocation }),
    });
    session = ((await start.json()) as { id: string }).id;
    await active.streamBands(settings, full.width, full.height, options.format === 'tiff16', async (band, y, rows) => {
      if (cancelled?.()) throw new Error('Export cancelled.');
      performance.mark(`export:band-${y}-rendered`);
      // A Blob body is streamed by Chromium and never copied into DevTools network events
      // (which inline plain byte bodies and can overwhelm a debugging connection).
      await api(`/api/export/sessions/${session}/rows?y=${y}&rows=${rows}`, { method: 'PUT', body: new Blob([band.buffer]), headers: { 'Content-Type': 'application/octet-stream' } });
    }, done => {
      const percent = Math.round(done * 100);
      if (percent === 100 || percent - lastPercent >= 5) { lastPercent = percent; onStatus(`Rendering… ${percent}%`); } // throttle UI updates
    });
    performance.mark('export:bands-sent');
    onStatus('Encoding…');
    await api(`/api/export/sessions/${session}/finish`, { method: 'POST' });
    performance.mark('export:encoded');
    return session;
  } catch (error) {
    if (session) void cancelExport(session);
    throw error;
  } finally {
    if (owned) active.dispose();
  }
}
