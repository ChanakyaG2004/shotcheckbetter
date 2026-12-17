import { describe, expect, it } from 'vitest';
import { apply, IDENTITY, neutralise, planckianXy, whiteBalanceMatrix } from './color';
import { buildCurveLut, curveIsIdentity, LUT_SIZE, monotoneSpline, parametric } from './curve';
import { sourceCoordinate } from './geometry';
import { applyPreset, BUILT_IN_PRESETS } from './presets';
import { constrainCrop, DEFAULT_SETTINGS, DEFAULT_TONE_CURVE, describeChange, formatValue, normalise, TONE } from './settings';

describe('white balance', () => {
  it('is exactly identity at zero and keeps neutral luminance', () => {
    expect(whiteBalanceMatrix(0, 0)).toBe(IDENTITY);
    for (const [t, m] of [[40, 0], [-60, 25], [10, -80]]) {
      const [r, g, b] = apply(whiteBalanceMatrix(t, m), [1, 1, 1]);
      expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(1, 2);
    }
  });
  it('warms with positive temperature and turns magenta with positive tint', () => {
    const [r, , b] = apply(whiteBalanceMatrix(40, 0), [1, 1, 1]);
    expect(r).toBeGreaterThan(b);
    const [r2, g2, b2] = apply(whiteBalanceMatrix(0, 50), [1, 1, 1]);
    expect(g2).toBeLessThan((r2 + b2) / 2);
  });
  it('follows the Planckian locus', () => {
    const [x, y] = planckianXy(5000);
    expect(x).toBeCloseTo(0.3451, 3);
    expect(y).toBeCloseTo(0.3516, 3);
  });
  it('eyedropper neutralises a colour cast', () => {
    const warmGrey: [number, number, number] = [0.24, 0.18, 0.12];
    const { temperature, tint } = neutralise(warmGrey);
    expect(temperature).toBeLessThan(0);
    const [r, g, b] = apply(whiteBalanceMatrix(temperature, tint), warmGrey);
    expect(Math.max(r, g, b) / Math.min(r, g, b)).toBeLessThan(1.04);
  });
});

describe('tone curve', () => {
  it('splines pass through points without overshoot', () => {
    const f = monotoneSpline([{ x: 0, y: 0 }, { x: 0.3, y: 0.2 }, { x: 0.6, y: 0.85 }, { x: 1, y: 1 }]);
    expect(f(0.3)).toBeCloseTo(0.2, 6);
    expect(f(0.6)).toBeCloseTo(0.85, 6);
    let previous = -1;
    for (let i = 0; i <= 100; i++) { const y = f(i / 100); expect(y).toBeGreaterThanOrEqual(previous - 1e-9); expect(y).toBeLessThanOrEqual(1); previous = y; }
  });
  it('identity curve is detected and the LUT is monotone', () => {
    expect(curveIsIdentity(DEFAULT_TONE_CURVE)).toBe(true);
    const curve = { ...DEFAULT_TONE_CURVE, shadows: 60, highlights: -60, rgb: [{ x: 0, y: 0.05 }, { x: 1, y: 0.95 }] };
    expect(curveIsIdentity(curve)).toBe(false);
    const lut = buildCurveLut(curve);
    for (let i = 1; i < LUT_SIZE; i++) expect(lut[i * 4 + 3]).toBeGreaterThanOrEqual(lut[(i - 1) * 4 + 3]);
    expect(lut[3]).toBeCloseTo(0.05, 2);
    expect(parametric({ ...DEFAULT_TONE_CURVE, shadows: 100 })(0.12)).toBeGreaterThan(0.12);
    expect(parametric({ ...DEFAULT_TONE_CURVE, shadows: 100 })(0)).toBe(0);
  });
});

describe('geometry', () => {
  it('maps crop space through rotation and flip like the shader', () => {
    const settings = DEFAULT_SETTINGS;
    expect(sourceCoordinate(settings, { x: 0.25, y: 0.75 }, 400, 200)).toEqual({ u: 0.25, v: 0.75 });
    const rotated = { ...settings, crop: { ...settings.crop, rotation: 90 as const } };
    const top = sourceCoordinate(rotated, { x: 0, y: 0 }, 400, 200); // top-left after a clockwise turn = bottom-left of source
    expect(top.u).toBeCloseTo(0); expect(top.v).toBeCloseTo(1);
    const flipped = { ...settings, crop: { ...settings.crop, flip_horizontal: true } };
    expect(sourceCoordinate(flipped, { x: 0.1, y: 0.5 }, 400, 200).u).toBeCloseTo(0.9);
  });
  it('keeps a straightened crop inside the photo', () => {
    const crop = constrainCrop({ ...DEFAULT_SETTINGS.crop, angle: 10 }, 3000, 2000);
    expect(crop.right - crop.left).toBeLessThan(1);
    const rad = 10 * Math.PI / 180;
    for (const [x, y] of [[crop.left, crop.top], [crop.right, crop.bottom]]) {
      const qx = (x - 0.5) * 3000, qy = (y - 0.5) * 2000;
      expect(Math.abs(Math.cos(rad) * qx + Math.sin(rad) * qy)).toBeLessThanOrEqual(1500 + 1e-6);
      expect(Math.abs(-Math.sin(rad) * qx + Math.cos(rad) * qy)).toBeLessThanOrEqual(1000 + 1e-6);
    }
  });
});

describe('settings and presets', () => {
  it('labels changes and upgrades v1 settings', () => {
    expect(formatValue(TONE[0], 0.5)).toBe('+0.50');
    const brighter = { ...DEFAULT_SETTINGS, basic: { ...DEFAULT_SETTINGS.basic, exposure: 0.5 } };
    expect(describeChange(DEFAULT_SETTINGS, brighter)).toBe('Exposure +0.50');
    expect(describeChange(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, tone_curve: { ...DEFAULT_TONE_CURVE, darks: 10 } })).toBe('Tone curve');
    expect(describeChange(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, crop: { ...DEFAULT_SETTINGS.crop, rotation: 90 } })).toBe('Rotate 90°');
    const v1 = normalise({ version: 1, basic: { ...DEFAULT_SETTINGS.basic, exposure: 1 } } as never);
    expect(v1.version).toBe(2);
    expect(v1.basic.exposure).toBe(1);
    expect(v1.detail.sharpen_amount).toBe(0);
  });
  it('presets replace their groups but keep white balance', () => {
    const base = { ...DEFAULT_SETTINGS, basic: { ...DEFAULT_SETTINGS.basic, temperature: 30, clarity: 50 } };
    const result = applyPreset(base, BUILT_IN_PRESETS.find(p => p.id === 'punchy')!);
    expect(result.basic.temperature).toBe(30);
    expect(result.basic.clarity).toBe(15);
    expect(result.tone_curve).toBe(base.tone_curve);
  });
});
