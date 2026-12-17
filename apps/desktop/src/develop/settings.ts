// Mirrors apps/backend/shotcheck/schemas/edits.py (EditSettings v2).
export interface CurvePoint { x: number; y: number }
export interface BasicSettings {
  temperature: number; tint: number; exposure: number; contrast: number;
  highlights: number; shadows: number; whites: number; blacks: number;
  texture: number; clarity: number; dehaze: number; vibrance: number; saturation: number;
}
export interface ToneCurve {
  highlights: number; lights: number; darks: number; shadows: number;
  split_shadows: number; split_midtones: number; split_highlights: number;
  rgb: CurvePoint[]; red: CurvePoint[]; green: CurvePoint[]; blue: CurvePoint[];
}
export interface HslBand { hue: number; saturation: number; luminance: number }
export const BANDS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export type Band = typeof BANDS[number];
export type ColorMixer = Record<Band, HslBand>;
export interface GradeWheel { hue: number; saturation: number; luminance: number }
export interface ColorGrading { shadows: GradeWheel; midtones: GradeWheel; highlights: GradeWheel; global: GradeWheel; blending: number; balance: number }
export interface DetailSettings { sharpen_amount: number; sharpen_radius: number; sharpen_detail: number; sharpen_masking: number; luminance_noise: number; color_noise: number }
export interface EffectsSettings {
  vignette_amount: number; vignette_midpoint: number; vignette_roundness: number; vignette_feather: number; vignette_highlights: number;
  grain_amount: number; grain_size: number; grain_roughness: number;
}
export interface LensSettings { distortion: number; vignetting: number; vignette_midpoint: number; ca_red: number; ca_blue: number }
export interface TransformSettings { vertical: number; horizontal: number; rotate: number; aspect: number; scale: number; offset_x: number; offset_y: number }
export interface CropSettings { left: number; top: number; right: number; bottom: number; angle: number; rotation: 0 | 90 | 180 | 270; flip_horizontal: boolean }
// Masks: geometry in source space (u, v in 0..1 of the unrotated, uncropped photo);
// sizes are fractions of the photo's long edge.
export interface BrushStroke { points: [number, number][]; size: number; feather: number; flow: number; erase: boolean }
export type MaskKind = 'brush' | 'linear' | 'radial' | 'bitmap';
export interface MaskComponent {
  kind: MaskKind; mode: 'add' | 'subtract' | 'intersect'; strokes: BrushStroke[];
  start: [number, number] | null; end: [number, number] | null; center: [number, number] | null;
  radius_x: number; radius_y: number; angle: number; feather: number; inside: boolean; asset: string | null; label: string;
}
export interface LocalAdjustments {
  exposure: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number;
  temperature: number; tint: number; saturation: number; clarity: number; texture: number; dehaze: number; sharpness: number;
}
export interface MaskLayer { id: string; name: string; enabled: boolean; invert: boolean; amount: number; components: MaskComponent[]; adjustments: LocalAdjustments }
/** An AI fill: RGB patch + blend weights over `box` (u0, v0, u1, v1 of the full-resolution
 * source). Linear value = srgbToLinear(patch) × scale. */
export interface RetouchVariant { patch: string; alpha: string; box: [number, number, number, number]; scale: number }
/** An AI removal, applied to the photo itself before crop and every adjustment. */
export interface RetouchLayer {
  id: string; name: string; enabled: boolean; components: MaskComponent[]; protect_subjects: boolean;
  variants: RetouchVariant[]; selected: number; model: string;
}
export const MAX_RETOUCH = 16;
export type Profile = 'neutral' | 'standard' | 'vivid';
export const PROFILES: { value: Profile; label: string; hint: string }[] = [
  { value: 'neutral', label: 'Neutral', hint: 'Flat, faithful starting point (default for JPEG, PNG, HEIC)' },
  { value: 'standard', label: 'Standard', hint: 'Gentle contrast and colour (default for RAW)' },
  { value: 'vivid', label: 'Vivid', hint: 'Punchy contrast and colour' },
];
/** What each profile adds to the basic sliders (in slider units), before the user's values. */
export const PROFILE_OFFSETS: Record<Profile, Partial<Record<'contrast' | 'blacks' | 'vibrance' | 'saturation', number>>> = {
  neutral: {}, standard: { contrast: 18, blacks: -4, vibrance: 10 }, vivid: { contrast: 30, blacks: -6, vibrance: 22, saturation: 8 },
};
export interface EditSettings {
  version: 2; profile: Profile; basic: BasicSettings; tone_curve: ToneCurve; color_mixer: ColorMixer; color_grading: ColorGrading;
  detail: DetailSettings; effects: EffectsSettings; crop: CropSettings; lens: LensSettings; transform: TransformSettings; masks: MaskLayer[]; retouch: RetouchLayer[];
}
export const MAX_MASKS = 8;
export const DEFAULT_LOCAL: LocalAdjustments = {
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0,
  saturation: 0, clarity: 0, texture: 0, dehaze: 0, sharpness: 0,
};
export function component(kind: MaskKind, fields: Partial<MaskComponent> = {}): MaskComponent {
  return { kind, mode: 'add', strokes: [], start: null, end: null, center: null, radius_x: 0.2, radius_y: 0.2, angle: 0, feather: 50, inside: true, asset: null, label: '', ...fields };
}

