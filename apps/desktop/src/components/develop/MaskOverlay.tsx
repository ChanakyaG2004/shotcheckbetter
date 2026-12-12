import { useRef, useState, type ReactElement } from 'react';
import { cropCoordinate, sourceCoordinate } from '../../develop/geometry';
import { addComponent, addLayer, appendPoint, geometric, updateComponent, type ComponentMode, type MaskTool } from '../../develop/maskEdit';
import type { BrushStroke, EditSettings, MaskComponent } from '../../develop/settings';
import type { CanvasView } from './DevelopCanvas';

export interface BrushOptions { size: number; feather: number; flow: number; erase: boolean }
export interface Creation { tool: MaskTool; mode: 'new' | ComponentMode }
export type ObjectPrompt = { points: { u: number; v: number; include: boolean }[] } | { box: [number, number, number, number] };

interface Props {
  view: CanvasView;
  fullSize: { width: number; height: number };
  settings: EditSettings;                       // what is drawn (the draft)
  latest: () => EditSettings;                   // the newest draft, for building changes
  layerId: string | null;
  componentIndex: number | null;
  creation: Creation | null;
  brush: BrushOptions;
  onLive: (next: EditSettings) => void;         // preview only
  onCommit: (label: string) => void;            // record the current draft in history
  onPlaced: (layerId: string, componentIndex: number) => void;
  onObject: (prompt: ObjectPrompt) => void;
  onInteracting: (active: boolean) => void;
  onBrushSize: (size: number) => void;
}

type Drag =
  | { kind: 'brush'; layerId: string; index: number; points: [number, number][]; erase: boolean }
  | { kind: 'linear-create' | 'radial-create'; layerId: string; index: number; from: Pt }
  | { kind: 'handle'; handle: Handle; layerId: string; index: number; from: Pt; start: MaskComponent }
  | { kind: 'object'; from: { x: number; y: number }; to: { x: number; y: number } };
type Handle = 'start' | 'end' | 'mid' | 'center' | 'rx' | 'ry' | 'rotate';
interface Pt { u: number; v: number }

const ELLIPSE_STEPS = 72;

