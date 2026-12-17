import {
  DEFAULT_BASIC, DEFAULT_COLOR_GRADING, DEFAULT_COLOR_MIXER, DEFAULT_CROP, DEFAULT_DETAIL, DEFAULT_EFFECTS, DEFAULT_LENS, DEFAULT_TONE_CURVE, DEFAULT_TRANSFORM,
  type EditSettings,
} from './settings';

export type SettingsGroup = 'basic' | 'tone_curve' | 'color_mixer' | 'color_grading' | 'detail' | 'effects' | 'crop' | 'lens' | 'transform';
export const GROUPS: { key: SettingsGroup; label: string }[] = [
  { key: 'basic', label: 'Basic (tone, presence, white balance)' }, { key: 'tone_curve', label: 'Tone curve' },
  { key: 'color_mixer', label: 'Colour mixer' }, { key: 'color_grading', label: 'Colour grading' },
  { key: 'detail', label: 'Detail' }, { key: 'effects', label: 'Effects' }, { key: 'crop', label: 'Crop & geometry' },
  { key: 'lens', label: 'Lens corrections' }, { key: 'transform', label: 'Transform' },
];
const DEFAULTS: Record<SettingsGroup, unknown> = {
  basic: DEFAULT_BASIC, tone_curve: DEFAULT_TONE_CURVE, color_mixer: DEFAULT_COLOR_MIXER, color_grading: DEFAULT_COLOR_GRADING,
  detail: DEFAULT_DETAIL, effects: DEFAULT_EFFECTS, crop: DEFAULT_CROP, lens: DEFAULT_LENS, transform: DEFAULT_TRANSFORM,
};

export interface Preset { id: string; name: string; groups: SettingsGroup[]; patch: Partial<{ [K in SettingsGroup]: Partial<EditSettings[K]> }>; builtIn?: boolean }

/** Apply a preset's groups: each included group starts from its defaults, then the preset's
 * values. White balance is kept unless the preset sets it, so looks work across lighting. */
export function applyPreset(base: EditSettings, preset: Pick<Preset, 'groups' | 'patch'>): EditSettings {
  const next = { ...base } as Record<SettingsGroup, unknown> & EditSettings;
  for (const group of preset.groups) {
    const patch = (preset.patch[group] ?? {}) as Record<string, unknown>;
    const start = { ...(DEFAULTS[group] as object) } as Record<string, unknown>;
    if (group === 'basic') { start.temperature = base.basic.temperature; start.tint = base.basic.tint; }
    next[group] = { ...start, ...patch } as never;
  }
  return next;
}

/** Copy chosen groups from settings (for user presets and copy/paste). */
export function pickGroups(settings: EditSettings, groups: SettingsGroup[]): Preset['patch'] {
  return Object.fromEntries(groups.map(g => [g, settings[g]])) as Preset['patch'];
}

const grade = (hue: number, saturation: number, luminance = 0) => ({ hue, saturation, luminance });
export const BUILT_IN_PRESETS: Preset[] = [
  { id: 'bright-airy', name: 'Bright & airy', builtIn: true, groups: ['basic', 'tone_curve'], patch: {
    basic: { exposure: 0.35, contrast: -12, highlights: -35, shadows: 35, whites: 12, blacks: 8, vibrance: 12, clarity: -5 },
    tone_curve: { ...DEFAULT_TONE_CURVE, lights: 8, darks: 6 } } },
  { id: 'moody', name: 'Moody', builtIn: true, groups: ['basic', 'color_grading', 'effects'], patch: {
    basic: { exposure: -0.25, contrast: 18, highlights: -45, shadows: -8, blacks: -18, clarity: 12, vibrance: -8, saturation: -12 },
    color_grading: { ...DEFAULT_COLOR_GRADING, shadows: grade(225, 22), highlights: grade(50, 14) },
    effects: { vignette_amount: -22, vignette_feather: 70 } } },
  { id: 'warm-film', name: 'Warm film', builtIn: true, groups: ['basic', 'tone_curve', 'color_grading', 'effects'], patch: {
    basic: { temperature: 14, contrast: -6, highlights: -20, shadows: 10, vibrance: 6 },
    tone_curve: { ...DEFAULT_TONE_CURVE, rgb: [{ x: 0, y: 0.06 }, { x: 0.5, y: 0.5 }, { x: 1, y: 0.96 }] },
    color_grading: { ...DEFAULT_COLOR_GRADING, shadows: grade(200, 12), highlights: grade(55, 18) },
    effects: { grain_amount: 22, grain_size: 30 } } },
  { id: 'cool-clean', name: 'Cool & clean', builtIn: true, groups: ['basic'], patch: {
    basic: { temperature: -10, tint: -3, contrast: 10, highlights: -15, shadows: 10, clarity: 6, vibrance: 12 } } },
  { id: 'punchy', name: 'Punchy', builtIn: true, groups: ['basic'], patch: {
    basic: { contrast: 25, highlights: -20, shadows: 15, texture: 12, clarity: 15, dehaze: 8, vibrance: 25 } } },
  { id: 'soft-matte', name: 'Soft matte', builtIn: true, groups: ['basic', 'tone_curve'], patch: {
    basic: { contrast: -10, highlights: -15, shadows: 12 },
    tone_curve: { ...DEFAULT_TONE_CURVE, rgb: [{ x: 0, y: 0.09 }, { x: 0.25, y: 0.27 }, { x: 0.75, y: 0.76 }, { x: 1, y: 0.94 }] } } },
  { id: 'bw-neutral', name: 'B&W neutral', builtIn: true, groups: ['basic'], patch: {
    basic: { saturation: -100, contrast: 10, highlights: -10, shadows: 10 } } },
  { id: 'bw-contrast', name: 'B&W high contrast', builtIn: true, groups: ['basic', 'color_mixer', 'effects'], patch: {
    basic: { saturation: -100, contrast: 40, clarity: 20, highlights: -20, blacks: -12, whites: 12 },
    color_mixer: { ...DEFAULT_COLOR_MIXER, blue: { hue: 0, saturation: 0, luminance: -35 }, orange: { hue: 0, saturation: 0, luminance: 20 } },
    effects: { grain_amount: 15, vignette_amount: -15 } } },
];
