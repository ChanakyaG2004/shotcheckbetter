import { useRef, useState } from 'react';
import { monotoneSpline, parametric } from '../../develop/curve';
import type { Histogram } from '../../develop/renderer';
import { DEFAULT_TONE_CURVE, type CurvePoint, type ToneCurve } from '../../develop/settings';
import { Slider } from './Slider';

type Mode = 'parametric' | 'rgb' | 'red' | 'green' | 'blue';
const MODES: { mode: Mode; label: string; colour: string }[] = [
  { mode: 'parametric', label: 'Regions', colour: 'var(--text)' },
  { mode: 'rgb', label: 'RGB', colour: 'var(--text)' },
  { mode: 'red', label: 'Red', colour: '#e05252' },
  { mode: 'green', label: 'Green', colour: '#3fae5a' },
  { mode: 'blue', label: 'Blue', colour: '#4f82e0' },
];
const REGIONS = [
  { key: 'highlights', label: 'Highlights' }, { key: 'lights', label: 'Lights' },
  { key: 'darks', label: 'Darks' }, { key: 'shadows', label: 'Shadows' },
] as const;
const SPLITS = [
  { key: 'split_shadows', label: 'Shadow split', min: 0.05, max: 0.45 },
  { key: 'split_midtones', label: 'Midtone split', min: 0.3, max: 0.7 },
  { key: 'split_highlights', label: 'Highlight split', min: 0.55, max: 0.95 },
] as const;

interface Props {
  curve: ToneCurve; histogram: Histogram | null;
  onChange: (curve: ToneCurve) => void; onCommit: (curve: ToneCurve, label: string) => void;
}

