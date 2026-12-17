import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../services/api';
import type { IndexJob, Library } from '../types/api';

const ACTIVE = ['queued', 'scanning', 'indexing'];
// Poll quickly only while indexing; otherwise just notice external changes occasionally.
const ACTIVE_POLL_MS = 1000;
const IDLE_POLL_MS = 10000;

export function useLibrary(initial: Library) {
  const [library, setLibrary] = useState(initial);
  const [job, setJob] = useState<IndexJob | null>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const refresh = useCallback(async () => {
    const next = await request<Library>(`/api/libraries/${initial.id}`);
    setLibrary(next);
    return next;
  }, [initial.id]);
  const fetchedJob = useRef<{ id: string; active: boolean } | null>(null);
  const wake = useRef<() => void>(() => {});
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      let indexing = false;
      try {
        const next = await request<Library>(`/api/libraries/${initial.id}`);
        if (!active) return;
        setLibrary(next);
        indexing = !!next.active_job_id;
        const known = fetchedJob.current;
        // Fetch job details while it runs, when a new job appears, and once more after it ends.
        if (next.latest_job_id && (indexing || known?.id !== next.latest_job_id || known.active)) {
          const progress = await request<IndexJob>(`/api/index-jobs/${next.latest_job_id}`);
          if (!active) return;
          setJob(progress);
          fetchedJob.current = { id: progress.id, active: ACTIVE.includes(progress.status) };
          indexing ||= fetchedJob.current.active;
        }
        setError('');
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Backend unavailable. Retrying…'); }
      finally { if (active) timer = setTimeout(() => void poll(), indexing ? ACTIVE_POLL_MS : IDLE_POLL_MS); }
    }
    wake.current = () => void poll();
    void poll();
    return () => { active = false; clearTimeout(timer); wake.current = () => {}; };
  }, [initial.id]);
  async function start() {
    setStarting(true); setError('');
    try {
      const result = await request<{ job_id: string }>(`/api/libraries/${initial.id}/index`, { method: 'POST' });
      const progress = await request<IndexJob>(`/api/index-jobs/${result.job_id}`);
      setJob(progress);
      fetchedJob.current = { id: progress.id, active: true };
      await refresh();
      wake.current(); // switch to fast polling immediately
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start indexing.'); }
    finally { setStarting(false); }
  }
  async function cancel() {
    if (!job) return;
    try { await request(`/api/index-jobs/${job.id}/cancel`, { method: 'POST' }); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not cancel indexing.'); }
  }
  async function rename(name: string) {
    setLibrary(await request<Library>(`/api/libraries/${initial.id}`, { method: 'PATCH', body: JSON.stringify({ name }) }));
  }
  return { library, job, error, starting, start, cancel, rename };
}
