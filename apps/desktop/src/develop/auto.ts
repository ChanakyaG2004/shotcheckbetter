import type { DevelopRenderer } from './renderer';
import { DEFAULT_BASIC, type BasicSettings, type EditSettings } from './settings';

const percentile = (bins: Uint32Array, p: number) => {
  const total = bins.reduce((a, b) => a + b, 0) || 1;
  let sum = 0;
  for (let i = 0; i < bins.length; i++) { sum += bins[i]; if (sum / total >= p) return (i + 0.5) / bins.length; }
  return 1;
};

/** Automatic tone: exposure centres the midtones, then highlights/shadows/whites/blacks
 * recover clipping and use the full range. Measured on the GPU render, so it sees the
 * real result of white balance, curves, and colour settings. */
export function autoTone(renderer: DevelopRenderer, settings: EditSettings): Partial<BasicSettings> {
  const neutral = (basic: Partial<BasicSettings>): EditSettings => ({
    ...settings, basic: { ...DEFAULT_BASIC, temperature: settings.basic.temperature, tint: settings.basic.tint, texture: settings.basic.texture, clarity: settings.basic.clarity, dehaze: settings.basic.dehaze, vibrance: settings.basic.vibrance, saturation: settings.basic.saturation, ...basic },
  });
  let exposure = 0;
  for (let i = 0; i < 4; i++) {
    const median = percentile(renderer.histogram(neutral({ exposure }), 256).luma, 0.5);
    const linear = median <= 0.04045 ? median / 12.92 : ((median + 0.055) / 1.055) ** 2.4;
    exposure = Math.max(-3, Math.min(3, exposure + Math.log2(0.18 / Math.max(linear, 1e-4)) * 0.8));
  }
  const histogram = renderer.histogram(neutral({ exposure }), 256);
  const high = percentile(histogram.luma, 0.995), low = percentile(histogram.luma, 0.005);
  const total = histogram.luma.reduce((a, b) => a + b, 0) || 1;
  const clipped = histogram.clippedHighlights / total;
  const round = (v: number) => Math.round(Math.max(-100, Math.min(100, v)));
  return {
    exposure: Math.round(exposure * 100) / 100,
    highlights: round(clipped > 0.002 ? -30 - clipped * 400 : high > 0.92 ? -20 : 0),
    shadows: round(low < 0.06 ? 25 : low < 0.12 ? 12 : 0),
    whites: round((0.96 - high) * 120),
    blacks: round((0.03 - low) * 160),
    contrast: 0,
  };
}
