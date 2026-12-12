import { useCallback, useEffect, useState } from 'react';
import { CropOverlay } from '../components/develop/CropOverlay';
import { DevelopCanvas } from '../components/develop/DevelopCanvas';
import { HistogramView } from '../components/develop/HistogramView';
import { HistoryPanel } from '../components/develop/HistoryPanel';
import { Slider } from '../components/develop/Slider';
import { exportJpeg } from '../develop/exportImage';
import type { Histogram } from '../develop/renderer';
import { DEFAULT_CROP, describeChange, formatValue, PANELS, type BasicSettings, type EditSettings } from '../develop/settings';
import { loadSource, type DevelopSource } from '../develop/source';
import { useEdit } from '../develop/useEdit';
import type { Photo } from '../types/api';

const SIZES: { label: string; value: number | null }[] = [
  { label: 'Full size', value: null }, { label: 'Long edge 4096 px', value: 4096 }, { label: 'Long edge 2048 px', value: 2048 },
];

export function DevelopPage({ photo, onBack }: { photo: Photo; onBack: () => void }) {
  const { edits, edit, draft, setDraft, history, error, commit, undo, redo, goTo, select, duplicate } = useEdit(photo.id);
  const [source, setSource] = useState<DevelopSource | null>(null);
  const [histogram, setHistogram] = useState<Histogram | null>(null);
  const [before, setBefore] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [problem, setProblem] = useState('');
  const [exportSize, setExportSize] = useState<number | null>(null);
  const [quality, setQuality] = useState(0.92);
  const [exportStatus, setExportStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  const onError = useCallback((message: string) => setProblem(message), []);

  useEffect(() => {
    const abort = new AbortController();
    loadSource(photo.id, 'proxy', abort.signal).then(setSource)
      .catch(e => { if (!abort.signal.aborted) setProblem(e instanceof Error ? e.message : 'Could not load the photo.'); });
    return () => abort.abort();
  }, [photo.id]);

  const save = useCallback((next: EditSettings, label?: string) => {
    if (!edit) return;
    // Label from the change the user just made, not from the last saved state (saves may be queued).
    if (JSON.stringify(edit.settings) !== JSON.stringify(next)) void commit(next, label ?? describeChange(edit.settings, next));
  }, [edit, commit]);
  const setBasic = (key: keyof BasicSettings, value: number) => setDraft(current => ({ ...current, basic: { ...current.basic, [key]: value } }));

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()); }
      else if (event.key === '\\') { event.preventDefault(); setBefore(value => !value); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  async function runExport() {
    setExporting(true); setExportStatus('');
    try {
      const bytes = await exportJpeg(photo.id, draft, { quality, longEdge: exportSize }, setExportStatus);
      const stem = photo.filename.replace(/\.[^.]+$/, '');
      const saved = await window.shotcheck.exportImage(bytes, `${stem}-edited.jpg`);
      setExportStatus(saved ? `Exported to ${saved}` : 'Export cancelled.');
    } catch (e) { setExportStatus(e instanceof Error ? e.message : 'Export failed.'); }
    finally { setExporting(false); }
  }

  return <div className="develop">
    <div className="develop-toolbar">
      <button onClick={onBack}>← Library</button>
      <strong className="develop-title" title={photo.original_path}>{photo.filename}</strong>
      {edits.length > 0 && <select aria-label="Edit version" value={edit?.id ?? ''} onChange={e => void select(e.target.value)}>
        {edits.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>}
      <button onClick={() => void duplicate()} disabled={!edit} title="Duplicate this edit to try a different look">+ Virtual copy</button>
      <span className="spacer" />
      <button onClick={() => void undo()} disabled={!edit?.can_undo} title="Undo (⌘Z)">Undo</button>
      <button onClick={() => void redo()} disabled={!edit?.can_redo} title="Redo (⇧⌘Z)">Redo</button>
      <button aria-pressed={before} onClick={() => setBefore(value => !value)} title="Before / after (\)">{before ? 'Showing before' : 'Before / after'}</button>
    </div>
    {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
    <div className="develop-body">
      <DevelopCanvas source={source} settings={draft} before={before} cropMode={cropMode} onHistogram={setHistogram} onError={onError}>
        {cropMode && <CropOverlay crop={draft.crop} onChange={crop => setDraft(d => ({ ...d, crop }))} onCommit={crop => save({ ...draft, crop }, 'Crop')} />}
      </DevelopCanvas>
      <aside className="develop-panel" aria-label="Adjustments">
        <HistogramView histogram={histogram} />
        <section>
          <div className="panel-heading"><h3>Crop &amp; straighten</h3>
            <button aria-pressed={cropMode} onClick={() => setCropMode(value => !value)}>{cropMode ? 'Done' : 'Crop'}</button></div>
          <div className="slider" onDoubleClick={() => { const next = { ...draft, crop: { ...draft.crop, angle: 0 } }; setDraft(next); save(next); }}>
            <label htmlFor="slider-angle">Straighten</label><output htmlFor="slider-angle">{draft.crop.angle.toFixed(1)}°</output>
            <input id="slider-angle" type="range" min={-45} max={45} step={0.1} value={draft.crop.angle}
              onChange={e => setDraft(d => ({ ...d, crop: { ...d.crop, angle: Number(e.target.value) } }))}
              onPointerUp={() => save(draft, `Straighten ${draft.crop.angle.toFixed(1)}°`)} onKeyUp={() => save(draft, `Straighten ${draft.crop.angle.toFixed(1)}°`)} />
          </div>
          <button className="link-button" onClick={() => { const next = { ...draft, crop: DEFAULT_CROP }; setDraft(next); save(next); }}
            disabled={JSON.stringify(draft.crop) === JSON.stringify(DEFAULT_CROP)}>Reset crop</button>
        </section>
        {PANELS.map(panel => <section key={panel.title}>
          <h3>{panel.title}</h3>
          {panel.sliders.map(spec => <Slider key={spec.key} spec={spec} value={draft.basic[spec.key]}
            onInput={value => setBasic(spec.key, value)}
            onCommit={value => save({ ...draft, basic: { ...draft.basic, [spec.key]: value } }, `${spec.label} ${formatValue(spec, value)}`)} />)}
        </section>)}
        <section>
          <h3>Export</h3>
          <div className="export-options">
            <select aria-label="Export size" value={exportSize ?? ''} onChange={e => setExportSize(e.target.value ? Number(e.target.value) : null)}>
              {SIZES.map(size => <option key={size.label} value={size.value ?? ''}>{size.label}</option>)}
            </select>
            <select aria-label="JPEG quality" value={quality} onChange={e => setQuality(Number(e.target.value))}>
              <option value={0.92}>High quality</option><option value={0.8}>Medium quality</option>
            </select>
          </div>
          <button className="primary" onClick={() => void runExport()} disabled={exporting || !edit}>{exporting ? 'Exporting…' : 'Export JPEG'}</button>
          {exportStatus && <p className="muted export-status" role="status">{exportStatus}</p>}
        </section>
        <section>
          <h3>History</h3>
          {edit && <HistoryPanel entries={history} current={edit.revision} onSelect={revision => void goTo(revision)} />}
        </section>
      </aside>
    </div>
  </div>;
}