export function ToneCurveEditor({ curve, histogram, onChange, onCommit }: Props) {
  const [mode, setMode] = useState<Mode>('parametric');
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ index: number; moved: boolean } | null>(null);
  const latest = useRef(curve);
  latest.current = curve;
  const pointMode = mode !== 'parametric';
  const points: CurvePoint[] = pointMode ? curve[mode] : [];
  const colour = MODES.find(m => m.mode === mode)!.colour;

  const f = pointMode ? monotoneSpline(points) : parametric(curve);
  const path = Array.from({ length: 129 }, (_, i) => { const x = i / 128; return `${i ? 'L' : 'M'}${(x * 100).toFixed(2)} ${(100 - Math.min(1, Math.max(0, f(x))) * 100).toFixed(2)}`; }).join(' ');
  const bins = histogram?.luma;
  const peak = bins ? Math.max(1, ...bins) : 1;
  const histogramPath = bins ? `M0 100 ${Array.from(bins).map((v, i) => `L${(i / (bins.length - 1) * 100).toFixed(2)} ${(100 - Math.sqrt(v / peak) * 92).toFixed(2)}`).join(' ')} L100 100 Z` : '';

  const position = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = svg.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height)) };
  };
  const setPoints = (next: CurvePoint[]) => onChange({ ...latest.current, [mode]: next });
  const move = (index: number, x: number, y: number) => {
    const current = latest.current[mode as Exclude<Mode, 'parametric'>];
    const next = current.map(p => ({ ...p }));
    const lo = index === 0 ? 0 : next[index - 1].x + 0.01, hi = index === next.length - 1 ? 1 : next[index + 1].x - 0.01;
    next[index] = { x: index === 0 ? 0 : index === next.length - 1 ? 1 : Math.min(hi, Math.max(lo, x)), y: Math.min(1, Math.max(0, y)) };
    setPoints(next);
  };
  const label = () => mode === 'rgb' ? 'Tone curve' : `Tone curve (${mode})`;

  function down(event: React.PointerEvent) {
    if (!pointMode) return;
    const { x, y } = position(event);
    let index = points.findIndex(p => Math.hypot(p.x - x, p.y - y) < 0.045);
    if (index < 0) {
      if (points.length >= 16) return;
      index = points.findIndex(p => p.x > x);
      const next = [...points.slice(0, index), { x, y: Math.min(1, Math.max(0, f(x))) }, ...points.slice(index)];
      setPoints(next);
    }
    svg.current!.setPointerCapture(event.pointerId);
    drag.current = { index, moved: false };
  }
  function moveDrag(event: React.PointerEvent) {
    if (!drag.current) return;
    const { x, y } = position(event);
    drag.current.moved = true;
    move(drag.current.index, x, y);
  }
  function up() {
    if (!drag.current) return;
    drag.current = null;
    onCommit(latest.current, label());
  }
  function remove(index: number) {
    if (index === 0 || index === points.length - 1) return;
    const next = { ...latest.current, [mode]: points.filter((_, i) => i !== index) };
    onChange(next); onCommit(next, label());
  }
  function key(event: React.KeyboardEvent, index: number) {
    const step = event.altKey ? 0.002 : 0.01;
    const delta = { ArrowUp: [0, step], ArrowDown: [0, -step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }[event.key];
    if (delta) { event.preventDefault(); move(index, points[index].x + delta[0], points[index].y + delta[1]); }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(index); }
  }

  const changed = JSON.stringify(curve) !== JSON.stringify(DEFAULT_TONE_CURVE);
  return <div className="tone-curve">
    <div className="segmented" role="tablist" aria-label="Curve channel">
      {MODES.map(m => <button key={m.mode} role="tab" aria-selected={mode === m.mode} onClick={() => setMode(m.mode)} style={{ color: m.colour }}>{m.label}</button>)}
    </div>
    <svg ref={svg} viewBox="0 0 100 100" className="curve-graph" role="application"
      aria-label={pointMode ? `${mode} point curve: click to add points, drag to move, double-click to delete` : 'Parametric tone curve'}
      onPointerDown={down} onPointerMove={moveDrag} onPointerUp={up} onPointerCancel={up}
      onKeyUp={e => { if (e.key.startsWith('Arrow')) onCommit(latest.current, label()); }}>
      {histogramPath && <path d={histogramPath} className="curve-histogram" />}
      {[25, 50, 75].map(v => <g key={v}><line x1={v} y1={0} x2={v} y2={100} className="curve-grid" /><line x1={0} y1={v} x2={100} y2={v} className="curve-grid" /></g>)}
      {!pointMode && [curve.split_shadows, curve.split_midtones, curve.split_highlights].map((v, i) => <line key={i} x1={v * 100} y1={0} x2={v * 100} y2={100} className="curve-split" />)}
      <line x1={0} y1={100} x2={100} y2={0} className="curve-identity" />
      <path d={path} className="curve-line" style={{ stroke: colour }} />
      {points.map((p, i) => <circle key={i} cx={p.x * 100} cy={100 - p.y * 100} r={2.2} className="curve-point" tabIndex={0}
        aria-label={`Point ${i + 1}: input ${Math.round(p.x * 255)}, output ${Math.round(p.y * 255)}`}
        onDoubleClick={e => { e.stopPropagation(); remove(i); }} onKeyDown={e => key(e, i)} style={{ fill: colour }} />)}
    </svg>
    {!pointMode && <div className="curve-sliders">
      {REGIONS.map(r => <Slider key={r.key} id={`curve-${r.key}`} label={r.label} value={curve[r.key]} min={-100} max={100} step={1}
        onInput={v => onChange({ ...curve, [r.key]: v })} onCommit={v => onCommit({ ...latest.current, [r.key]: v }, `Curve ${r.label.toLowerCase()} ${v > 0 ? '+' : ''}${v}`)} />)}
      {SPLITS.map(r => <Slider key={r.key} id={`curve-${r.key}`} label={r.label} value={curve[r.key]} min={r.min} max={r.max} step={0.01} precision={2}
        defaultValue={DEFAULT_TONE_CURVE[r.key]} onInput={v => onChange({ ...curve, [r.key]: v })} onCommit={v => onCommit({ ...latest.current, [r.key]: v }, 'Curve regions')} />)}
    </div>}
    {pointMode && <p className="muted hint">Click to add a point · drag to move · double-click to remove</p>}
    {changed && <button className="link-button" onClick={() => { onChange(DEFAULT_TONE_CURVE); onCommit(DEFAULT_TONE_CURVE, 'Reset tone curve'); }}>Reset curve</button>}
  </div>;
}
