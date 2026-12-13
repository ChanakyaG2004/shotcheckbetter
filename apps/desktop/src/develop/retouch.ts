import { getConfig } from '../services/api';
import { halfToFloat } from './color';
import type { RetouchLayer, RetouchVariant } from './settings';
import type { DevelopSource } from './source';

/** A decoded patch: RGBA bytes, RGB = sRGB-encoded (linear / scale), A = blend weight. */
export interface LoadedPatch { key: string; variant: RetouchVariant; width: number; height: number; rgba: Uint8Array }

/** The variants that apply, bottom to top: enabled layers, each with its chosen fill. */
export function activeVariants(layers: RetouchLayer[]): RetouchVariant[] {
  return layers.filter(l => l.enabled && l.variants[l.selected]).map(l => l.variants[l.selected]);
}

const variantKey = (v: RetouchVariant) => `${v.patch}:${v.alpha}:${v.box.join(',')}:${v.scale}`;
const cache = new Map<string, Promise<LoadedPatch>>();

async function pixels(asset: string): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const { baseUrl, token } = await getConfig();
  const response = await fetch(`${baseUrl}/api/mask-assets/${asset}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error('A removal could not be loaded. Delete it and remove the object again.');
  // No colour management or premultiplication: the bytes are data, not a picture.
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = canvas.getContext('2d', { colorSpace: 'srgb' })!;
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
}

async function load(variant: RetouchVariant): Promise<LoadedPatch> {
  const [rgb, alpha] = await Promise.all([pixels(variant.patch), pixels(variant.alpha)]);
  if (rgb.width !== alpha.width || rgb.height !== alpha.height) throw new Error('A removal patch is damaged.');
  const rgba = new Uint8Array(rgb.width * rgb.height * 4);
  for (let i = 0; i < rgb.width * rgb.height; i++) {
    rgba[i * 4] = rgb.data[i * 4]; rgba[i * 4 + 1] = rgb.data[i * 4 + 1]; rgba[i * 4 + 2] = rgb.data[i * 4 + 2];
    rgba[i * 4 + 3] = alpha.data[i * 4];
  }
  return { key: variantKey(variant), variant, width: rgb.width, height: rgb.height, rgba };
}

/** Decoded patches for the active removals, in order (cached; assets are immutable). */
export async function loadPatches(layers: RetouchLayer[]): Promise<LoadedPatch[]> {
  return Promise.all(activeVariants(layers).map(variant => {
    const key = variantKey(variant);
    if (!cache.has(key)) cache.set(key, load(variant).catch(error => { cache.delete(key); throw error; }));
    return cache.get(key)!;
  }));
}

/** The copy shader composites at most this many removals (uniform array size). */
export const MAX_PATCH_UNIFORMS = 16;

export function patchesKey(patches: LoadedPatch[]): string { return patches.map(p => p.key).join('|'); }

// ---- Half floats (IEEE 754 binary16), for the CPU compositor.
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
export function floatToHalf(value: number): number {
  f32[0] = value;
  const x = u32[0], sign = (x >> 16) & 0x8000, exponent = (x >> 23) & 0xff, mantissa = x & 0x7fffff;
  if (exponent === 255) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  const e = exponent - 127 + 15;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    const m = (mantissa | 0x800000) >> (1 - e);
    return sign | ((m + 0x1000) >> 13); // round half up
  }
  const rounded = (e << 10) | (mantissa >> 13);
  const rest = mantissa & 0x1fff;
  return sign | (rest > 0x1000 || (rest === 0x1000 && rounded & 1) ? rounded + 1 : rounded); // round half to even
}

const toLinear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

/** Where a patch lands in a source of this size, in (possibly fractional) pixels, and whether
 * its pixels align 1:1 with the source's (full resolution), so they are read exactly. */
export function placement(variant: RetouchVariant, patchWidth: number, patchHeight: number, width: number, height: number) {
  const [u0, v0, u1, v1] = variant.box;
  const box = [u0 * width, v0 * height, u1 * width, v1 * height] as const;
  const aligned = (n: number) => Math.abs(n - Math.round(n)) < 1e-3;
  const exact = aligned(box[0]) && aligned(box[1]) && Math.abs(box[2] - box[0] - patchWidth) < 1e-3 && Math.abs(box[3] - box[1] - patchHeight) < 1e-3;
  return { box, exact };
}

/** CPU version of the GPU compositor (the copy shader): returns a new source with the patches
 * applied. Pixels with zero weight are never written. Used when the GPU lacks float targets. */
export function applyPatches(source: DevelopSource, patches: LoadedPatch[]): DevelopSource {
  if (!patches.length) return source;
  const halfs = source.halfs.slice();
  for (const patch of patches) {
    const { box } = placement(patch.variant, patch.width, patch.height, source.width, source.height);
    const x0 = Math.max(0, Math.floor(box[0])), x1 = Math.min(source.width, Math.ceil(box[2]));
    const y0 = Math.max(0, Math.floor(box[1])), y1 = Math.min(source.height, Math.ceil(box[3]));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const qx = x + 0.5, qy = y + 0.5;
      if (qx < box[0] || qy < box[1] || qx >= box[2] || qy >= box[3]) continue;
      // Nearest patch pixel (matches the shader's exact path at full resolution).
      const px = Math.min(patch.width - 1, Math.floor((qx - box[0]) / (box[2] - box[0]) * patch.width));
      const py = Math.min(patch.height - 1, Math.floor((qy - box[1]) / (box[3] - box[1]) * patch.height));
      const p = (py * patch.width + px) * 4, a = patch.rgba[p + 3] / 255;
      if (a === 0) continue;
      const i = (y * source.width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const original = halfToFloat(halfs[i + c]);
        const fill = toLinear(patch.rgba[p + c] / 255) * patch.variant.scale;
        halfs[i + c] = floatToHalf(original * (1 - a) + fill * a);
      }
    }
  }
  return { width: source.width, height: source.height, halfs };
}
