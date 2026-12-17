import { getConfig, request } from '../services/api';
import { loadMaskBitmaps } from './maskAssets';
import { composeLayer, gridSize } from './masks';
import { componentLabel } from './maskEdit';
import { DEFAULT_LOCAL, MAX_RETOUCH, type EditSettings, type MaskComponent, type MaskLayer, type RetouchLayer, type RetouchVariant } from './settings';
import { activeVariants } from './retouch';

/** The selection being prepared for a removal, drawn with the mask tools. */
export const REMOVAL_ID = 'removal-selection';
export function emptySelection(): MaskLayer {
  return { id: REMOVAL_ID, name: 'Selection', enabled: true, invert: false, amount: 100, components: [], adjustments: { ...DEFAULT_LOCAL } };
}

/** Selections are uploaded at up to 4096 px, so edges stay precise on large photos. */
const SELECTION_EDGE = 4096;

async function uploadSelection(components: MaskComponent[], width: number, height: number): Promise<string> {
  const layer = { ...emptySelection(), components };
  const grid = gridSize(width, height, SELECTION_EDGE);
  const composed = composeLayer(layer, grid.width, grid.height, await loadMaskBitmaps([layer]));
  const canvas = new OffscreenCanvas(grid.width, grid.height);
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(grid.width, grid.height);
  for (let i = 0; i < composed.data.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, composed.data[i])) * 255);
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = v; image.data[i * 4 + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const png = await canvas.convertToBlob({ type: 'image/png' });
  const { baseUrl, token } = await getConfig();
  const response = await fetch(`${baseUrl}/api/mask-assets`, {
    method: 'POST', body: png, headers: { 'Content-Type': 'image/png', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) throw new Error('The selection could not be sent to the local engine.');
  return ((await response.json()) as { asset: string }).asset;
}

export interface RemovalResult { variants: RetouchVariant[]; protected: number; model: string }

/** Generate fills for a selection. `below`: the removals underneath (applied first). */
export async function generateRemoval(photoId: string, components: MaskComponent[], size: { width: number; height: number },
  protectSubjects: boolean, below: RetouchLayer[]): Promise<RemovalResult> {
  if (!components.length) throw new Error('Select what to remove first.');
  const mask = await uploadSelection(components, size.width, size.height);
  return request<RemovalResult>(`/api/photos/${photoId}/retouch/remove`, {
    method: 'POST', signal: AbortSignal.timeout(300000), // the first removal loads the model
    body: JSON.stringify({ mask, protect_subjects: protectSubjects, variants: 3, below: activeVariants(below) }),
  });
}

export function removalName(components: MaskComponent[]): string {
  const described = components.find(c => c.mode === 'add' && c.label.startsWith('“'));
  if (described) return `Remove ${described.label}`;
  if (components.every(c => c.kind === 'brush')) return 'Remove (brushed)';
  return `Remove ${componentLabel(components.find(c => c.mode === 'add') ?? components[0]).toLowerCase()}`;
}

export function newRetouchId(layers: RetouchLayer[]): string {
  for (let i = 1; ; i++) if (!layers.some(l => l.id === `remove-${i}`)) return `remove-${i}`;
}

export function addRetouch(settings: EditSettings, layer: RetouchLayer): EditSettings {
  return settings.retouch.length >= MAX_RETOUCH ? settings : { ...settings, retouch: [...settings.retouch, layer] };
}

export function updateRetouch(settings: EditSettings, id: string, update: (layer: RetouchLayer) => RetouchLayer): EditSettings {
  return { ...settings, retouch: settings.retouch.map(l => l.id === id ? update(l) : l) };
}
