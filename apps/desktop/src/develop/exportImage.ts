import { croppedSize, DevelopRenderer } from './renderer';
import type { EditSettings } from './settings';
import { loadSource } from './source';

export interface ExportOptions { quality: number; longEdge: number | null }

/** Render the edit at full resolution with the same GPU pipeline as the preview, then encode JPEG. */
export async function exportJpeg(photoId: string, settings: EditSettings, options: ExportOptions, onStatus: (status: string) => void): Promise<Uint8Array> {
  onStatus('Preparing the full-resolution photo…');
  const source = await loadSource(photoId, 'full');
  const renderer = new DevelopRenderer(new OffscreenCanvas(1, 1));
  try {
    renderer.setSource(source);
    const size = croppedSize(settings, source.width, source.height);
    const pixels = renderer.renderPixels(settings, size.width, size.height, 2048, done => onStatus(`Rendering… ${Math.round(done * 100)}%`));
    const full = new OffscreenCanvas(size.width, size.height);
    full.getContext('2d')!.putImageData(new ImageData(pixels, size.width, size.height), 0, 0);
    let output = full;
    const scale = options.longEdge ? Math.min(1, options.longEdge / Math.max(size.width, size.height)) : 1;
    if (scale < 1) {
      output = new OffscreenCanvas(Math.round(size.width * scale), Math.round(size.height * scale));
      const context = output.getContext('2d')!;
      context.imageSmoothingQuality = 'high';
      context.drawImage(full, 0, 0, output.width, output.height);
    }
    onStatus('Encoding JPEG…');
    const blob = await output.convertToBlob({ type: 'image/jpeg', quality: options.quality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    renderer.dispose();
  }
}
