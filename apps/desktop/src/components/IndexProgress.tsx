import type { IndexJob } from '../types/api';
import { FailureList } from './FailureList';

export function IndexProgress({ job, onCancel }: { job: IndexJob; onCancel: () => void }) {
  const active = ['queued', 'scanning', 'indexing'].includes(job.status);
  const percent = job.total_files ? Math.round(job.processed_files / job.total_files * 100) : 0;
  return <section className="progress-panel" aria-label="Indexing progress" aria-live="polite">
    <div className="row"><strong>{job.status === 'scanning' ? 'Discovering photos…' : job.status === 'queued' ? 'Waiting to index…' : job.status === 'indexing' ? 'Indexing photos…' : `Indexing ${job.status}`}</strong>
      {active && <button onClick={onCancel}>Cancel</button>}</div>
    <progress max={100} value={percent} aria-label="Photos processed" />
    <div className="row"><span>{job.processed_files.toLocaleString()} / {job.total_files.toLocaleString()} · {percent}%</span>
      <span>Indexed: {job.indexed_files} · Skipped: {job.skipped_files} · Failed: {job.failed_files}</span></div>
    {job.error_message && <p role="alert" className="error">{job.error_message}</p>}
    <p className="muted">New: {job.new_files} · Updated: {job.updated_files} · Deleted: {job.deleted_files}{job.duration_seconds !== null && ` · ${job.duration_seconds.toFixed(1)} seconds`}</p>
    {job.failed_files > 0 && <FailureList jobId={job.id} count={job.failed_files} />}
  </section>;
}
