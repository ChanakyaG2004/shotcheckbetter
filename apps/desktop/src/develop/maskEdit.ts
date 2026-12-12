import { component, DEFAULT_LOCAL, MAX_MASKS, type EditSettings, type LocalAdjustments, type MaskComponent, type MaskLayer } from './settings';

export type MaskTool = 'brush' | 'linear' | 'radial' | 'object';
export type ComponentMode = MaskComponent['mode'];

export const LOCAL_SLIDERS: { key: keyof LocalAdjustments; label: string; min: number; max: number; step: number; unit?: string; gradient?: string }[] = [
  { key: 'temperature', label: 'Temp', min: -100, max: 100, step: 1, gradient: 'linear-gradient(90deg, #4a7bd0, #e8e8e8, #e0b040)' },
  { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1, gradient: 'linear-gradient(90deg, #4caf50, #e8e8e8, #c050c0)' },
  { key: 'exposure', label: 'Exposure', min: -4, max: 4, step: 0.01, unit: 'EV' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
  { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1 },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1 },
  { key: 'texture', label: 'Texture', min: -100, max: 100, step: 1 },
  { key: 'clarity', label: 'Clarity', min: -100, max: 100, step: 1 },
  { key: 'dehaze', label: 'Dehaze', min: -100, max: 100, step: 1 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
  { key: 'sharpness', label: 'Sharpness', min: -100, max: 100, step: 1 },
];

export function newLayerId(layers: MaskLayer[]): string {
  for (let i = 1; ; i++) if (!layers.some(l => l.id === `mask-${i}`)) return `mask-${i}`;
}

/** Add a layer holding one component; returns the new settings and the layer's id (or null when full). */
export function addLayer(settings: EditSettings, first: MaskComponent, name: string): { settings: EditSettings; id: string | null } {
  if (settings.masks.length >= MAX_MASKS) return { settings, id: null };
  const id = newLayerId(settings.masks);
  const layer: MaskLayer = { id, name, enabled: true, invert: false, amount: 100, components: [first], adjustments: { ...DEFAULT_LOCAL } };
  return { settings: { ...settings, masks: [...settings.masks, layer] }, id };
}

export function updateLayer(settings: EditSettings, id: string, update: (layer: MaskLayer) => MaskLayer): EditSettings {
  return { ...settings, masks: settings.masks.map(l => l.id === id ? update(l) : l) };
}

export function removeLayer(settings: EditSettings, id: string): EditSettings {
  return { ...settings, masks: settings.masks.filter(l => l.id !== id) };
}

export function duplicateLayer(settings: EditSettings, id: string): { settings: EditSettings; id: string | null } {
  const layer = settings.masks.find(l => l.id === id);
  if (!layer || settings.masks.length >= MAX_MASKS) return { settings, id: null };
  const copy = { ...structuredClone(layer), id: newLayerId(settings.masks), name: `${layer.name} copy` };
  const index = settings.masks.indexOf(layer);
  return { settings: { ...settings, masks: [...settings.masks.slice(0, index + 1), copy, ...settings.masks.slice(index + 1)] }, id: copy.id };
}

export function updateComponent(settings: EditSettings, id: string, index: number, update: (c: MaskComponent) => MaskComponent): EditSettings {
  return updateLayer(settings, id, l => ({ ...l, components: l.components.map((c, i) => i === index ? update(c) : c) }));
}

export function addComponent(settings: EditSettings, id: string, c: MaskComponent): EditSettings {
  return updateLayer(settings, id, l => l.components.length >= 50 ? l : { ...l, components: [...l.components, c] });
}

export function removeComponent(settings: EditSettings, id: string, index: number): EditSettings {
  return updateLayer(settings, id, l => ({ ...l, components: l.components.filter((_, i) => i !== index) }));
}

export function componentLabel(c: MaskComponent): string {
  if (c.label) return c.label;
  return { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient', bitmap: 'Selection' }[c.kind];
}

/** Default component for a geometric tool, before the user drags it into place. */
export function geometric(kind: 'linear' | 'radial' | 'brush', mode: ComponentMode): MaskComponent {
  return component(kind, { mode, label: componentLabel(component(kind)) });
}

/** Thin out a brush path: drop points closer than `minimum` (source-normalised) to the last kept one. */
export function appendPoint(points: [number, number][], point: [number, number], minimum: number): [number, number][] {
  const last = points[points.length - 1];
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < minimum) return points;
  return points.length >= 5000 ? points : [...points, point];
}
