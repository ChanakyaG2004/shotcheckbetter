// Mirrors apps/backend/shotcheck/schemas/edits.py (EditSettings v1).
export interface BasicSettings {
  temperature: number; tint: number; exposure: number; contrast: number;
  highlights: number; shadows: number; whites: number; blacks: number;
  vibrance: number; saturation: number;
}
export interface CropSettings { left: number; top: number; right: number; bottom: number; angle: number }
export interface EditSettings { version: 1; basic: BasicSettings; crop: CropSettings }

export const DEFAULT_BASIC: BasicSettings = {
  temperature: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0,
  whites: 0, blacks: 0, vibrance: 0, saturation: 0,
};
export const DEFAULT_CROP: CropSettings = { left: 0, top: 0, right: 1, bottom: 1, angle: 0 };
export const DEFAULT_SETTINGS: EditSettings = { version: 1, basic: DEFAULT_BASIC, crop: DEFAULT_CROP };

export interface SliderSpec { key: keyof BasicSettings; label: string; min: number; max: number; step: number; unit?: string }
export const PANELS: { title: string; sliders: SliderSpec[] }[] = [
  { title: 'White balance', sliders: [
    { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1 },
    { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1 },
  ] },
  { title: 'Tone', sliders: [
    { key: 'exposure', label: 'Exposure', min: -5, max: 5, step: 0.05, unit: 'EV' },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
    { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
    { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
    { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1 },
    { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1 },
  ] },
  { title: 'Presence', sliders: [
    { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1 },
    { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
  ] },
];

export function formatValue(spec: SliderSpec, value: number): string {
  const text = spec.step < 1 ? value.toFixed(2) : String(Math.round(value));
  return value > 0 ? `+${text}` : text;
}

/** History label for a change, e.g. "Exposure +0.50". */
export function describeChange(before: EditSettings, after: EditSettings): string {
  const changed = PANELS.flatMap(panel => panel.sliders).filter(spec => before.basic[spec.key] !== after.basic[spec.key]);
  if (changed.length === 1) return `${changed[0].label} ${formatValue(changed[0], after.basic[changed[0].key])}`;
  if (changed.length > 1) return 'Adjustments';
  if (JSON.stringify(before.crop) !== JSON.stringify(after.crop)) return before.crop.angle !== after.crop.angle && before.crop.left === after.crop.left && before.crop.right === after.crop.right && before.crop.top === after.crop.top && before.crop.bottom === after.crop.bottom ? `Straighten ${after.crop.angle.toFixed(1)}°` : 'Crop';
  return 'Edit';
}

/** White-balance multipliers in linear light, normalised to keep neutral luminance. */
export function whiteBalance(temperature: number, tint: number): [number, number, number] {
  const k = temperature / 100, m = tint / 100;
  const raw: [number, number, number] = [1 + 0.35 * k, 1 - 0.25 * m, 1 - 0.35 * k];
  const luma = 0.2126 * raw[0] + 0.7152 * raw[1] + 0.0722 * raw[2];
  return [raw[0] / luma, raw[1] / luma, raw[2] / luma];
}
