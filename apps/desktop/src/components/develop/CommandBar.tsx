import { forwardRef, useState } from 'react';
import { EXAMPLES } from '../../develop/commands';
import type { Step } from '../../develop/commandPlan';

interface Props {
  working: string;
  proposal: { text: string; steps: Step[] } | null;
  showMask: boolean;
  disabled: boolean;
  onSubmit: (text: string) => void;
  onApply: () => void;
  onCancel: () => void;
  onShowMask: (show: boolean) => void;
}

const ICON = { global: '◐', mask: '◍', remove: '✦', failed: '!' } as const;

/** "Describe an edit": typed commands become a proposal that is previewed, then applied or cancelled. */
export const CommandBar = forwardRef<HTMLInputElement, Props>(function CommandBar({ working, proposal, showMask, disabled, onSubmit, onApply, onCancel, onShowMask }, ref) {
  const [text, setText] = useState('');
  const [example] = useState(() => EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]);
  const applicable = proposal?.steps.some(s => s.kind !== 'failed') ?? false;
  return <div className="command-bar">
    <form onSubmit={e => { e.preventDefault(); if (text.trim() && !working) onSubmit(text.trim()); }}>
      <span className="command-icon" aria-hidden="true">✦</span>
      <input ref={ref} aria-label="Describe an edit" placeholder={`Describe an edit, e.g. “${example}” (/)`} value={text} maxLength={300}
        disabled={disabled || Boolean(working) || Boolean(proposal)} onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') { (e.target as HTMLInputElement).blur(); if (proposal) onCancel(); } }} />
      <button type="submit" disabled={disabled || !text.trim() || Boolean(working) || Boolean(proposal)}>Preview</button>
    </form>
    {working && <p className="muted hint" role="status"><span className="spinner" aria-hidden="true" /> {working}</p>}
    {proposal && <div className="command-proposal" role="group" aria-label="Proposed edit">
      <p className="command-title">“{proposal.text}”</p>
      <ul>
        {proposal.steps.map((step, i) => <li key={i} className={step.kind}>
          <span className="command-step-icon" aria-hidden="true">{ICON[step.kind]}</span>
          <span>{step.summary}{step.kind === 'failed' && <span className="muted"> — “{step.text}”</span>}</span>
        </li>)}
      </ul>
      <div className="command-actions">
        {proposal.steps.some(s => s.kind === 'mask') && <label className="check"><input type="checkbox" checked={showMask} onChange={e => onShowMask(e.target.checked)} /> Show mask</label>}
        <span className="spacer" />
        <button type="button" onClick={() => { onCancel(); }}>Cancel</button>
        <button type="button" className="primary" onClick={() => { onApply(); setText(''); }} disabled={!applicable}>Apply</button>
      </div>
      <p className="muted hint">Previewing — nothing is saved until you apply. Everything stays editable afterwards.</p>
    </div>}
  </div>;
});
