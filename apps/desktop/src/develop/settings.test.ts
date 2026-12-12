import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, describeChange, formatValue, PANELS, whiteBalance } from './settings';

it('white balance keeps neutral luminance and is identity at zero', () => {
  expect(whiteBalance(0, 0)).toEqual([1, 1, 1]);
  for (const [t, m] of [[60, 0], [-80, 30], [20, -100]]) {
    const [r, g, b] = whiteBalance(t, m);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeCloseTo(1, 10);
  }
  const [warmR, , warmB] = whiteBalance(50, 0);
  expect(warmR).toBeGreaterThan(warmB);
});

it('labels a single change precisely and multiple changes generically', () => {
  const exposure = PANELS[1].sliders[0];
  expect(formatValue(exposure, 0.5)).toBe('+0.50');
  expect(formatValue(PANELS[1].sliders[1], -12)).toBe('-12');
  const brighter = { ...DEFAULT_SETTINGS, basic: { ...DEFAULT_SETTINGS.basic, exposure: 0.5 } };
  expect(describeChange(DEFAULT_SETTINGS, brighter)).toBe('Exposure +0.50');
  expect(describeChange(DEFAULT_SETTINGS, { ...brighter, basic: { ...brighter.basic, contrast: 10 } })).toBe('Adjustments');
  expect(describeChange(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, crop: { ...DEFAULT_SETTINGS.crop, angle: 2 } })).toBe('Straighten 2.0°');
  expect(describeChange(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, crop: { ...DEFAULT_SETTINGS.crop, left: 0.1 } })).toBe('Crop');
});
