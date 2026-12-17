import { useRef, useState } from 'react';
import { oklchCss } from '../../develop/color';
import type { ColorGrading as Grading, GradeWheel } from '../../develop/settings';
import { Slider } from './Slider';

type WheelKey = 'shadows' | 'midtones' | 'highlights' | 'global';
const NAMES: Record<WheelKey, string> = { shadows: 'Shadows', midtones: 'Midtones', highlights: 'Highlights', global: 'Global' };
const RING = `conic-gradient(from 90deg, ${Array.from({ length: 13 }, (_, i) => oklchCss(0.72, 0.16, -i * 30)).join(', ')})`;

function Wheel({ name, wheel, size, onChange, onCommit }: { name: string; wheel: GradeWheel; size: number; onChange: (w: GradeWheel) => void; onCommit: (w: GradeWheel) => void }) {
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(wheel);
  latest.current = wheel;
  const dragging = useRef(false);
  const pick = (event: React.PointerEvent) => {
    const rect = element.current!.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2), dy = event.clientY - (rect.top + rect.height / 2);
    const radius = rect.width / 2;
    const hue = (Math.atan2(-dy, dx) * 180 / Math.PI + 360) % 360;
    const saturation = Math.min(100, Math.hypot(dx, dy) / radius * 100 * (event.shiftKey ? 0.25 : 1) + (event.shiftKey ? latest.current.saturation * 0.75 : 0));
    onChange({ ...latest.current, hue: Math.round(hue), saturation: Math.round(saturation) });
  };
  const angle = wheel.hue * Math.PI / 180, r = wheel.saturation / 100;
  return <div className="wheel-wrap">
    <div ref={element} className="wheel" style={{ width: size, height: size, background: RING }} role="slider"
      aria-label={`${name} colour: hue ${Math.round(wheel.hue)}°, saturation ${Math.round(wheel.saturation)}`} aria-valuenow={wheel.saturation} tabIndex={0}
      onPointerDown={e => { element.current!.setPointerCapture(e.pointerId); dragging.current = true; pick(e); }}
      onPointerMove={e => { if (dragging.current) pick(e); }}
      onPointerUp={() => { if (dragging.current) { dragging.current = false; onCommit(latest.current); } }}
      onDoubleClick={() => { const reset = { ...wheel, hue: 0, saturation: 0 }; onChange(reset); onCommit(reset); }}
      onKeyDown={e => {
        const d = { ArrowUp: [0, 2], ArrowDown: [0, -2], ArrowLeft: [-5, 0], ArrowRight: [5, 0] }[e.key];
        if (!d) return;
        e.preventDefault();
        const next = { ...wheel, hue: (wheel.hue + d[0] + 360) % 360, saturation: Math.min(100, Math.max(0, wheel.saturation + d[1])) };
        onChange(next); onCommit(next);
      }}>
      <div className="wheel-fade" />
      <span className="wheel-puck" style={{ left: `${50 + Math.cos(angle) * r * 50}%`, top: `${50 - Math.sin(angle) * r * 50}%`, background: wheel.saturation ? oklchCss(0.72, 0.16 * r, wheel.hue) : undefined }} />
    </div>
  </div>;
}

export function ColorGrading({ grading, onChange, onCommit }: { grading: Grading; onChange: (g: Grading) => void; onCommit: (g: Grading, label: string) => void }) {
  const [view, setView] = useState<'all' | WheelKey>('all');
  const keys: WheelKey[] = view === 'all' ? ['shadows', 'midtones', 'highlights'] : [view];
  const setWheel = (key: WheelKey, wheel: GradeWheel): Grading => ({ ...grading, [key]: wheel });
  const describe = (key: WheelKey, w: GradeWheel) => `${NAMES[key]} grade ${Math.round(w.hue)}° / ${Math.round(w.saturation)}`;
  return <div className="color-grading">
    <div className="segmented" role="tablist" aria-label="Colour grading view">
      {(['all', 'shadows', 'midtones', 'highlights', 'global'] as const).map(v => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>{v === 'all' ? '3-way' : NAMES[v]}</button>)}
    </div>
    <div className={view === 'all' ? 'wheels three' : 'wheels'}>
      {keys.map(key => <div key={key} className="wheel-column">
        <span className="wheel-label">{NAMES[key]}</span>
        <Wheel name={NAMES[key]} wheel={grading[key]} size={view === 'all' ? 78 : 170}
          onChange={w => onChange(setWheel(key, w))} onCommit={w => onCommit(setWheel(key, w), describe(key, w))} />
        <Slider id={`grade-${key}-lum`} label="Lum" value={grading[key].luminance} min={-100} max={100} step={1}
          onInput={v => onChange(setWheel(key, { ...grading[key], luminance: v }))}
          onCommit={v => onCommit(setWheel(key, { ...grading[key], luminance: v }), `${NAMES[key]} luminance ${v > 0 ? '+' : ''}${v}`)} />
        {view !== 'all' && <>
          <Slider id={`grade-${key}-hue`} label="Hue" value={grading[key].hue} min={0} max={360} step={1} gradient={RING.replace('conic-gradient(from 90deg,', 'linear-gradient(90deg,')}
            onInput={v => onChange(setWheel(key, { ...grading[key], hue: v }))} onCommit={v => onCommit(setWheel(key, { ...grading[key], hue: v }), describe(key, { ...grading[key], hue: v }))} />
          <Slider id={`grade-${key}-sat`} label="Saturation" value={grading[key].saturation} min={0} max={100} step={1}
            onInput={v => onChange(setWheel(key, { ...grading[key], saturation: v }))} onCommit={v => onCommit(setWheel(key, { ...grading[key], saturation: v }), describe(key, { ...grading[key], saturation: v }))} />
        </>}
      </div>)}
    </div>
    {(['blending', 'balance'] as const).map(key => <Slider key={key} id={`grade-${key}`} label={key === 'blending' ? 'Blending' : 'Balance'} value={grading[key]}
      min={key === 'blending' ? 0 : -100} max={100} step={1} defaultValue={key === 'blending' ? 50 : 0}
      onInput={v => onChange({ ...grading, [key]: v })} onCommit={v => onCommit({ ...grading, [key]: v }, `Grading ${key} ${v}`)} />)}
  </div>;
}
