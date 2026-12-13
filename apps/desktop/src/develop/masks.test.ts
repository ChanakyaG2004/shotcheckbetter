import { describe, expect, it } from 'vitest';
import { composeLayer, gridSize, paintStroke, renderComponent } from './masks';
import { cropCoordinate, sourceCoordinate } from './geometry';
import { component, DEFAULT_LOCAL, DEFAULT_SETTINGS, type MaskLayer } from './settings';

const layer = (components: MaskLayer['components'], extra: Partial<MaskLayer> = {}): MaskLayer =>
  ({ id: 'm', name: 'Mask', enabled: true, invert: false, amount: 100, components, adjustments: DEFAULT_LOCAL, ...extra });
const at = (grid: { width: number; data: Float32Array }, x: number, y: number) => grid.data[y * grid.width + x];

describe('mask composition', () => {
  it('sizes grids to the photo aspect, capped at 2048', () => {
    expect(gridSize(8192, 5464)).toEqual({ width: 2048, height: 1366 });
    expect(gridSize(800, 600)).toEqual({ width: 800, height: 600 });
  });
  it('linear gradients run from full at start to none at end', () => {
    const grid = renderComponent(component('linear', { start: [0.5, 0], end: [0.5, 1] }), 10, 100, new Map());
    expect(grid[5 * 10 + 5]).toBeCloseTo(1, 1);
    expect(grid[95 * 10 + 5]).toBeCloseTo(0, 1);
    expect(grid[50 * 10 + 5]).toBeGreaterThan(0.3);
    expect(grid[50 * 10 + 5]).toBeLessThan(0.7);
  });
  it('radial masks feather and can apply outside', () => {
    const inside = renderComponent(component('radial', { center: [0.5, 0.5], radius_x: 0.25, radius_y: 0.25, feather: 20 }), 100, 100, new Map());
    expect(inside[50 * 100 + 50]).toBe(1);
    expect(inside[50 * 100 + 98]).toBe(0);
    const outside = renderComponent(component('radial', { center: [0.5, 0.5], radius_x: 0.25, radius_y: 0.25, inside: false }), 100, 100, new Map());
    expect(outside[50 * 100 + 50]).toBe(0);
    expect(outside[2 * 100 + 2]).toBe(1);
  });
  it('brush strokes paint, build up with flow, and erase', () => {
    const data = new Float32Array(100 * 100);
    const stroke = { points: [[0.2, 0.5], [0.8, 0.5]] as [number, number][], size: 0.05, feather: 0, flow: 50, erase: false };
    paintStroke(data, 100, 100, stroke);
    expect(data[50 * 100 + 50]).toBeCloseTo(0.5, 5);
    expect(data[10 * 100 + 50]).toBe(0);
    paintStroke(data, 100, 100, stroke);
    expect(data[50 * 100 + 50]).toBeCloseTo(0.75, 5); // second pass builds up
    paintStroke(data, 100, 100, { ...stroke, flow: 100, erase: true });
    expect(data[50 * 100 + 50]).toBe(0);
  });
  it('combines add, subtract, intersect, invert, and amount', () => {
    const left = component('linear', { start: [0, 0.5], end: [0.01, 0.5] }); // ~0 everywhere past x=1%
    const box = component('bitmap', { asset: 'a'.repeat(24) });
    const bitmap = { width: 2, height: 1, data: new Uint8Array([255, 0]) }; // left half on
    const bitmaps = new Map([['a'.repeat(24), bitmap]]);
    const radial = component('radial', { center: [0.75, 0.5], radius_x: 0.2, radius_y: 0.2, feather: 0 });
    const union = composeLayer(layer([box, radial]), 100, 50, bitmaps);
    expect(at(union, 10, 25)).toBeCloseTo(1, 2);
    expect(at(union, 75, 25)).toBe(1);
    const cut = composeLayer(layer([box, { ...radial, center: [0.25, 0.5], mode: 'subtract' }]), 100, 50, bitmaps);
    expect(at(cut, 25, 25)).toBe(0);
    expect(at(cut, 5, 5)).toBeCloseTo(1, 2);
    const both = composeLayer(layer([box, { ...radial, center: [0.4, 0.5], mode: 'intersect' }]), 100, 50, bitmaps);
    expect(at(both, 40, 25)).toBeGreaterThan(0.5);
    expect(at(both, 60, 25)).toBe(0);
    const inverted = composeLayer(layer([box], { invert: true, amount: 50 }), 100, 50, bitmaps);
    expect(at(inverted, 90, 25)).toBeCloseTo(0.5, 2);
    expect(at(inverted, 5, 25)).toBeCloseTo(0, 2);
    expect(composeLayer(layer([left]), 100, 50, bitmaps).data[25 * 100 + 50]).toBe(0);
  });
});

describe('crop ⇄ source mapping', () => {
  it('round-trips through crop, straighten, rotation and flip', () => {
    for (const rotation of [0, 90, 180, 270] as const) for (const flip_horizontal of [false, true]) {
      const settings = { ...DEFAULT_SETTINGS, crop: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.9, angle: 7.5, rotation, flip_horizontal } };
      for (const o of [{ x: 0.3, y: 0.6 }, { x: 0, y: 1 }, { x: 0.9, y: 0.1 }]) {
        const s = sourceCoordinate(settings, o, 6000, 4000);
        const back = cropCoordinate(settings, s, 6000, 4000);
        expect(back.x).toBeCloseTo(o.x, 9); expect(back.y).toBeCloseTo(o.y, 9);
      }
    }
  });
});

describe('geometry with transform and lens', () => {
  it('round-trips through perspective, rotate, aspect, scale, offset and distortion', () => {
    const transform = { vertical: 40, horizontal: -25, rotate: 3.5, aspect: 20, scale: 110, offset_x: 10, offset_y: -15 };
    for (const distortion of [0, 35, -50]) for (const rotation of [0, 90] as const) {
      const settings = { ...DEFAULT_SETTINGS, transform, lens: { ...DEFAULT_SETTINGS.lens, distortion },
        crop: { left: 0.1, top: 0.15, right: 0.85, bottom: 0.9, angle: -4, rotation, flip_horizontal: rotation === 90 } };
      for (const o of [{ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.8 }, { x: 0.9, y: 0.05 }]) {
        const s = sourceCoordinate(settings, o, 6000, 4000);
        const back = cropCoordinate(settings, s, 6000, 4000);
        expect(back.x).toBeCloseTo(o.x, 6); expect(back.y).toBeCloseTo(o.y, 6);
      }
    }
  });
  it('is the identity at default settings', () => {
    expect(sourceCoordinate(DEFAULT_SETTINGS, { x: 0.3, y: 0.7 }, 6000, 4000)).toEqual({ u: 0.3, v: 0.7 });
  });
});