const line = (): CurvePoint[] => [{ x: 0, y: 0 }, { x: 1, y: 1 }];
const band = (): HslBand => ({ hue: 0, saturation: 0, luminance: 0 });
const wheel = (): GradeWheel => ({ hue: 0, saturation: 0, luminance: 0 });

export const DEFAULT_BASIC: BasicSettings = {
  temperature: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  texture: 0, clarity: 0, dehaze: 0, vibrance: 0, saturation: 0,
};
export const DEFAULT_TONE_CURVE: ToneCurve = {
  highlights: 0, lights: 0, darks: 0, shadows: 0, split_shadows: 0.25, split_midtones: 0.5, split_highlights: 0.75,
  rgb: line(), red: line(), green: line(), blue: line(),
};
export const DEFAULT_COLOR_MIXER = Object.fromEntries(BANDS.map(name => [name, band()])) as ColorMixer;
export const DEFAULT_COLOR_GRADING: ColorGrading = { shadows: wheel(), midtones: wheel(), highlights: wheel(), global: wheel(), blending: 50, balance: 0 };
export const DEFAULT_LENS: LensSettings = { distortion: 0, vignetting: 0, vignette_midpoint: 50, ca_red: 0, ca_blue: 0 };
export const DEFAULT_TRANSFORM: TransformSettings = { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 100, offset_x: 0, offset_y: 0 };
export const DEFAULT_DETAIL: DetailSettings = { sharpen_amount: 0, sharpen_radius: 1, sharpen_detail: 25, sharpen_masking: 0, luminance_noise: 0, color_noise: 0 };
export const DEFAULT_EFFECTS: EffectsSettings = {
  vignette_amount: 0, vignette_midpoint: 50, vignette_roundness: 0, vignette_feather: 50, vignette_highlights: 0,
  grain_amount: 0, grain_size: 25, grain_roughness: 50,
};
export const DEFAULT_CROP: CropSettings = { left: 0, top: 0, right: 1, bottom: 1, angle: 0, rotation: 0, flip_horizontal: false };
export const DEFAULT_SETTINGS: EditSettings = {
  version: 2, profile: 'neutral', basic: DEFAULT_BASIC, tone_curve: DEFAULT_TONE_CURVE, color_mixer: DEFAULT_COLOR_MIXER,
  color_grading: DEFAULT_COLOR_GRADING, detail: DEFAULT_DETAIL, effects: DEFAULT_EFFECTS, crop: DEFAULT_CROP, lens: DEFAULT_LENS, transform: DEFAULT_TRANSFORM, masks: [], retouch: [],
};

/** Upgrade older stored settings (v1: basic + crop) and fill any missing groups. */
export function normalise(settings: Partial<EditSettings> & { version?: number }): EditSettings {
  return {
    version: 2,
    profile: settings.profile ?? 'neutral',
    basic: { ...DEFAULT_BASIC, ...settings.basic },
    tone_curve: { ...DEFAULT_TONE_CURVE, ...settings.tone_curve },
    color_mixer: { ...DEFAULT_COLOR_MIXER, ...settings.color_mixer },
    color_grading: { ...DEFAULT_COLOR_GRADING, ...settings.color_grading },
    detail: { ...DEFAULT_DETAIL, ...settings.detail },
    effects: { ...DEFAULT_EFFECTS, ...settings.effects },
    crop: { ...DEFAULT_CROP, ...settings.crop },
    lens: { ...DEFAULT_LENS, ...settings.lens },
    transform: { ...DEFAULT_TRANSFORM, ...settings.transform },
    masks: (settings.masks ?? []).map(m => ({ ...m, adjustments: { ...DEFAULT_LOCAL, ...m.adjustments } })),
    retouch: settings.retouch ?? [],
  };
}

