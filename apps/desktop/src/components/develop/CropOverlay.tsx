import { useRef } from 'react';
import type { CropSettings } from '../../develop/settings';

type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN = 0.05;

interface Props { crop: CropSettings; onChange: (crop: CropSettings) => void; onCommit: (crop: CropSettings) => void }

/** Drag edges, corners, or the whole rectangle. Coordinates are 0..1 of the straightened frame. */
export function CropOverlay({ crop, onChange, onCommit }: Props) {
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; x: number; y: number; start: CropSettings } | null>(null);
  const latest = useRef(crop);
  latest.current = crop;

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
    onChange({ ...state.start, left, top, right, bottom });
  }
  function start(handle: Handle, event: React.PointerEvent) {
    event.stopPropagation();
    (event.target as Element).setPointerCapture(event.pointerId);
    drag.current = { handle, x: event.clientX, y: event.clientY, start: latest.current };
  }
  function end() { if (drag.current) { drag.current = null; onCommit(latest.current); } }

  const style = { left: `${crop.left * 100}%`, top: `${crop.top * 100}%`, width: `${(crop.right - crop.left) * 100}%`, height: `${(crop.bottom - crop.top) * 100}%` };
  return <div ref={area} className="crop-overlay" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
    <div className="crop-rect" style={style} onPointerDown={e => start('move', e)} aria-label="Crop area" role="group">
      <i className="third v1" /><i className="third v2" /><i className="third h1" /><i className="third h2" />
      {HANDLES.map(handle => <span key={handle} className={`crop-handle ${handle}`} onPointerDown={e => start(handle, e)} aria-hidden="true" />)}
    </div>
  </div>;
}