export function MaskOverlay(props: Props) {
  const { view, fullSize, settings, latest, layerId, componentIndex, creation, brush, onLive, onCommit, onPlaced, onObject, onInteracting, onBrushSize } = props;
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const W = fullSize.width, H = fullSize.height, L = Math.max(W, H);
  const [t0, t1, t2, t3] = view.tile;

  // screen (css px in the frame) ⇄ crop space ⇄ source space
  const local = (event: React.PointerEvent | React.WheelEvent) => {
    const rect = area.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const toSource = (p: { x: number; y: number }): Pt =>
    sourceCoordinate(settings, { x: t0 + p.x / view.display.width * (t2 - t0), y: t1 + p.y / view.display.height * (t3 - t1) }, W, H);
  const toScreen = (u: number, v: number) => {
    const o = cropCoordinate(settings, { u, v }, W, H);
    return { x: (o.x - t0) / (t2 - t0) * view.display.width, y: (o.y - t1) / (t3 - t1) * view.display.height };
  };
  const brushRadius = brush.size * L * view.scale; // css px

  const layer = settings.masks.find(l => l.id === layerId) ?? null;
  const selected = layer && componentIndex !== null ? layer.components[componentIndex] ?? null : null;

  function stroke(points: [number, number][], erase: boolean): BrushStroke {
    return { points, size: brush.size, feather: brush.feather, flow: brush.flow, erase };
  }

  /** Put a new component in place: a new layer, or added to the selected one. Returns where it went. */
  function place(c: MaskComponent, name: string): { layerId: string; index: number } | null {
    const current = latest();
    if (!creation || creation.mode === 'new' || !layerId || !current.masks.some(l => l.id === layerId)) {
      const { settings: next, id } = addLayer(current, { ...c, mode: 'add' }, name);
      if (!id) return null;
      onLive(next);
      return { layerId: id, index: 0 };
    }
    const next = addComponent(current, layerId, { ...c, mode: creation.mode });
    const index = next.masks.find(l => l.id === layerId)!.components.length - 1;
    onLive(next);
    return { layerId, index };
  }

  function pointerDown(event: React.PointerEvent) {
    if (event.button !== 0) return;
    const at = local(event), s = toSource(at);
    const tool = creation?.tool;
    if (!tool) return;
    event.stopPropagation();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    const point: [number, number] = [s.u, s.v];
    if (tool === 'object') {
      drag.current = { kind: 'object', from: at, to: at };
      setBox({ x0: at.x, y0: at.y, x1: at.x, y1: at.y });
      return;
    }
    onInteracting(true);
    if (tool === 'brush') {
      const erase = brush.erase || event.altKey;
      // Keep painting into the selected brush component; otherwise start a new one.
      const wanted = creation.mode === 'new' ? 'add' : creation.mode;
      const continuing = selected?.kind === 'brush' && layerId && componentIndex !== null && (selected.mode === wanted || erase);
      if (continuing) {
        onLive(updateComponent(latest(), layerId!, componentIndex!, c => ({ ...c, strokes: [...c.strokes, stroke([point], erase)] })));
        drag.current = { kind: 'brush', layerId: layerId!, index: componentIndex!, points: [point], erase };
      } else {
        if (erase) { onInteracting(false); return; } // nothing to erase from
        const placed = place({ ...geometric('brush', 'add'), strokes: [stroke([point], false)] }, 'Brush');
        if (!placed) { onInteracting(false); return; }
        drag.current = { kind: 'brush', ...placed, points: [point], erase: false };
      }
      return;
    }
    const c = tool === 'linear'
      ? { ...geometric('linear', 'add'), start: point, end: point }
      : { ...geometric('radial', 'add'), center: point, radius_x: 0.001, radius_y: 0.001 };
    const placed = place(c, tool === 'linear' ? 'Linear gradient' : 'Radial gradient');
    if (!placed) { onInteracting(false); return; }
    drag.current = { kind: tool === 'linear' ? 'linear-create' : 'radial-create', ...placed, from: s };
  }

  function handleDown(handle: Handle, event: React.PointerEvent) {
    if (!selected || !layerId || componentIndex === null) return;
    event.stopPropagation();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    onInteracting(true);
    drag.current = { kind: 'handle', handle, layerId, index: componentIndex, from: toSource(local(event)), start: selected };
  }

  function pointerMove(event: React.PointerEvent) {
    const at = local(event);
    setPointer(at);
    const state = drag.current;
    if (!state) return;
    const s = toSource(at);
    const px = (p: Pt | [number, number]) => Array.isArray(p) ? { x: p[0] * W, y: p[1] * H } : { x: p.u * W, y: p.v * H };
    if (state.kind === 'object') {
      state.to = at;
      setBox({ x0: state.from.x, y0: state.from.y, x1: at.x, y1: at.y });
    } else if (state.kind === 'brush') {
      const next = appendPoint(state.points, [s.u, s.v], brush.size * 0.15);
      if (next === state.points) return;
      state.points = next;
      onLive(updateComponent(latest(), state.layerId, state.index, c => {
        const strokes = c.strokes.slice();
        strokes[strokes.length - 1] = { ...strokes[strokes.length - 1], points: next };
        return { ...c, strokes };
      }));
    } else if (state.kind === 'linear-create') {
      onLive(updateComponent(latest(), state.layerId, state.index, c => ({ ...c, end: [s.u, s.v] })));
    } else if (state.kind === 'radial-create') {
      const a = px(state.from), b = px(s);
      const r = Math.max(0.005, Math.hypot(b.x - a.x, b.y - a.y) / L);
      onLive(updateComponent(latest(), state.layerId, state.index, c => ({ ...c, radius_x: r, radius_y: r })));
    } else if (state.kind === 'handle') {
      const c0 = state.start, du = s.u - state.from.u, dv = s.v - state.from.v;
      let next: MaskComponent = c0;
      if (state.handle === 'start') next = { ...c0, start: [s.u, s.v] };
      else if (state.handle === 'end') next = { ...c0, end: [s.u, s.v] };
      else if (state.handle === 'mid') next = { ...c0, start: [c0.start![0] + du, c0.start![1] + dv], end: [c0.end![0] + du, c0.end![1] + dv] };
      else if (state.handle === 'center') next = { ...c0, center: [c0.center![0] + du, c0.center![1] + dv] };
      else {
        const centre = px(c0.center!), p = px(s);
        const dx = p.x - centre.x, dy = p.y - centre.y;
        const angle = c0.angle * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
        if (state.handle === 'rx') next = { ...c0, radius_x: clampRadius(Math.abs(dx * cos + dy * sin) / L) };
        else if (state.handle === 'ry') next = { ...c0, radius_y: clampRadius(Math.abs(-dx * sin + dy * cos) / L) };
        else next = { ...c0, angle: Math.round(Math.atan2(dx, -dy) * 180 / Math.PI * 10) / 10 };
      }
      onLive(updateComponent(latest(), state.layerId, state.index, () => next));
    }
  }

  function pointerUp() {
    const state = drag.current;
    drag.current = null;
    if (!state) return;
    if (state.kind === 'object') {
      setBox(null);
      const moved = Math.hypot(state.to.x - state.from.x, state.to.y - state.from.y) > 6;
      if (!moved) { const s = toSource(state.from); onObject({ points: [{ u: clamp01(s.u), v: clamp01(s.v), include: true }] }); return; }
      // The screen box may be rotated relative to the photo: select the source-space bounds of its corners.
      const corners = [[state.from.x, state.from.y], [state.to.x, state.from.y], [state.from.x, state.to.y], [state.to.x, state.to.y]].map(([x, y]) => toSource({ x, y }));
      const us = corners.map(c => clamp01(c.u)), vs = corners.map(c => clamp01(c.v));
      onObject({ box: [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)] });
      return;
    }
    onInteracting(false);
    if (state.kind === 'brush') { onPlaced(state.layerId, state.index); onCommit(state.erase ? 'Brush (erase)' : 'Brush stroke'); }
    else if (state.kind === 'linear-create' || state.kind === 'radial-create') {
      // A click without dragging still leaves a usable gradient.
      const current = latest().masks.find(l => l.id === state.layerId)?.components[state.index];
      if (current?.kind === 'linear' && current.start && current.end && Math.hypot(current.end[0] - current.start[0], current.end[1] - current.start[1]) < 0.01)
        onLive(updateComponent(latest(), state.layerId, state.index, c => ({ ...c, end: [c.start![0], Math.min(1.5, c.start![1] + 0.2)] })));
      if (current?.kind === 'radial' && current.radius_x < 0.01)
        onLive(updateComponent(latest(), state.layerId, state.index, c => ({ ...c, radius_x: 0.15, radius_y: 0.15 })));
      onPlaced(state.layerId, state.index);
      onCommit(state.kind === 'linear-create' ? 'Linear gradient' : 'Radial gradient');
    } else onCommit(selected?.kind === 'linear' ? 'Move linear gradient' : 'Adjust radial gradient');
  }

  function wheel(event: React.WheelEvent) {
    // [ / ] also work; option-scroll resizes the brush, like most editors.
    if (creation?.tool !== 'brush' || !event.altKey) return;
    event.stopPropagation(); event.preventDefault();
    onBrushSize(Math.min(0.5, Math.max(0.001, brush.size * Math.exp(-event.deltaY * 0.005))));
  }

  // ---- Drawing (screen space) ----
  const shapes: ReactElement[] = [];
  const handles: ReactElement[] = [];
  const dot = (key: Handle, x: number, y: number, title: string) =>
    <circle key={key} className={`mask-handle ${key}`} cx={x} cy={y} r={key === 'center' || key === 'mid' ? 6 : 5} onPointerDown={e => handleDown(key, e)}><title>{title}</title></circle>;
  if (selected?.kind === 'linear' && selected.start && selected.end && !drag.current?.kind.endsWith('create')) {
    const a = { x: selected.start[0] * W, y: selected.start[1] * H }, b = { x: selected.end[0] * W, y: selected.end[1] * H };
    const len = Math.max(1e-6, Math.hypot(b.x - a.x, b.y - a.y)), n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    const across = (p: { x: number; y: number }, key: string, dashed: boolean) => {
      const p0 = toScreen((p.x - n.x * L * 2) / W, (p.y - n.y * L * 2) / H), p1 = toScreen((p.x + n.x * L * 2) / W, (p.y + n.y * L * 2) / H);
      return <line key={key} className={dashed ? 'mask-guide dashed' : 'mask-guide'} x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} />;
    };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    shapes.push(across(a, 'la', false), across(mid, 'lm', true), across(b, 'lb', false));
    const sa = toScreen(selected.start[0], selected.start[1]), sb = toScreen(selected.end[0], selected.end[1]), sm = toScreen(mid.x / W, mid.y / H);
    handles.push(dot('start', sa.x, sa.y, 'Full effect starts here'), dot('end', sb.x, sb.y, 'Effect fades out here'), dot('mid', sm.x, sm.y, 'Move gradient'));
  }
  if (selected?.kind === 'radial' && selected.center) {
    const c = { x: selected.center[0] * W, y: selected.center[1] * H }, rx = selected.radius_x * L, ry = selected.radius_y * L;
    const angle = selected.angle * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const at = (lx: number, ly: number) => toScreen((c.x + lx * cos - ly * sin) / W, (c.y + lx * sin + ly * cos) / H);
    const ring = (scale: number) => Array.from({ length: ELLIPSE_STEPS }, (_, k) => {
      const t = k / ELLIPSE_STEPS * Math.PI * 2, p = at(rx * scale * Math.cos(t), ry * scale * Math.sin(t));
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    }).join(' ');
    shapes.push(<polygon key="outer" className="mask-guide" points={ring(1)} />);
    if (selected.feather > 0) shapes.push(<polygon key="inner" className="mask-guide dashed" points={ring(1 - selected.feather / 100)} />);
    const centre = at(0, 0), ex = at(rx, 0), ey = at(0, ry), rot = at(0, -ry * 1.25);
    shapes.push(<line key="rot" className="mask-guide dashed" x1={centre.x} y1={centre.y} x2={rot.x} y2={rot.y} />);
    handles.push(dot('center', centre.x, centre.y, 'Move'), dot('rx', ex.x, ex.y, 'Width'), dot('ry', ey.x, ey.y, 'Height'), dot('rotate', rot.x, rot.y, 'Rotate'));
  }

  const capturing = Boolean(creation);
  const cursor = creation?.tool === 'brush' ? 'none' : creation ? 'crosshair' : undefined;
  return <div ref={area} className={`mask-overlay${capturing ? ' capturing' : ''}`} style={{ cursor }} data-testid="mask-overlay"
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
    onPointerLeave={() => setPointer(null)} onWheel={wheel}>
    <svg width={view.display.width} height={view.display.height} aria-hidden="true">
      {shapes}
      {handles}
      {box && <rect className="mask-box" x={Math.min(box.x0, box.x1)} y={Math.min(box.y0, box.y1)} width={Math.abs(box.x1 - box.x0)} height={Math.abs(box.y1 - box.y0)} />}
      {creation?.tool === 'brush' && pointer && <g className={`brush-cursor${brush.erase ? ' erase' : ''}`}>
        <circle cx={pointer.x} cy={pointer.y} r={brushRadius} />
        {brush.feather > 0 && brush.feather < 100 && <circle className="inner" cx={pointer.x} cy={pointer.y} r={brushRadius * (1 - brush.feather / 100)} />}
        {brush.erase && <line x1={pointer.x - 4} y1={pointer.y} x2={pointer.x + 4} y2={pointer.y} />}
      </g>}
    </svg>
  </div>;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const clampRadius = (r: number) => Math.min(2, Math.max(0.005, r));
