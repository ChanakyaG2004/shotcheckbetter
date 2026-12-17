import { useEffect, useRef, useState } from 'react';
import { formatValue } from '../../develop/settings';

export interface SliderProps {
  id: string; label: string; value: number; min: number; max: number; step: number;
  defaultValue?: number; precision?: number; unit?: string; gradient?: string;
  onInput: (value: number) => void; onCommit: (value: number) => void;
}

/** Live updates while dragging; one history entry when released. Double-click resets;
 * click the value to type an exact number. */
export function Slider({ id, label, value, min, max, step, defaultValue = 0, precision, unit, gradient, onInput, onCommit }: SliderProps) {
  const input = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const element = input.current!;
    const handler = () => commit.current(Number(element.value));
    element.addEventListener('change', handler); // fires on release / keyboard step
    return () => element.removeEventListener('change', handler);
  }, []);
  const reset = () => { onInput(defaultValue); onCommit(defaultValue); };
  const shown = formatValue({ step, precision, min }, value) + (unit ? ` ${unit}` : '');
  const finishTyping = (text: string) => {
    setTyping(false);
    const parsed = Number(text);
    if (Number.isFinite(parsed)) { const v = Math.min(max, Math.max(min, parsed)); onInput(v); onCommit(v); }
  };
  return <div className={`slider${value !== defaultValue ? ' changed' : ''}`}>
    <label htmlFor={id} onDoubleClick={reset} title="Double-click to reset">{label}</label>
    {typing
      ? <input className="slider-number" aria-label={`${label} value`} autoFocus defaultValue={value} type="number" min={min} max={max} step={step}
          onBlur={e => finishTyping(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') finishTyping((e.target as HTMLInputElement).value); if (e.key === 'Escape') setTyping(false); }} />
      : <button type="button" className="slider-value" onClick={() => setTyping(true)} title="Click to type a value">{shown}</button>}
    <input ref={input} id={id} type="range" min={min} max={max} step={step} value={value}
      style={gradient ? { '--track': gradient } as React.CSSProperties : undefined}
      onDoubleClick={reset} onChange={e => onInput(Number(e.target.value))} />
  </div>;
}