// ---- Control registry: one source of truth for labels, ranges, defaults, and history text.
type Group = 'basic' | 'detail' | 'effects' | 'color_grading' | 'lens' | 'transform';
export interface SliderSpec {
  group: Group; key: string; label: string; min: number; max: number; step: number; unit?: string;
  defaultValue: number; precision?: number; gradient?: string;
}
const s = (group: Group, key: string, label: string, min: number, max: number, step = 1, extra: Partial<SliderSpec> = {}): SliderSpec =>
  ({ group, key, label, min, max, step, defaultValue: 0, ...extra });

export const WHITE_BALANCE = [
  s('basic', 'temperature', 'Temp', -100, 100, 1, { gradient: 'linear-gradient(90deg,#4f7fd8,#e7e3d6,#e0a33c)' }),
  s('basic', 'tint', 'Tint', -100, 100, 1, { gradient: 'linear-gradient(90deg,#4fae58,#e7e3d6,#c35cc0)' }),
];
export const TONE = [
  s('basic', 'exposure', 'Exposure', -5, 5, 0.01, { unit: 'EV', precision: 2 }),
  s('basic', 'contrast', 'Contrast', -100, 100),
  s('basic', 'highlights', 'Highlights', -100, 100),
  s('basic', 'shadows', 'Shadows', -100, 100),
  s('basic', 'whites', 'Whites', -100, 100),
  s('basic', 'blacks', 'Blacks', -100, 100),
];
export const PRESENCE = [
  s('basic', 'texture', 'Texture', -100, 100),
  s('basic', 'clarity', 'Clarity', -100, 100),
  s('basic', 'dehaze', 'Dehaze', -100, 100),
  s('basic', 'vibrance', 'Vibrance', -100, 100),
  s('basic', 'saturation', 'Saturation', -100, 100),
];
export const SHARPENING = [
  s('detail', 'sharpen_amount', 'Sharpening', 0, 150),
  s('detail', 'sharpen_radius', 'Radius', 0.5, 3, 0.1, { defaultValue: 1, precision: 1 }),
  s('detail', 'sharpen_detail', 'Detail', 0, 100, 1, { defaultValue: 25 }),
  s('detail', 'sharpen_masking', 'Masking', 0, 100),
];
export const NOISE = [
  s('detail', 'luminance_noise', 'Noise reduction', 0, 100),
  s('detail', 'color_noise', 'Colour noise', 0, 100),
];
export const VIGNETTE = [
  s('effects', 'vignette_amount', 'Vignette', -100, 100),
  s('effects', 'vignette_midpoint', 'Midpoint', 0, 100, 1, { defaultValue: 50 }),
  s('effects', 'vignette_roundness', 'Roundness', -100, 100),
  s('effects', 'vignette_feather', 'Feather', 0, 100, 1, { defaultValue: 50 }),
  s('effects', 'vignette_highlights', 'Highlights', 0, 100),
];
export const GRAIN = [
  s('effects', 'grain_amount', 'Grain', 0, 100),
  s('effects', 'grain_size', 'Size', 0, 100, 1, { defaultValue: 25 }),
  s('effects', 'grain_roughness', 'Roughness', 0, 100, 1, { defaultValue: 50 }),
];
export const GRADING = [
  s('color_grading', 'blending', 'Blending', 0, 100, 1, { defaultValue: 50 }),
  s('color_grading', 'balance', 'Balance', -100, 100),
];
export const LENS = [
  s('lens', 'distortion', 'Distortion', -100, 100),
  s('lens', 'vignetting', 'Vignetting', -100, 100),
  s('lens', 'vignette_midpoint', 'Midpoint', 0, 100, 1, { defaultValue: 50 }),
];
export const CHROMATIC = [
  s('lens', 'ca_red', 'Red / cyan', -100, 100, 1, { gradient: 'linear-gradient(90deg,#3cc6c6,#e7e3d6,#d44)' }),
  s('lens', 'ca_blue', 'Blue / yellow', -100, 100, 1, { gradient: 'linear-gradient(90deg,#d8c43c,#e7e3d6,#3c62d8)' }),
];
export const TRANSFORM = [
  s('transform', 'vertical', 'Vertical', -100, 100),
  s('transform', 'horizontal', 'Horizontal', -100, 100),
  s('transform', 'rotate', 'Rotate', -10, 10, 0.1, { precision: 1, unit: '°' }),
  s('transform', 'aspect', 'Aspect', -100, 100),
  s('transform', 'scale', 'Scale', 50, 150, 1, { defaultValue: 100, unit: '%' }),
  s('transform', 'offset_x', 'Offset X', -100, 100),
  s('transform', 'offset_y', 'Offset Y', -100, 100),
];
export const ALL_SLIDERS = [...LENS, ...CHROMATIC, ...TRANSFORM, ...WHITE_BALANCE, ...TONE, ...PRESENCE, ...SHARPENING, ...NOISE, ...VIGNETTE, ...GRAIN, ...GRADING];

