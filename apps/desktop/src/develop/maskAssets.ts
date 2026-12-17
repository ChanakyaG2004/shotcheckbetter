import { getConfig } from '../services/api';
import { bitmapAssets, type Bitmap } from './masks';
import type { MaskLayer } from './settings';

const cache = new Map<string, Promise<Bitmap>>();

async function load(asset: string): Promise<Bitmap> {
  const { baseUrl, token } = await getConfig();
  const response = await fetch(`${baseUrl}/api/mask-assets/${asset}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error('A mask could not be loaded.');
  const image = await createImageBitmap(await response.blob());
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const rgba = context.getImageData(0, 0, image.width, image.height).data;
  const data = new Uint8Array(image.width * image.height);
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
  return { width: image.width, height: image.height, data };
}

/** Decoded AI mask bitmaps for these layers (cached; assets are immutable). */
export async function loadMaskBitmaps(layers: MaskLayer[]): Promise<Map<string, Bitmap>> {
  const assets = bitmapAssets(layers);
  const entries = await Promise.all(assets.map(async asset => {
    if (!cache.has(asset)) cache.set(asset, load(asset).catch(error => { cache.delete(asset); throw error; }));
    return [asset, await cache.get(asset)!] as const;
  }));
  return new Map(entries);
}
