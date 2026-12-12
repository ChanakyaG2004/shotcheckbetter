import { useState } from 'react';
import { componentLabel, LOCAL_SLIDERS, updateComponent, updateLayer, type ComponentMode, type MaskTool } from '../../develop/maskEdit';
import { DEFAULT_LOCAL, MAX_MASKS, type EditSettings, type MaskLayer } from '../../develop/settings';
import type { BrushOptions, Creation } from './MaskOverlay';
import { Slider } from './Slider';

export type AiSelection = 'subject' | 'sky' | 'describe';
type Choice = AiSelection | MaskTool;
type Target = 'new' | ComponentMode;

interface Props {
  settings: EditSettings;
  layerId: string | null;
  componentIndex: number | null;
  creation: Creation | null;
  brush: BrushOptions;
  overlay: boolean;
  working: string;                                   // e.g. "Selecting subject…"
  aiAvailable: boolean | null;                       // null: unknown yet
  onSelect: (layerId: string | null, componentIndex: number | null) => void;
  onCreation: (creation: Creation | null) => void;
  onBrush: (brush: BrushOptions) => void;
  onOverlay: (show: boolean) => void;
  onAi: (kind: AiSelection, target: Target, text?: string) => void;
  onLive: (update: (d: EditSettings) => EditSettings) => void;
  onCommit: (update: (d: EditSettings) => EditSettings, label: string) => void;
  onRemoveLayer: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onRemoveComponent: (id: string, index: number) => void;
}

const CHOICES: { value: Choice; label: string; ai?: boolean; hint: string }[] = [
  { value: 'subject', label: 'Subject', ai: true, hint: 'Select the main subject automatically' },
  { value: 'sky', label: 'Sky', ai: true, hint: 'Select the sky automatically' },
  { value: 'object', label: 'Object', ai: true, hint: 'Click an object, or drag a box around it' },
  { value: 'describe', label: 'Describe', ai: true, hint: 'Type what to select, e.g. "the pole"' },
  { value: 'brush', label: 'Brush', hint: 'Paint the area (K). Hold ⌥ to erase.' },
  { value: 'linear', label: 'Linear', hint: 'Drag a graduated filter (M)' },
  { value: 'radial', label: 'Radial', hint: 'Drag an elliptical area (⇧M)' },
];

const modeIcon = { add: '+', subtract: '−', intersect: '∩' } as const;

