import { useState } from 'react';
import { componentLabel, type ComponentMode, type MaskTool } from '../../develop/maskEdit';
import { MAX_RETOUCH, type MaskComponent, type RetouchLayer } from '../../develop/settings';

export interface RemovalSession { components: MaskComponent[]; mode: ComponentMode; protect: boolean }

interface Props {
  layers: RetouchLayer[];
  session: RemovalSession | null;
  tool: MaskTool | null;                 // active selection tool on the canvas
  working: string;
  available: { remove: boolean; segment: boolean; describe: boolean } | null;
  onStart: () => void;
  onCancel: () => void;
  onRemove: () => void;
  onTool: (tool: MaskTool | null) => void;
  onSession: (session: RemovalSession) => void;
  onDescribe: (text: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onVariant: (id: string, index: number) => void;
  onRerun: (id: string) => void;
  onDelete: (id: string) => void;
}

const TOOLS: { tool: MaskTool; label: string; hint: string; needs?: 'segment' }[] = [
  { tool: 'object', label: 'Object', hint: 'Click the object, or drag a box around it', needs: 'segment' },
  { tool: 'brush', label: 'Brush', hint: 'Paint over it. ⌥ erases, [ ] resizes.' },
];

export function RemovePanel(props: Props) {
  const { layers, session, tool, working, available, onStart, onCancel, onRemove, onTool, onSession, onDescribe, onToggle, onVariant, onRerun, onDelete } = props;
  const [text, setText] = useState('');
  const unavailable = available && !available.remove;

  return <div className="removal">
    {!session && <>
      <button type="button" className="primary" onClick={onStart} disabled={Boolean(unavailable) || Boolean(working) || layers.length >= MAX_RETOUCH}
        title={unavailable ? 'The removal model is not installed (npm run fetch:editing-models)' : 'Remove an object; nothing else in the photo changes (Q)'}>
        Remove an object…
      </button>
      {unavailable && <p className="muted hint">AI removal needs the editing models: <code>npm run fetch:editing-models</code>.</p>}
    </>}

    {session && <div className="removal-session">
      <p className="hint"><strong>1.</strong> Select what to remove — it shows in red. Only the red area (and a few pixels around it) will change.</p>
      <div className="removal-tools">
        <div className="segmented compact" role="group" aria-label="Selection mode">
          <button type="button" aria-pressed={session.mode === 'add'} onClick={() => onSession({ ...session, mode: 'add' })} title="Add to the selection">+ Add</button>
          <button type="button" aria-pressed={session.mode === 'subtract'} onClick={() => onSession({ ...session, mode: 'subtract' })} title="Take away from the selection">− Subtract</button>
        </div>
        {TOOLS.map(t => <button key={t.tool} type="button" className={`tool${tool === t.tool ? ' active' : ''}`} aria-pressed={tool === t.tool}
          disabled={Boolean(working) || (t.needs === 'segment' && available?.segment === false)} title={t.hint}
          onClick={() => onTool(tool === t.tool ? null : t.tool)}>{t.label}</button>)}
      </div>
      <form className="mask-describe" onSubmit={e => { e.preventDefault(); if (text.trim()) { onDescribe(text.trim()); setText(''); } }}>
        <input aria-label="Describe what to remove" placeholder="Or describe it: the pole, the sign…" value={text} maxLength={200}
          disabled={Boolean(working) || available?.describe === false} onChange={e => setText(e.target.value)} />
        <button type="submit" disabled={!text.trim() || Boolean(working)}>Find</button>
      </form>
      {session.components.length > 0 && <ul className="mask-components" aria-label="Selection parts">
        {session.components.map((c, i) => <li key={i}>
          <span className="mask-mode" aria-hidden="true">{c.mode === 'subtract' ? '−' : '+'}</span>
          <span className="mask-name">{componentLabel(c)}</span>
          <button type="button" className="icon-button" aria-label={`Remove ${componentLabel(c)} from the selection`}
            onClick={() => onSession({ ...session, components: session.components.filter((_, j) => j !== i) })}>✕</button>
        </li>)}
      </ul>}
      <label className="check"><input type="checkbox" checked={session.protect} onChange={e => onSession({ ...session, protect: e.target.checked })} />
        Protect people &amp; animals next to it</label>
      <p className="hint"><strong>2.</strong> Remove it. You’ll get three fills to choose from.</p>
      <div className="removal-actions">
        <button type="button" className="primary" onClick={onRemove} disabled={!session.components.some(c => c.mode === 'add') || Boolean(working)}>Remove</button>
        <button type="button" onClick={onCancel} disabled={Boolean(working)}>Cancel</button>
      </div>
    </div>}

    {working && <p className="muted hint" role="status"><span className="spinner" aria-hidden="true" /> {working}</p>}

    {layers.length > 0 && <ul className="retouch-layers" aria-label="Removals">
      {layers.map(layer => <li key={layer.id}>
        <div className="retouch-row">
          <input type="checkbox" aria-label={`Show ${layer.name}`} checked={layer.enabled} onChange={e => onToggle(layer.id, e.target.checked)} />
          <span className="mask-name" title={layer.model ? `Filled by ${layer.model}` : undefined}>{layer.name}</span>
          <button type="button" className="icon-button" onClick={() => onRerun(layer.id)} disabled={Boolean(working) || Boolean(unavailable)} title="Generate new fills" aria-label={`Re-run ${layer.name}`}>↻</button>
          <button type="button" className="icon-button" onClick={() => onDelete(layer.id)} title="Delete this removal" aria-label={`Delete ${layer.name}`}>✕</button>
        </div>
        {layer.variants.length > 1 && <div className="segmented compact variants" role="group" aria-label={`${layer.name} fill`}>
          {layer.variants.map((_, i) => <button key={i} type="button" aria-pressed={layer.selected === i} onClick={() => onVariant(layer.id, i)} title={`Fill ${i + 1}`}>{i + 1}</button>)}
        </div>}
      </li>)}
    </ul>}
  </div>;
}
