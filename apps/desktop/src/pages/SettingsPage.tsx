import { useEffect, useState } from 'react';
import { AiModels } from '../components/AiModels';
import { request } from '../services/api';
import type { Device, PreferencesResponse } from '../types/api';

const DEVICES: { value: Device; label: string }[] = [
  { value: 'auto', label: 'Automatic (recommended)' },
  { value: 'mps', label: 'Apple GPU (Metal)' },
  { value: 'cpu', label: 'CPU only' },
];
const RUNNING_ON: Record<string, string> = { mps: 'Apple GPU (Metal)', cpu: 'CPU' };

export function SettingsPage({ onBack }: { onBack: () => void }) {
  const [saved, setSaved] = useState<PreferencesResponse | null>(null);
  const [device, setDevice] = useState<Device>('auto');
  const [batchSize, setBatchSize] = useState('16');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  function apply(result: PreferencesResponse) {
    setSaved(result); setDevice(result.device); setBatchSize(String(result.batch_size));
  }
  useEffect(() => {
    request<PreferencesResponse>('/api/preferences').then(apply)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load settings.'));
  }, []);
  const size = Number(batchSize);
  const validSize = Number.isInteger(size) && size >= 1 && size <= 128;
  const changed = !!saved && (device !== saved.device || size !== saved.batch_size);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!validSize) return;
    setSaving(true); setError(''); setStatus('');
    try {
      apply(await request<PreferencesResponse>('/api/preferences', { method: 'PUT', body: JSON.stringify({ device, batch_size: size }) }));
      setStatus('Settings saved. They apply to the next search or indexing job.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save settings.'); }
    finally { setSaving(false); }
  }
  const locked = (field: string) => saved?.locked.includes(field) ?? false;
  return <>
    <button onClick={onBack}>← My Libraries</button>
    <div className="page-heading"><div><h1>Settings</h1><p className="muted">Processing options for this Mac. Your libraries and index are not affected.</p></div></div>
    {error && <p role="alert" className="error">{error}</p>}
    {!saved && !error && <p role="status">Loading settings…</p>}
    {saved && <form className="settings-form" onSubmit={e => void save(e)}>
      <div className="field">
        <label htmlFor="device">Processing device</label>
        <select id="device" value={device} disabled={locked('device')} onChange={e => setDevice(e.target.value as Device)}>
          {DEVICES.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <p className="muted">Automatic uses the Apple GPU when available. Choose CPU only if indexing runs out of memory. Changing this does not require reindexing.</p>
        <p className="muted" role="status">{saved.model_status === 'ready' && saved.active_device ? `Currently running on: ${RUNNING_ON[saved.active_device] ?? saved.active_device}` : 'The search model loads the next time you index or search.'}</p>
        {locked('device') && <p className="muted">Set by the SHOTCHECK_DEVICE environment variable.</p>}
      </div>
      <div className="field">
        <label htmlFor="batch-size">Photos per batch</label>
        <input id="batch-size" type="number" min={1} max={128} step={1} value={batchSize} disabled={locked('batch_size')} onChange={e => setBatchSize(e.target.value)} aria-invalid={!validSize} />
        <p className="muted">Higher is faster but uses more memory. Lower it (for example to 4) if you see out-of-memory errors. Default: 16.</p>
        {!validSize && <p className="error" role="alert">Enter a whole number from 1 to 128.</p>}
        {locked('batch_size') && <p className="muted">Set by the SHOTCHECK_BATCH_SIZE environment variable.</p>}
      </div>
      <div className="row settings-actions">
        <button className="primary" type="submit" disabled={saving || !changed || !validSize}>{saving ? 'Saving…' : 'Save settings'}</button>
        {status && <span className="muted" role="status">{status}</span>}
      </div>
    </form>}
    <AiModels />
  </>;
}
