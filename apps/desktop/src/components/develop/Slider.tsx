import { useEffect, useRef } from 'react';
import { formatValue, type SliderSpec } from '../../develop/settings';

interface Props { spec: SliderSpec; value: number; onInput: (value: number) => void; onCommit: (value: number) => void }

/** Live updates while dragging; one history entry when released. Double-click resets. */
export function Slider({ spec, value, onInput, onCommit }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const element = input.current!;
    const handler = () => commit.current(Number(element.value));
    element.addEventListener('change', handler); // fires on release / keyboard step
    return () => element.removeEventListener('change', handler);
  }, []);
  const id = `slider-${spec.key}`;
  return <div className="slider" onDoubleClick={() => { onInput(0); onCommit(0); }} title="Double-click to reset">
    <label htmlFor={id}>{spec.label}</label>
    <output htmlFor={id}>{formatValue(spec, value)}{spec.unit ? ` ${spec.unit}` : ''}</output>
    <input ref={input} id={id} type="range" min={spec.min} max={spec.max} step={spec.step} value={value}
      onChange={e => onInput(Number(e.target.value))} />
  </div>;
}