export function MasksPanel(props: Props) {
  const { settings, layerId, componentIndex, creation, brush, overlay, working, aiAvailable, onSelect, onCreation, onBrush, onOverlay, onAi, onLive, onCommit, onRemoveLayer, onDuplicateLayer, onRemoveComponent } = props;
  const [describe, setDescribe] = useState<{ target: Target; text: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const layer = settings.masks.find(l => l.id === layerId) ?? null;
  const selected = layer && componentIndex !== null ? layer.components[componentIndex] ?? null : null;
  const full = settings.masks.length >= MAX_MASKS;

  function choose(choice: Choice, target: Target) {
    setDescribe(null);
    if (target === 'new') onSelect(null, null);
    if (choice === 'describe') { setDescribe({ target, text: '' }); return; }
    if (choice === 'subject' || choice === 'sky') { onAi(choice, target); return; }
    onCreation({ tool: choice, mode: target });
  }
  const setLayer = (update: (l: MaskLayer) => MaskLayer, label?: string) =>
    label ? onCommit(d => updateLayer(d, layer!.id, update), label) : onLive(d => updateLayer(d, layer!.id, update));
  const adjustments = layer?.adjustments ?? DEFAULT_LOCAL;

  return <div className="masks">
    <div className="mask-create" role="group" aria-label="Create new mask">
      {CHOICES.map(c => <button key={c.value} type="button" className={`tool${creation?.mode === 'new' && creation.tool === c.value ? ' active' : ''}${c.ai ? ' ai' : ''}`}
        disabled={full || Boolean(working) || (c.ai && aiAvailable === false)} title={c.ai && aiAvailable === false ? 'AI selection models are not installed (npm run fetch:editing-models)' : c.hint}
        onClick={() => creation?.mode === 'new' && creation.tool === c.value ? onCreation(null) : choose(c.value, 'new')}>{c.label}</button>)}
    </div>
    {full && <p className="muted hint">Up to {MAX_MASKS} masks per edit.</p>}
    {describe && <form className="mask-describe" onSubmit={e => { e.preventDefault(); if (describe.text.trim()) { onAi('describe', describe.target, describe.text.trim()); setDescribe(null); } }}>
      <input autoFocus aria-label="Describe what to select" placeholder={describe.target === 'subtract' ? 'What to remove from the mask…' : 'What to select, e.g. the pole'}
        value={describe.text} maxLength={200} onChange={e => setDescribe({ ...describe, text: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') setDescribe(null); }} />
      <button type="submit" className="primary" disabled={!describe.text.trim()}>Select</button>
    </form>}
    {creation && <p className="muted hint mask-instructions" role="status">
      {creation.tool === 'object' ? 'Click an object, or drag a box around it.' : creation.tool === 'brush' ? 'Paint on the photo. ⌥ erases, ⌥-scroll or [ ] resizes.' : creation.tool === 'linear' ? 'Drag from where the effect is full to where it fades.' : 'Drag out from the centre.'}
      {' '}<button type="button" className="link-button" onClick={() => onCreation(null)}>Done</button></p>}
    {working && <p className="muted hint" role="status"><span className="spinner" aria-hidden="true" /> {working}</p>}

    {settings.masks.length > 0 && <ul className="mask-layers" aria-label="Masks">
      {settings.masks.map(l => <li key={l.id} className={l.id === layerId ? 'selected' : ''}>
        <input type="checkbox" aria-label={`Show ${l.name}`} checked={l.enabled} onChange={e => onCommit(d => updateLayer(d, l.id, x => ({ ...x, enabled: e.target.checked })), `${e.target.checked ? 'Show' : 'Hide'} ${l.name}`)} />
        {renaming === l.id
          ? <input className="mask-rename" autoFocus defaultValue={l.name} aria-label="Mask name" maxLength={80}
              onBlur={e => { setRenaming(null); const name = e.target.value.trim(); if (name && name !== l.name) onCommit(d => updateLayer(d, l.id, x => ({ ...x, name })), `Rename mask ${name}`); }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }} />
          : <button type="button" className="mask-name" aria-pressed={l.id === layerId} onClick={() => onSelect(l.id === layerId ? null : l.id, null)} onDoubleClick={() => setRenaming(l.id)} title="Select · double-click to rename">{l.name}</button>}
        <button type="button" className="icon-button" onClick={() => onDuplicateLayer(l.id)} disabled={full} title="Duplicate mask" aria-label={`Duplicate ${l.name}`}>⧉</button>
        <button type="button" className="icon-button" onClick={() => onRemoveLayer(l.id)} title="Delete mask" aria-label={`Delete ${l.name}`}>✕</button>
      </li>)}
    </ul>}

    {layer && <div className="mask-detail">
      <ul className="mask-components" aria-label={`${layer.name} components`}>
        {layer.components.map((c, i) => <li key={i} className={i === componentIndex ? 'selected' : ''}>
          <button type="button" className="mask-mode" title="Change how this part combines (add, subtract, intersect)" aria-label={`${componentLabel(c)}: ${c.mode}`}
            onClick={() => { const next = c.mode === 'add' ? 'subtract' : c.mode === 'subtract' ? 'intersect' : 'add'; onCommit(d => updateComponent(d, layer.id, i, x => ({ ...x, mode: next })), `${componentLabel(c)}: ${next}`); }}>{modeIcon[c.mode]}</button>
          <button type="button" className="mask-name" aria-pressed={i === componentIndex} onClick={() => onSelect(layer.id, i === componentIndex ? null : i)}>{componentLabel(c)}</button>
          <button type="button" className="icon-button" onClick={() => onRemoveComponent(layer.id, i)} aria-label={`Remove ${componentLabel(c)}`} title="Remove">✕</button>
        </li>)}
      </ul>
      <div className="mask-combine">
        {(['add', 'subtract'] as const).map(target => <select key={target} aria-label={target === 'add' ? 'Add to mask' : 'Subtract from mask'} value="" disabled={Boolean(working) || layer.components.length >= 50}
          onChange={e => { if (e.target.value) choose(e.target.value as Choice, target); }}>
          <option value="">{target === 'add' ? '+ Add' : '− Subtract'}…</option>
          {CHOICES.map(c => <option key={c.value} value={c.value} disabled={c.ai && aiAvailable === false}>{c.label}</option>)}
        </select>)}
      </div>
      <div className="mask-options">
        <label className="check"><input type="checkbox" checked={layer.invert} onChange={e => setLayer(l => ({ ...l, invert: e.target.checked }), e.target.checked ? 'Invert mask' : 'Un-invert mask')} /> Invert</label>
        <label className="check"><input type="checkbox" checked={overlay} onChange={e => onOverlay(e.target.checked)} /> Show overlay <kbd>O</kbd></label>
      </div>
      <Slider id="mask-amount" label="Amount" value={layer.amount} min={0} max={100} step={1} defaultValue={100} unit="%"
        onInput={v => setLayer(l => ({ ...l, amount: v }))} onCommit={v => setLayer(l => ({ ...l, amount: v }), `Mask amount ${v}%`)} />
      {selected?.kind === 'radial' && <>
        <Slider id="mask-feather" label="Feather" value={selected.feather} min={0} max={100} step={1} defaultValue={50}
          onInput={v => onLive(d => updateComponent(d, layer.id, componentIndex!, c => ({ ...c, feather: v })))}
          onCommit={v => onCommit(d => updateComponent(d, layer.id, componentIndex!, c => ({ ...c, feather: v })), `Radial feather ${v}`)} />
        <label className="check"><input type="checkbox" checked={!selected.inside} onChange={e => onCommit(d => updateComponent(d, layer.id, componentIndex!, c => ({ ...c, inside: !e.target.checked })), 'Radial: outside')} /> Apply outside</label>
      </>}
    </div>}

    {creation?.tool === 'brush' && <div className="brush-options">
      <div className="sub-head"><span>Brush</span>
        <button type="button" className={brush.erase ? 'tool active' : 'tool'} aria-pressed={brush.erase} onClick={() => onBrush({ ...brush, erase: !brush.erase })} title="Erase (or hold ⌥)">Erase</button></div>
      <Slider id="brush-size" label="Size" value={Math.round(brush.size * 1000) / 10} min={0.1} max={25} step={0.1} precision={1} unit="%" defaultValue={3}
        onInput={v => onBrush({ ...brush, size: v / 100 })} onCommit={v => onBrush({ ...brush, size: v / 100 })} />
      <Slider id="brush-feather" label="Feather" value={brush.feather} min={0} max={100} step={1} defaultValue={50}
        onInput={v => onBrush({ ...brush, feather: v })} onCommit={v => onBrush({ ...brush, feather: v })} />
      <Slider id="brush-flow" label="Flow" value={brush.flow} min={1} max={100} step={1} defaultValue={100}
        onInput={v => onBrush({ ...brush, flow: v })} onCommit={v => onBrush({ ...brush, flow: v })} />
    </div>}

    {layer && <div className="mask-adjustments">
      <div className="sub-head"><span>Adjust {layer.name}</span>
        <button type="button" className="link-button" disabled={JSON.stringify(adjustments) === JSON.stringify(DEFAULT_LOCAL)}
          onClick={() => setLayer(l => ({ ...l, adjustments: { ...DEFAULT_LOCAL } }), `Reset ${layer.name}`)}>Reset</button></div>
      {LOCAL_SLIDERS.map(spec => <Slider key={spec.key} id={`mask-${spec.key}`} label={spec.label} value={adjustments[spec.key]} min={spec.min} max={spec.max}
        step={spec.step} precision={spec.step < 1 ? 2 : 0} unit={spec.unit} gradient={spec.gradient}
        onInput={v => setLayer(l => ({ ...l, adjustments: { ...l.adjustments, [spec.key]: v } }))}
        onCommit={v => setLayer(l => ({ ...l, adjustments: { ...l.adjustments, [spec.key]: v } }), `${layer.name}: ${spec.label} ${spec.step < 1 ? v.toFixed(2) : v}`)} />)}
    </div>}
    {!settings.masks.length && !creation && !working && !describe && <p className="muted hint">Masks adjust part of the photo. Pick an AI selection or a tool to start.</p>}
  </div>;
}
