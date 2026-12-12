import { orientedSize, type EditSettings } from './settings';

/** Mirrors sourceCoord() in the shader: crop-space position (0..1) → source texture position (0..1). */
export function sourceCoordinate(settings: EditSettings, o: { x: number; y: number }, width: number, height: number, ignoreCrop = false): { u: number; v: number } {
  const crop = ignoreCrop ? { ...settings.crop, left: 0, top: 0, right: 1, bottom: 1 } : settings.crop;
  const frame = orientedSize(crop, width, height);
  const qx = (crop.left + o.x * (crop.right - crop.left)) * frame.width, qy = (crop.top + o.y * (crop.bottom - crop.top)) * frame.height;
  const dx = qx - frame.width / 2, dy = qy - frame.height / 2;
  const angle = crop.angle * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  let px = (frame.width / 2 + c * dx + s * dy) / frame.width, py = (frame.height / 2 - s * dx + c * dy) / frame.height;
  if (crop.flip_horizontal) px = 1 - px;
  if (crop.rotation === 90) return { u: py, v: 1 - px };
  if (crop.rotation === 180) return { u: 1 - px, v: 1 - py };
  if (crop.rotation === 270) return { u: 1 - py, v: px };
  return { u: px, v: py };
}
