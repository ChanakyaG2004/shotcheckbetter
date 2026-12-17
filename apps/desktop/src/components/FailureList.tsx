import { useEffect, useState } from 'react';
import { request } from '../services/api';
import type { IndexFailure } from '../types/api';

const SHOWN = 500;

export function FailureList({ jobId, count }: { jobId: string; count: number }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<IndexFailure[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    request<IndexFailure[]>(`/api/index-jobs/${jobId}/failures`)
      .then(result => { if (active) { setItems(result); setError(''); } })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : 'Could not load the list of files.'); });
    return () => { active = false; };
  }, [open, jobId, count]);
  return <details className="failures" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{count.toLocaleString()} {count === 1 ? 'file' : 'files'} could not be indexed</summary>
    {error && <p className="error" role="alert">{error}</p>}
    {!items && !error && <p className="muted" role="status">Loading…</p>}
    {items && <ul>{items.map(failure => <li key={failure.path}>
      <strong>{failure.filename}</strong><span>{failure.reason}</span>
      <span className="path" title={failure.path}>{failure.path}</span>
    </li>)}</ul>}
    {items && count > items.length && <p className="muted">Showing the first {Math.min(items.length, SHOWN).toLocaleString()} files.</p>}
  </details>;
}
