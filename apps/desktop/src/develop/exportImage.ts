import { getConfig } from '../services/api';
import { croppedSize, DevelopRenderer } from './renderer';
import { normalise, type EditSettings } from './settings';
import { loadSource } from './source';

export type ExportFormat = 'jpeg' | 'tiff16' | 'png';
export interface ExportOptions { format: ExportFormat; quality: number; longEdge: number | null; keepLocation: boolean }
export const EXTENSIONS: Record<ExportFormat, string> = { jpeg: 'jpg', tiff16: 'tif', png: 'png' };
export const DEFAULT_EXPORT: ExportOptions = { format: 'jpeg', quality: 92, longEdge: null, keepLocation: false };

/** Area-average downscale (box filter): no aliasing, unlike sampling at the smaller size. */
export function downscale(pixels: Float32Array | Uint8ClampedArray, width: number, height: number, channels: number, outWidth: number, outHeight: number): Float32Array {
  const out = new Float32Array(outWidth * outHeight * channels);
  const sx = width / outWidth, sy = height / outHeight;
  for (let y = 0; y < outHeight; y++) {
    const y0 = y * sy, y1 = y0 + sy;
    for (let x = 0; x < outWidth; x++) {
      const x0 = x * sx, x1 = x0 + sx;
      const sum = new Array(channels).fill(0); let area = 0;
      for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
        const wy = Math.min(py + 1, y1) - Math.max(py, y0);
        for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
          const w = wy * (Math.min(px + 1, x1) - Math.max(px, x0));
          const i = (py * width + px) * channels;
          for (let c = 0; c < channels; c++) sum[c] += pixels[i + c] * w;
          area += w;
        }
      }
      const o = (y * outWidth + x) * channels;
      for (let c = 0; c < channels; c++) out[o + c] = sum[c] / area;
    }
  }
  return out;
}

async function encode(body: Uint8Array<ArrayBuffer>, width: number, height: number, photoId: string, options: ExportOptions): Promise<Uint8Array> {
  const { baseUrl, token } = await getConfig();
  const params = new URLSearchParams({ width: String(width), height: String(height), format: options.format, quality: String(options.quality), photo_id: photoId, keep_location: String(options.keepLocation) });
  const response = await fetch(`${baseUrl}/api/export/encode?${params}`, {
    method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) throw new Error(`Encoding failed (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Render an edit at full resolution with the preview's GPU pipeline, then encode with metadata. */
export async function exportPhoto(photoId: string, settings: EditSettings, options: ExportOptions, onStatus: (status: string) => void, renderer?: DevelopRenderer): Promise<Uint8Array> {
  onStatus('Preparing the full-resolution photo…');
  const source = await loadSource(photoId, 'full');
  const owned = !renderer;
  const active = renderer ?? new DevelopRenderer(new OffscreenCanvas(1, 1));
  try {
    active.setSource(source);
    const full = croppedSize(normalise(settings), source.width, source.height);
    const scale = options.longEdge ? Math.min(1, options.longEdge / Math.max(full.width, full.height)) : 1;
    const out = { width: Math.max(1, Math.round(full.width * scale)), height: Math.max(1, Math.round(full.height * scale)) };
    const progress = (done: number) => onStatus(`Rendering… ${Math.round(done * 100)}%`);
    let body: Uint8Array<ArrayBuffer>;
    if (options.format === 'tiff16') {
      let rgb = active.renderFloat(settings, full.width, full.height, 2048, progress);
      if (scale < 1) { onStatus('Resizing…'); rgb = downscale(rgb, full.width, full.height, 3, out.width, out.height); }
      const sixteen = new Uint16Array(rgb.length);
      for (let i = 0; i < rgb.length; i++) sixteen[i] = Math.round(Math.min(1, Math.max(0, rgb[i])) * 65535);
      body = new Uint8Array(sixteen.buffer);
    } else {
      const rgba = active.renderPixels(settings, full.width, full.height, 2048, progress);
      if (scale < 1) {
        onStatus('Resizing…');
        const small = downscale(rgba, full.width, full.height, 4, out.width, out.height);
        body = Uint8Array.from(small, v => Math.round(v));
      } else body = new Uint8Array(rgba.buffer);
    }
    onStatus('Encoding…');
    return await encode(body, out.width, out.height, photoId, options);
  } finally {
    if (owned) active.dispose();
  }
}