export function readSlider(settings: EditSettings, spec: SliderSpec): number {
  return (settings[spec.group] as unknown as Record<string, number>)[spec.key];
}
export function writeSlider(settings: EditSettings, spec: SliderSpec, value: number): EditSettings {
  return { ...settings, [spec.group]: { ...settings[spec.group], [spec.key]: value } };
}

export function formatValue(spec: Pick<SliderSpec, 'step' | 'precision' | 'min'>, value: number): string {
  const text = spec.precision ? value.toFixed(spec.precision) : String(Math.round(value));
  return value > 0 && spec.min < 0 ? `+${text}` : text;
}

const GROUP_TITLES: Record<string, string> = {
  basic: 'Basic', tone_curve: 'Tone curve', color_mixer: 'Colour mixer', color_grading: 'Colour grading',
  detail: 'Detail', effects: 'Effects', crop: 'Crop', lens: 'Lens corrections', transform: 'Transform', masks: 'Masks', retouch: 'Remove',
};

/** History label for a change, e.g. "Exposure +0.50", "Tone curve", "Rotate 90°". */
export function describeChange(before: EditSettings, after: EditSettings): string {
  const changedSliders = ALL_SLIDERS.filter(spec => readSlider(before, spec) !== readSlider(after, spec));
  const changedGroups = (Object.keys(GROUP_TITLES) as (keyof EditSettings)[])
    .filter(group => JSON.stringify(before[group]) !== JSON.stringify(after[group]));
  if (changedGroups.length === 1 && changedSliders.length === 1) {
    const spec = changedSliders[0];
    return `${spec.label} ${formatValue(spec, readSlider(after, spec))}`;
  }
  if (changedGroups.length === 1 && changedGroups[0] === 'crop') {
    const a = before.crop, b = after.crop;
    if (a.rotation !== b.rotation) return `Rotate ${b.rotation}°`;
    if (a.flip_horizontal !== b.flip_horizontal) return 'Flip horizontal';
    if (a.angle !== b.angle && a.left === b.left && a.right === b.right && a.top === b.top && a.bottom === b.bottom) return `Straighten ${b.angle.toFixed(1)}°`;
    return 'Crop';
  }
  if (changedGroups.length === 1) return GROUP_TITLES[changedGroups[0]];
  return changedGroups.length ? 'Adjustments' : 'Edit';
}

/** Size in pixels of the oriented (rotated/flipped) frame. */
export function orientedSize(crop: CropSettings, width: number, height: number): { width: number; height: number } {
  return crop.rotation === 90 || crop.rotation === 270 ? { width: height, height: width } : { width, height };
}

/** Largest scale of the crop (about its centre) that keeps all corners inside the straightened photo. */
export function constrainCrop(crop: CropSettings, width: number, height: number): CropSettings {
  if (!crop.angle) return crop;
  const frame = orientedSize(crop, width, height);
  const angle = crop.angle * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const inside = (scale: number) => {
    const cx = (crop.left + crop.right) / 2, cy = (crop.top + crop.bottom) / 2;
    const hw = (crop.right - crop.left) / 2 * scale, hh = (crop.bottom - crop.top) / 2 * scale;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([sx, sy]) => {
      const qx = (cx + sx * hw - 0.5) * frame.width, qy = (cy + sy * hh - 0.5) * frame.height;
      const px = cos * qx + sin * qy, py = -sin * qx + cos * qy; // back into the unrotated frame
      return Math.abs(px) <= frame.width / 2 + 1e-6 && Math.abs(py) <= frame.height / 2 + 1e-6;
    });
  };
  if (inside(1)) return crop;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (inside(mid)) lo = mid; else hi = mid; }
  const cx = (crop.left + crop.right) / 2, cy = (crop.top + crop.bottom) / 2;
  const hw = (crop.right - crop.left) / 2 * lo, hh = (crop.bottom - crop.top) / 2 * lo;
  return { ...crop, left: cx - hw, right: cx + hw, top: cy - hh, bottom: cy + hh };
}
