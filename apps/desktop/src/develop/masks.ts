import type { BrushStroke, MaskComponent, MaskLayer } from './settings';

/** A grayscale mask grid (0..1) in source space, at most 2048 px on the long edge. */
export interface MaskGrid { width: number; height: number; data: Float32Array }
export interface Bitmap { width: number; height: number; data: Uint8Array }

const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };

export function gridSize(sourceWidth: number, sourceHeight: number, maxEdge = 2048): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  return { width: Math.max(1, Math.round(sourceWidth * scale)), height: Math.max(1, Math.round(sourceHeight * scale)) };
}

/** Soft round stamps along the stroke; flow builds up like paint (screen blend). */
export function paintStroke(target: Float32Array, width: number, height: number, stroke: BrushStroke): void {
  const longEdge = Math.max(width, height);
  const radius = Math.max(0.5, stroke.size * longEdge);
  const hard = radius * (1 - stroke.feather / 100);
  const flow = stroke.flow / 100;
  const spacing = Math.max(0.5, radius * 0.25);
  // Work only inside the stroke's bounding box: cost follows the painted area, not the grid.
  const points = stroke.points.map(([u, v]) => [u * width, v * height] as const);
  const bx0 = Math.max(0, Math.floor(Math.min(...points.map(p => p[0])) - radius)), bx1 = Math.min(width - 1, Math.ceil(Math.max(...points.map(p => p[0])) + radius));
  const by0 = Math.max(0, Math.floor(Math.min(...points.map(p => p[1])) - radius)), by1 = Math.min(height - 1, Math.ceil(Math.max(...points.map(p => p[1])) + radius));
  if (bx1 < bx0 || by1 < by0) return;
  const bw = bx1 - bx0 + 1;
  const touched = new Float32Array(bw * (by1 - by0 + 1)); // stamp coverage of this stroke (max, not cumulative)
  const stamp = (cx: number, cy: number) => {
    const x0 = Math.max(bx0, Math.floor(cx - radius)), x1 = Math.min(bx1, Math.ceil(cx + radius));
    const y0 = Math.max(by0, Math.floor(cy - radius)), y1 = Math.min(by1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > radius) continue;
      const value = d <= hard ? 1 : 1 - smooth((d - hard) / Math.max(1e-6, radius - hard));
      const i = (y - by0) * bw + (x - bx0);
      if (value > touched[i]) touched[i] = value;
    }
  };
  stamp(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / spacing));
    for (let s = 1; s <= steps; s++) stamp(ax + (bx - ax) * s / steps, ay + (by - ay) * s / steps);
  }
  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
    const t = touched[(y - by0) * bw + (x - bx0)];
    if (!t) continue;
    const amount = t * flow, i = y * width + x;
    target[i] = stroke.erase ? target[i] * (1 - amount) : 1 - (1 - target[i]) * (1 - amount);
  }
}

function sampleBitmap(bitmap: Bitmap, u: number, v: number): number {
  const x = Math.min(bitmap.width - 1, Math.max(0, u * bitmap.width - 0.5)), y = Math.min(bitmap.height - 1, Math.max(0, v * bitmap.height - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(bitmap.width - 1, x0 + 1), y1 = Math.min(bitmap.height - 1, y0 + 1);
  const fx = x - x0, fy = y - y0, d = bitmap.data, w = bitmap.width;
  const top = d[y0 * w + x0] * (1 - fx) + d[y0 * w + x1] * fx, bottom = d[y1 * w + x0] * (1 - fx) + d[y1 * w + x1] * fx;
  return (top * (1 - fy) + bottom * fy) / 255;
}

/** One component's coverage over the grid. */
export function renderComponent(c: MaskComponent, width: number, height: number, bitmaps: Map<string, Bitmap>): Float32Array {
  const out = new Float32Array(width * height);
  const longEdge = Math.max(width, height);
  if (c.kind === 'brush') {
    for (const stroke of c.strokes) paintStroke(out, width, height, stroke);
  } else if (c.kind === 'linear' && c.start && c.end) {
    const sx = c.start[0] * width, sy = c.start[1] * height, dx = c.end[0] * width - sx, dy = c.end[1] * height - sy;
    const length2 = Math.max(1e-6, dx * dx + dy * dy);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const t = ((x + 0.5 - sx) * dx + (y + 0.5 - sy) * dy) / length2;
      out[y * width + x] = 1 - smooth(t);
    }
  } else if (c.kind === 'radial' && c.center) {
    const cx = c.center[0] * width, cy = c.center[1] * height, rx = c.radius_x * longEdge, ry = c.radius_y * longEdge;
    const angle = c.angle * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const inner = 1 - c.feather / 100;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const px = x + 0.5 - cx, py = y + 0.5 - cy;
      const ex = (px * cos + py * sin) / rx, ey = (-px * sin + py * cos) / ry;
      const d = Math.hypot(ex, ey);
      const value = d <= inner ? 1 : 1 - smooth((d - inner) / Math.max(1e-6, 1 - inner));
      out[y * width + x] = c.inside ? value : 1 - value;
    }
  } else if (c.kind === 'bitmap' && c.asset) {
    const bitmap = bitmaps.get(c.asset);
    if (bitmap) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + x] = sampleBitmap(bitmap, (x + 0.5) / width, (y + 0.5) / height);
  }
  return out;
}

/** Combine a layer's components (add = union, subtract, intersect), then invert and amount. */
export function composeLayer(layer: MaskLayer, width: number, height: number, bitmaps: Map<string, Bitmap>): MaskGrid {
  const data = new Float32Array(width * height);
  layer.components.forEach((c, index) => {
    const coverage = renderComponent(c, width, height, bitmaps);
    for (let i = 0; i < data.length; i++) {
      if (c.mode === 'add') data[i] = Math.max(data[i], coverage[i]);
      else if (c.mode === 'subtract') data[i] *= 1 - coverage[i];
      else data[i] = index === 0 ? coverage[i] : data[i] * coverage[i];
    }
  });
  const amount = layer.amount / 100;
  for (let i = 0; i < data.length; i++) data[i] = (layer.invert ? 1 - data[i] : data[i]) * amount;
  return { width, height, data };
}

export function bitmapAssets(layers: MaskLayer[]): string[] {
  return [...new Set(layers.flatMap(l => l.components.filter(c => c.kind === 'bitmap' && c.asset).map(c => c.asset!)))];
}
