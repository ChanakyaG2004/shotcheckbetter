import { useState, type ReactNode } from 'react';

export function Panel({ title, children, onReset, canReset = false, defaultOpen = true, actions }: {
  title: string; children: ReactNode; onReset?: () => void; canReset?: boolean; defaultOpen?: boolean; actions?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return <section className={`dev-panel${open ? ' open' : ''}`}>
    <div className="dev-panel-head">
      <button type="button" className="dev-panel-title" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className="chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>{title}
      </button>
      {actions}
      {onReset && <button type="button" className="link-button" disabled={!canReset} onClick={onReset} aria-label={`Reset ${title}`}>Reset</button>}
    </div>
    {open && <div className="dev-panel-body">{children}</div>}
  </section>;
}
