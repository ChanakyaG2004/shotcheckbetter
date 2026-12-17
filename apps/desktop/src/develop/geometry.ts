import { orientedSize, type EditSettings, type LensSettings, type TransformSettings } from './settings';

// Geometry shared with the shader (keep in sync with sourceCoord() in shaders.ts):
// output (crop space) → crop → straighten → transform (perspective, rotate, aspect, scale,
// offset) → flip / quarter turns → lens distortion → source texture coordinate.

/** Shader parameters for the transform: [kv, kh, rotate (rad), aspect] and [scale, offset x, offset y]. */
export function transformParams(t: TransformSettings): { a: [number, number, number, number]; b: [number, number, number]; active: boolean } {
  const a: [number, number, number, number] = [-t.vertical / 100 * 0.9, -t.horizontal / 100 * 0.9, t.rotate * Math.PI / 180, t.aspect / 100];
  const b: [number, number, number] = [t.scale / 100, t.offset_x / 100, t.offset_y / 100];
  const active = a.some(v => v !== 0) || b[0] !== 1 || b[1] !== 0 || b[2] !== 0;
  return { a, b, active };
}
/** Radial distortion coefficient (corners at r = 1). Positive samples farther out: corrects barrel. */
export const lensK = (lens: LensSettings) => lens.distortion / 100 * 0.25;

type Vec = [number, number];

/** Output-oriented position (0..1) → position before the transform. Null where it folds over. */
function transformInverse(t: TransformSettings, p: Vec, frame: { width: number; height: number }): Vec | null {
  const { a, b, active } = transformParams(t);
  if (!active) return p;
  const L = Math.max(frame.width, frame.height);
  let x = (p[0] - 0.5) * frame.width / L, y = (p[1] - 0.5) * frame.height / L;
  x -= b[1] * 0.25; y -= b[2] * 0.25;
  x /= b[0]; y /= b[0];
  const c = Math.cos(a[2]), s = Math.sin(a[2]);
  [x, y] = [c * x + s * y, -s * x + c * y];
  y *= Math.exp(-0.4 * a[3]);
  const w = 1 + a[0] * y + a[1] * x;
  if (w < 0.05) return null;
  x /= w; y /= w;
  return [x * L / frame.width + 0.5, y * L / frame.height + 0.5];
}

/** Inverse of transformInverse: position before the transform → output-oriented position. */
function transformForward(t: TransformSettings, p: Vec, frame: { width: number; height: number }): Vec {
  const { a, b, active } = transformParams(t);
  if (!active) return p;
  const L = Math.max(frame.width, frame.height);
  let x = (p[0] - 0.5) * frame.width / L, y = (p[1] - 0.5) * frame.height / L;
  const w = 1 / (1 - a[0] * y - a[1] * x);
  x *= w; y *= w;
  y /= Math.exp(-0.4 * a[3]);
  const c = Math.cos(a[2]), s = Math.sin(a[2]);
  [x, y] = [c * x - s * y, s * x + c * y];
  x *= b[0]; y *= b[0];
  x += b[1] * 0.25; y += b[2] * 0.25;
  return [x * L / frame.width + 0.5, y * L / frame.height + 0.5];
}

/** Corrected source position → where to sample the (distorted) source. */
export function lensDistort(lens: LensSettings, uv: Vec, width: number, height: number): Vec {
  const k = lensK(lens);
  if (!k) return uv;
  const radius = Math.hypot(width, height) / 2;
  const dx = (uv[0] - 0.5) * width / radius, dy = (uv[1] - 0.5) * height / radius;
  const f = 1 + k * (dx * dx + dy * dy);
  return [0.5 + dx * f * radius / width, 0.5 + dy * f * radius / height];
}
function lensUndistort(lens: LensSettings, uv: Vec, width: number, height: number): Vec {
  const k = lensK(lens);
  if (!k) return uv;
  const radius = Math.hypot(width, height) / 2;
  const sx = (uv[0] - 0.5) * width / radius, sy = (uv[1] - 0.5) * height / radius;
  const rs = Math.hypot(sx, sy);
  if (rs === 0) return uv;
  let r = rs; // solve r (1 + k r²) = rs
  for (let i = 0; i < 8; i++) r -= (r * (1 + k * r * r) - rs) / (1 + 3 * k * r * r);
  const f = r / rs;
  return [0.5 + sx * f * radius / width, 0.5 + sy * f * radius / height];
}

/** Mirrors sourceCoord() in the shader: crop-space position (0..1) → source texture position (0..1). */
export function sourceCoordinate(settings: EditSettings, o: { x: number; y: number }, width: number, height: number, ignoreCrop = false): { u: number; v: number } {
  const crop = ignoreCrop ? { ...settings.crop, left: 0, top: 0, right: 1, bottom: 1 } : settings.crop;
  const frame = orientedSize(crop, width, height);
  const qx = (crop.left + o.x * (crop.right - crop.left)) * frame.width, qy = (crop.top + o.y * (crop.bottom - crop.top)) * frame.height;
  const dx = qx - frame.width / 2, dy = qy - frame.height / 2;
  const angle = crop.angle * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  const straightened: Vec = [(frame.width / 2 + c * dx + s * dy) / frame.width, (frame.height / 2 - s * dx + c * dy) / frame.height];
  let [px, py] = (settings.transform ? transformInverse(settings.transform, straightened, frame) : straightened) ?? [-1, -1];
  if (crop.flip_horizontal) px = 1 - px;
  let uv: Vec = [px, py];
  if (crop.rotation === 90) uv = [py, 1 - px];
  else if (crop.rotation === 180) uv = [1 - px, 1 - py];
  else if (crop.rotation === 270) uv = [1 - py, px];
  const [u, v] = settings.lens ? lensDistort(settings.lens, uv, width, height) : uv;
  return { u, v };
}

/** Inverse of sourceCoordinate: source texture position (0..1) → crop-space position (0..1). */
export function cropCoordinate(settings: EditSettings, s: { u: number; v: number }, width: number, height: number, ignoreCrop = false): { x: number; y: number } {
  const crop = ignoreCrop ? { ...settings.crop, left: 0, top: 0, right: 1, bottom: 1 } : settings.crop;
  const frame = orientedSize(crop, width, height);
  const [u, v] = settings.lens ? lensUndistort(settings.lens, [s.u, s.v], width, height) : [s.u, s.v];
  let px: number, py: number;
  if (crop.rotation === 90) { px = 1 - v; py = u; }
  else if (crop.rotation === 180) { px = 1 - u; py = 1 - v; }
  else if (crop.rotation === 270) { px = v; py = 1 - u; }
  else { px = u; py = v; }
  if (crop.flip_horizontal) px = 1 - px;
  [px, py] = settings.transform ? transformForward(settings.transform, [px, py], frame) : [px, py];
  const ex = px * frame.width - frame.width / 2, ey = py * frame.height - frame.height / 2;
  const angle = crop.angle * Math.PI / 180, c = Math.cos(angle), si = Math.sin(angle);
  const qx = frame.width / 2 + c * ex - si * ey, qy = frame.height / 2 + si * ex + c * ey;
  return { x: (qx / frame.width - crop.left) / (crop.right - crop.left), y: (qy / frame.height - crop.top) / (crop.bottom - crop.top) };
}
