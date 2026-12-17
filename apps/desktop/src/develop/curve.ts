import type { CurvePoint, ToneCurve } from './settings';

export const LUT_SIZE = 1024;

/** Monotone cubic (Fritsch–Carlson) interpolation: smooth, passes through every point, no overshoot. */
export function monotoneSpline(points: CurvePoint[]): (x: number) => number {
  const n = points.length;
  if (n === 2 && points[0].x === 0 && points[0].y === 0 && points[1].x === 1 && points[1].y === 1) return x => x;
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const delta = xs.slice(0, -1).map((x, i) => (ys[i + 1] - ys[i]) / (xs[i + 1] - x));
  const tangents = xs.map((_, i) => i === 0 ? delta[0] : i === n - 1 ? delta[n - 2] : (delta[i - 1] * delta[i] <= 0 ? 0 : (delta[i - 1] + delta[i]) / 2));
  for (let i = 0; i < n - 1; i++) {
    if (delta[i] === 0) { tangents[i] = tangents[i + 1] = 0; continue; }
    const a = tangents[i] / delta[i], b = tangents[i + 1] / delta[i], h = Math.hypot(a, b);
    if (h > 3) { tangents[i] = (3 / h) * a * delta[i]; tangents[i + 1] = (3 / h) * b * delta[i]; }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * tangents[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * tangents[i + 1];
  };
}

/** Parametric region curve: four smooth bumps (shadows, darks, lights, highlights), endpoints fixed. */
export function parametric(curve: ToneCurve): (x: number) => number {
  const { shadows, darks, lights, highlights, split_shadows: s1, split_midtones: s2, split_highlights: s3 } = curve;
  if (!shadows && !darks && !lights && !highlights) return x => x;
  const regions: [number, number, number][] = [[shadows, 0, s1], [darks, s1, s2], [lights, s2, s3], [highlights, s3, 1]];
  return x => {
    let y = x;
    for (const [amount, lo, hi] of regions) {
      if (!amount) continue;
      const centre = (lo + hi) / 2, width = (hi - lo) * 0.9 + 0.12;
      const d = (x - centre) / width;
      const bump = Math.abs(d) >= 1 ? 0 : Math.cos(d * Math.PI / 2) ** 2;
      y += (amount / 100) * 0.22 * bump * Math.min(1, x * 12, (1 - x) * 12);
    }
    return y;
  };
}

const isIdentity = (points: CurvePoint[]) => points.length === 2 && points[0].x === 0 && points[0].y === 0 && points[1].x === 1 && points[1].y === 1;
export function curveIsIdentity(curve: ToneCurve): boolean {
  return !curve.shadows && !curve.darks && !curve.lights && !curve.highlights
    && isIdentity(curve.rgb) && isIdentity(curve.red) && isIdentity(curve.green) && isIdentity(curve.blue);
}

/** RGBA LUT: R, G, B channel curves and A = composite (parametric, then RGB point curve). Monotone, 0..1. */
export function buildCurveLut(curve: ToneCurve): Float32Array {
  const lut = new Float32Array(LUT_SIZE * 4);
  const param = parametric(curve), master = monotoneSpline(curve.rgb);
  const channels = [monotoneSpline(curve.red), monotoneSpline(curve.green), monotoneSpline(curve.blue)];
  const running = [0, 0, 0, 0];
  for (let i = 0; i < LUT_SIZE; i++) {
    const x = i / (LUT_SIZE - 1);
    const values = [...channels.map(f => f(x)), master(param(x))];
    for (let c = 0; c < 4; c++) {
      running[c] = Math.max(i === 0 ? 0 : running[c], Math.min(1, Math.max(0, values[c])));
      lut[i * 4 + c] = running[c];
    }
  }
  return lut;
}
