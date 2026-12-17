import { useEffect, useRef, useState } from 'react';
import { DEFAULT_EXPORT, EXTENSIONS, exportPhoto, type ExportOptions } from '../develop/exportImage';
import { DevelopRenderer } from '../develop/renderer';
import type { EditSettings } from '../develop/settings';
import { request } from '../services/api';
import type { Photo } from '../types/api';
import { ExportOptionsForm } from './ExportOptionsForm';

/** Export many photos with their edits into one folder, never overwriting anything. */
export function BatchExportDialog({ photos, onClose }: { photos: Photo[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT);
  const [suffix, setSuffix] = useState('');
  const [progress, setProgress] = useState<{ done: number; status: string } | null>(null);
  const [result, setResult] = useState('');
  const cancelled = useRef(false);
  useEffect(() => { const d = dialog.current; d?.showModal(); return () => d?.close(); }, []);

  async function run() {
    const target = await window.shotcheck.chooseExportFolder();
    if (!target) return;
    cancelled.current = false;
    const renderer = new DevelopRenderer(new OffscreenCanvas(1, 1));
    const failures: string[] = [];
    let exported = 0;
    try {
      for (const [index, photo] of photos.entries()) {
        if (cancelled.current) break;
        setProgress({ done: index, status: `${photo.filename}: preparing…` });
        try {
          const { settings } = await request<{ settings: EditSettings }>(`/api/photos/${photo.id}/primary-edit`);
          const session = await exportPhoto(photo.id, settings, options, status => setProgress({ done: index, status: `${photo.filename}: ${status}` }), renderer, undefined, () => cancelled.current);
          const name = `${photo.filename.replace(/\.[^.]+$/, '')}${suffix}.${EXTENSIONS[options.format]}`;
          await window.shotcheck.saveExportInFolder(target.token, name, session);
          exported++;
        } catch (e) { failures.push(`${photo.filename}: ${e instanceof Error ? e.message : 'failed'}`); }
      }
    } finally { renderer.dispose(); }
    setProgress(null);
    setResult(`${exported} of ${photos.length} exported to ${target.folder}${cancelled.current ? ' (cancelled)' : ''}.${failures.length ? ` Problems: ${failures.join('; ')}` : ''}`);
  }

  return <dialog ref={dialog} className="groups-dialog export-dialog" onCancel={e => { e.preventDefault(); if (progress) cancelled.current = true; else onClose(); }} aria-labelledby="export-title">
    <h2 id="export-title">Export {photos.length} photo{photos.length === 1 ? '' : 's'}</h2>
    <ExportOptionsForm options={options} onChange={setOptions} />
    <label className="field inline"><span>Add to file names</span><input value={suffix} placeholder="e.g. -web" maxLength={40} onChange={e => setSuffix(e.target.value.replace(/[^\w .()-]/g, ''))} /></label>
    {progress && <div role="status" className="export-progress">
      <progress max={photos.length} value={progress.done} />
      <p className="muted">{progress.done + 1} of {photos.length} · {progress.status}</p>
    </div>}
    {result && <p role="status" className="export-status">{result}</p>}
    <div className="row dialog-actions">
      <span className="spacer" />
      {progress ? <button onClick={() => { cancelled.current = true; }}>Cancel export</button> : <button onClick={onClose}>{result ? 'Done' : 'Cancel'}</button>}
      {!result && <button className="primary" disabled={!!progress} onClick={() => void run()}>Choose folder & export</button>}
    </div>
  </dialog>;
}
