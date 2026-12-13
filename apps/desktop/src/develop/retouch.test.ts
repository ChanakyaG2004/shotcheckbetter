import { describe, expect, it } from 'vitest';
import { halfToFloat } from './color';
import { activeVariants, applyPatches, floatToHalf, placement, type LoadedPatch } from './retouch';
import type { RetouchLayer, RetouchVariant } from './settings';

function source(width: number, height: number) {
  const halfs = new Uint16Array(width * height * 3);
  for (let i = 0; i < halfs.length; i++) halfs[i] = floatToHalf(((i * 37) % 101) / 100);
  return { width, height, halfs };
}

/** A 4×3 patch at pixels x 5..9, y 2..5 of a 20×10 source: weight 255 in the middle column,
 * 0 at the left edge, partial elsewhere; RGB mid grey. */
function patch(scale = 1): LoadedPatch {
  const width = 4, height = 3, rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4;
    rgba[p] = rgba[p + 1] = rgba[p + 2] = 128;
    rgba[p + 3] = x === 0 ? 0 : x === 2 ? 255 : 100;
  }
  const variant: RetouchVariant = { patch: 'a'.repeat(24), alpha: 'b'.repeat(24), box: [5 / 20, 2 / 10, 9 / 20, 5 / 10], scale };
  return { key: 'k', variant, width, height, rgba };
}

describe('retouch compositing', () => {
  it('round-trips half floats', () => {
    for (const v of [0, 1, 0.5, 0.1, 2.75, 1e-3, 65504, -3.5]) expect(halfToFloat(floatToHalf(v))).toBeCloseTo(v, v > 1 ? 1 : 3);
    for (let h = 0; h < 0x7c00; h += 97) expect(floatToHalf(halfToFloat(h))).toBe(h); // exact for every finite half
  });

  it('never writes pixels with zero weight (I1) and fully replaces at full weight', () => {
    const base = source(20, 10), p = patch(2);
    const out = applyPatches(base, [p]);
    let changed = 0;
    for (let y = 0; y < 10; y++) for (let x = 0; x < 20; x++) for (let c = 0; c < 3; c++) {
      const i = (y * 20 + x) * 3 + c;
      const inside = x >= 5 && x < 9 && y >= 2 && y < 5;
      const weight = inside ? p.rgba[((y - 2) * 4 + (x - 5)) * 4 + 3] : 0;
      if (weight === 0) expect(out.halfs[i]).toBe(base.halfs[i]);
      else changed++;
      if (weight === 255) expect(halfToFloat(out.halfs[i])).toBeCloseTo(((128 / 255 + 0.055) / 1.055) ** 2.4 * 2, 3);
    }
    expect(changed).toBe(3 * 3 * 3); // three columns with weight, three rows, three channels
    expect(base.halfs).toEqual(source(20, 10).halfs); // the input is not modified
  });

  it('places patches exactly at full resolution and filtered on smaller proxies', () => {
    const p = patch();
    expect(placement(p.variant, 4, 3, 20, 10).exact).toBe(true);
    expect(placement(p.variant, 4, 3, 10, 5).exact).toBe(false);
    const proxy = applyPatches(source(10, 5), [p]); // half size: still only touches the box
    const base = source(10, 5);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 10; x++) {
      if (x >= 2.5 && x < 4.5 && y >= 1 && y < 2.5) continue;
      for (let c = 0; c < 3; c++) expect(proxy.halfs[(y * 10 + x) * 3 + c]).toBe(base.halfs[(y * 10 + x) * 3 + c]);
    }
  });

  it('applies the chosen variant of enabled layers, in order', () => {
    const v = (n: string): RetouchVariant => ({ patch: n.repeat(24), alpha: n.repeat(24), box: [0, 0, 1, 1], scale: 1 });
    const layer = (id: string, enabled: boolean, selected: number): RetouchLayer =>
      ({ id, name: id, enabled, components: [], protect_subjects: true, variants: [v('a'), v('b')], selected, model: '' });
    expect(activeVariants([layer('1', true, 1), layer('2', false, 0), layer('3', true, 0)]).map(x => x.patch[0])).toEqual(['b', 'a']);
  });
});
