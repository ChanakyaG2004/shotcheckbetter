import { useCallback, useEffect, useState } from 'react';
import { request } from '../services/api';

interface Status { installed: boolean; total_bytes: number; missing_bytes: number; downloading: boolean; downloaded_bytes: number; error: string }
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`;

/** AI editing models (selections, removal): downloaded on request, verified, used at once. */
export function AiModels() {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState('');
  const load = useCallback(() => request<Status>('/api/models').then(setStatus).catch(e => setProblem(e instanceof Error ? e.message : 'Unavailable.')), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!status?.downloading) return;
    const timer = setInterval(() => void load(), 1000);
    return () => clearInterval(timer);
  }, [status?.downloading, load]);
  const act = (path: string) => request<Status>(`/api/models/${path}`, { method: 'POST' }).then(setStatus).catch(e => setProblem(e instanceof Error ? e.message : 'Failed.'));

  const progress = status && status.total_bytes ? status.downloaded_bytes / status.total_bytes : 0;
  return <section className="settings-form ai-models" aria-labelledby="ai-models-title">
    <div className="field">
      <h2 id="ai-models-title">AI editing models</h2>
      <p className="muted">Subject, sky and object selection, “describe” masks, natural-language edits, and object removal use three open models
        (SAM 2.1, Grounding DINO, LaMa, all Apache 2.0). They run entirely on this Mac; photos never leave it.</p>
      {problem && <p className="error" role="alert">{problem}</p>}
      {status && (status.installed
        ? <p role="status" className="ai-models-ready">✓ Installed ({gb(status.total_bytes)})</p>
        : status.downloading
          ? <div role="status">
              <progress max={1} value={progress} aria-label="Download progress" /> <span className="muted">{gb(status.downloaded_bytes)} of {gb(status.total_bytes)}</span>
              <div><button type="button" onClick={() => void act('cancel')}>Cancel</button></div>
            </div>
          : <div>
              {status.error && <p className="error" role="alert">{status.error}</p>}
              <button type="button" className="primary" onClick={() => void act('download')}>Download models ({gb(status.missing_bytes)})</button>
              <p className="muted">Downloads from huggingface.co and github.com; every file is checked against a pinned SHA-256 before use.</p>
            </div>)}
    </div>
  </section>;
}
