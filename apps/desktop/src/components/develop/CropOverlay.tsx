import { useRef } from 'react';
import { constrainCrop, type CropSettings } from '../../develop/settings';

type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN = 0.03;

interface Props {
  crop: CropSettings;
  aspect: number | null;                       // width / height in pixels, or free
  source: { width: number; height: number };   // unrotated photo size
  onChange: (crop: CropSettings) => void;
  onCommit: (crop: CropSettings) => void;
}

/** Fit a crop to an aspect ratio (in pixels) about its centre, inside 0..1. */
export function fitAspect(crop: CropSettings, aspect: number, frame: { width: number; height: number }, anchor?: Handle): CropSettings {
  const ratio = aspect * frame.height / frame.width; // in normalised units
  let { left, top, right, bottom } = crop;
  let w = right - left, h = bottom - top;
  if (anchor === 'n' || anchor === 's') w = h * ratio; else h = w / ratio;
  if (w > 1) { w = 1; h = w / ratio; }
  if (h > 1) { h = 1; w = h * ratio; }
  const cx = anchor?.includes('w') ? right - w / 2 : anchor?.includes('e') ? left + w / 2 : (left + right) / 2;
  const cy = anchor?.includes('n') ? bottom - h / 2 : anchor?.includes('s') ? top + h / 2 : (top + bottom) / 2;
  left = Math.min(Math.max(0, cx - w / 2), 1 - w); top = Math.min(Math.max(0, cy - h / 2), 1 - h);
  return { ...crop, left, top, right: left + w, bottom: top + h };
}

export function CropOverlay({ crop, aspect, source, onChange, onCommit }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; x: number; y: number; start: CropSettings } | null>(null);
  const latest = useRef(crop);
  latest.current = crop;
  const frame = crop.rotation === 90 || crop.rotation === 270 ? { width: source.height, height: source.width } : source;

  function move(event: React.PointerEvent) {
    const state = drag.current, rect = area.current?.getBoundingClientRect();
    if (!state || !rect) return;
    const dx = (event.clientX - state.x) / rect.width, dy = (event.clientY - state.y) / rect.height;
    let { left, top, right, bottom } = state.start;
    if (state.handle === 'move') {
      const w = right - left, h = bottom - top;
      left = Math.min(Math.max(0, left + dx), 1 - w); top = Math.min(Math.max(0, top + dy), 1 - h);
      right = left + w; bottom = top + h;
    } else {
      if (state.handle.includes('w')) left = Math.min(Math.max(0, left + dx), right - MIN);
      if (state.handle.includes('e')) right = Math.max(Math.min(1, right + dx), left + MIN);
      if (state.handle.includes('n')) top = Math.min(Math.max(0, top + dy), bottom - MIN);
      if (state.handle.includes('s')) bottom = Math.max(Math.min(1, bottom + dy), top + MIN);
    }
    let next: CropSettings = { ...state.start, left, top, right, bottom };
    if (aspect && state.handle !== 'move') next = fitAspect(next, aspect, frame, state.handle);
    next = constrainCrop(next, source.width, source.height);
    onChange(next);
  }
  function start(handle: Handle, event: React.PointerEvent) {
    event.stopPropagation();
    (event.target as Element).setPointerCapture(event.pointerId);
    drag.current = { handle, x: event.clientX, y: event.clientY, start: latest.current };
  }
  function end() { if (drag.current) { drag.current = null; onCommit(latest.current); } }

  const style = { left: `${crop.left * 100}%`, top: `${crop.top * 100}%`, width: `${(crop.right - crop.left) * 100}%`, height: `${(crop.bottom - crop.top) * 100}%` };
  const pixels = `${Math.round((crop.right - crop.left) * frame.width)} × ${Math.round((crop.bottom - crop.top) * frame.height)}`;
  return <div ref={area} className="crop-overlay" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
    <div className="crop-rect" style={style} onPointerDown={e => start('move', e)} aria-label={`Crop area ${pixels} pixels`} role="group">
      <i className="third v1" /><i className="third v2" /><i className="third h1" /><i className="third h2" />
      {HANDLES.map(handle => <span key={handle} className={`crop-handle ${handle}`} onPointerDown={e => start(handle, e)} aria-hidden="true" />)}
      <span className="crop-size">{pixels}</span>
    </div>
  </div>;
}
