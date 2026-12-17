import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ColorGrading } from '../components/develop/ColorGrading';
import { ColorMixer } from '../components/develop/ColorMixer';
import { CropOverlay, fitAspect } from '../components/develop/CropOverlay';
import { DevelopCanvas, type Tool, type Zoom } from '../components/develop/DevelopCanvas';
import { Filmstrip } from '../components/develop/Filmstrip';
import { GroupsDialog } from '../components/develop/GroupsDialog';
import { HistogramView } from '../components/develop/HistogramView';
import { HistoryPanel } from '../components/develop/HistoryPanel';
import { MaskOverlay, type BrushOptions, type Creation, type ObjectPrompt } from '../components/develop/MaskOverlay';
import { MasksPanel, type AiSelection } from '../components/develop/MasksPanel';
import { RemovePanel, type RemovalSession } from '../components/develop/RemovePanel';
import { CommandBar } from '../components/develop/CommandBar';
import { parseCommand } from '../develop/commands';
import { applyProposal, prepare, type Step } from '../develop/commandPlan';
import { addRetouch, emptySelection, generateRemoval, newRetouchId, REMOVAL_ID, removalName, updateRetouch } from '../develop/removal';
import { Panel } from '../components/develop/Panel';
import { PresetsPanel } from '../components/develop/PresetsPanel';
import { Slider } from '../components/develop/Slider';
import { ToneCurveEditor } from '../components/develop/ToneCurveEditor';
import { autoTone } from '../develop/auto';
import { settingsClipboard } from '../develop/clipboard';
import { neutralise } from '../develop/color';
import { DEFAULT_EXPORT, EXTENSIONS, exportPhoto, type ExportOptions } from '../develop/exportImage';
import { ExportOptionsForm } from '../components/ExportOptionsForm';
import { renderRendition, uploadRendition } from '../develop/rendition';
import { catalogEvents, setCulling, type CullingPatch } from '../services/catalog';
import { CullingControls } from '../components/Culling';
import { sourceCoordinate } from '../develop/geometry';
import { addComponent, addLayer, duplicateLayer, newLayerId, removeComponent, removeLayer, type ComponentMode, type MaskTool } from '../develop/maskEdit';
import { applyPreset, BUILT_IN_PRESETS, pickGroups, type Preset, type SettingsGroup } from '../develop/presets';
import type { DevelopRenderer, Histogram } from '../develop/renderer';
import {
  component, constrainCrop, DEFAULT_COLOR_GRADING, DEFAULT_COLOR_MIXER, DEFAULT_CROP, DEFAULT_DETAIL, DEFAULT_EFFECTS, DEFAULT_SETTINGS,
  CHROMATIC, DEFAULT_LENS, DEFAULT_TRANSFORM, formatValue, GRAIN, LENS, NOISE, PRESENCE, PROFILES, TRANSFORM, type Profile, readSlider, SHARPENING, TONE, VIGNETTE, WHITE_BALANCE, writeSlider,
  type EditSettings, type SliderSpec,
} from '../develop/settings';
import { loadSource, type DevelopSource } from '../develop/source';
import { useEdit } from '../develop/useEdit';
import { request } from '../services/api';
import type { Photo } from '../types/api';

const ASPECTS: { label: string; value: string }[] = [
  { label: 'Free', value: 'free' }, { label: 'Original', value: 'original' }, { label: '1 : 1', value: '1' }, { label: '4 : 5', value: '0.8' },
  { label: '5 : 7', value: '0.7142857' }, { label: '2 : 3', value: '0.6666667' }, { label: '3 : 4', value: '0.75' }, { label: '9 : 16', value: '0.5625' },
];
const ZOOMS: { label: string; value: string }[] = [{ label: 'Fit', value: 'fit' }, { label: '50%', value: '0.5' }, { label: '100%', value: '1' }, { label: '200%', value: '2' }, { label: '400%', value: '4' }];
interface Selection { asset: string; coverage: number; labels: string[] }
interface UserPreset { id: string; name: string; groups: SettingsGroup[]; settings: EditSettings }

export function DevelopPage({ photo, photos, onNavigate, onBack }: { photo: Photo; photos: Photo[]; onNavigate: (photo: Photo) => void; onBack: () => void }) {
  const { edits, edit, draft, draftRef, setDraft, history, error, commit, undo, redo, goTo, select, duplicate, importXmp, flush } = useEdit(photo.id);
  const [proxy, setProxy] = useState<DevelopSource | null>(null);
  const [full, setFull] = useState<DevelopSource | null>(null);
  const loadingFull = useRef(false);
  const [status, setStatus] = useState('');
  const [histogram, setHistogram] = useState<Histogram | null>(null);
  const renderer = useRef<DevelopRenderer | null>(null);
  const [compare, setCompare] = useState<'off' | 'toggle' | 'split'>('off');
  const [cropMode, setCropMode] = useState(false);
  const [aspect, setAspect] = useState('free');
  const [clipWarning, setClipWarning] = useState(false);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [tool, setTool] = useState<Tool>('hand');
  const [hoverPreset, setHoverPreset] = useState<Preset | null>(null);
  const [userPresets, setUserPresets] = useState<UserPreset[]>([]);
  const [dialog, setDialog] = useState<null | 'copy' | 'save-preset'>(null);
  const [clipboard, setClipboard] = useState(settingsClipboard.get());
  const [problem, setProblem] = useState('');
  const [exportOptions, setExportOptions] = useState<ExportOptions>(DEFAULT_EXPORT);
  const [exportStatus, setExportStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  // Masking: the selected layer / component, the active creation tool, and brush settings.
  const [maskLayer, setMaskLayer] = useState<string | null>(null);
  const [maskComponent, setMaskComponent] = useState<number | null>(null);
  const [creation, setCreation] = useState<Creation | null>(null);
  const [brush, setBrush] = useState<BrushOptions>({ size: 0.03, feather: 50, flow: 100, erase: false });
  const [maskOverlay, setMaskOverlay] = useState(false);
  const [maskInteracting, setMaskInteracting] = useState(false);
  const [maskWorking, setMaskWorking] = useState('');
  const [aiStatus, setAiStatus] = useState<{ segment: boolean; describe: boolean; remove: boolean } | null>(null);
  useEffect(() => { request<{ segment: boolean; describe: boolean; remove: boolean }>('/api/masks/status').then(setAiStatus).catch(() => {}); }, []);
  // AI removal: the selection being prepared (shown in red), its canvas tool, and progress.
  const [removal, setRemoval] = useState<RemovalSession | null>(null);
  const removalRef = useRef(removal);
  removalRef.current = removal;
  const [removalTool, setRemovalTool] = useState<MaskTool | null>(null);
  const [removeWorking, setRemoveWorking] = useState('');
  // Natural-language edits: a proposal previewed on the photo until applied or cancelled (I4).
  const [proposal, setProposal] = useState<{ text: string; steps: Step[] } | null>(null);
  const [proposalWorking, setProposalWorking] = useState('');
  const [proposalMask, setProposalMask] = useState(true);
  const commandInput = useRef<HTMLInputElement>(null);
  // XMP sidecar beside the original (for other raw editors).
  const [sidecar, setSidecar] = useState<{ name: string; exists: boolean; ours: boolean } | null>(null);
  const loadSidecar = useCallback(() => { request<{ name: string; exists: boolean; ours: boolean }>(`/api/photos/${photo.id}/xmp`).then(setSidecar).catch(() => setSidecar(null)); }, [photo.id]);
  useEffect(loadSidecar, [loadSidecar]);
  async function writeXmp() {
    const saved = await flush(); // the sidecar is written from the saved edit
    if (!saved) return;
    try {
      const result = await request<{ name: string }>(`/api/edits/${saved.id}/xmp`, { method: 'POST' });
      setStatus(`Wrote ${result.name} beside the original.`); loadSidecar();
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Could not write the XMP sidecar.'); }
  }
  const onError = useCallback((message: string) => setProblem(message), []);
  const onRenderer = useCallback((r: DevelopRenderer | null) => { renderer.current = r; }, []);
  useEffect(() => settingsClipboard.subscribe(() => setClipboard(settingsClipboard.get())), []);

  // Keep the Library thumbnail in step with the saved edit (rendered from the saved
  // settings, tagged with that revision), shortly after changes settle.
  const renditionTarget = edit && edit.revision > 0 ? `${edit.id}:${edit.revision}` : '';
  useEffect(() => {
    if (!edit || !renditionTarget || !proxy) return;
    const { id, revision, settings } = edit;
    const timer = setTimeout(() => {
      const r = renderer.current;
      if (!r?.source) return;
      renderRendition(r, settings).then(blobs => uploadRendition(id, revision, blobs)).then(() => catalogEvents.emit()).catch(() => {});
    }, 700);
    return () => clearTimeout(timer);
  }, [renditionTarget, proxy]);

  // Culling in Develop (same keys as the Library).
  const [culling, setCullingState] = useState({ rating: photo.rating ?? 0, flag: photo.flag ?? null, color_label: photo.color_label ?? null });
  const cull = useCallback((patch: CullingPatch) => {
    setCullingState(c => ({
      rating: patch.rating ?? c.rating,
      flag: patch.flag === undefined ? c.flag : patch.flag === 'none' ? null : patch.flag,
      color_label: patch.color_label === undefined ? c.color_label : patch.color_label === 'none' ? null : patch.color_label,
    }));
    void setCulling([photo.id], patch).then(() => catalogEvents.emit()).catch(e => setProblem(e instanceof Error ? e.message : 'Could not save.'));
  }, [photo.id]);

  useEffect(() => {
    const abort = new AbortController();
    loadSource(photo.id, 'proxy', abort.signal).then(setProxy)
      .catch(e => { if (!abort.signal.aborted) setProblem(e instanceof Error ? e.message : 'Could not load the photo.'); });
    return () => abort.abort();
  }, [photo.id]);
  const needFull = useCallback(() => {
    if (loadingFull.current || full) return;
    loadingFull.current = true;
    setStatus('Loading full resolution…');
    loadSource(photo.id, 'full').then(source => { setFull(source); setStatus(''); })
      .catch(e => setStatus(e instanceof Error ? e.message : 'Could not load full resolution.'));
  }, [photo.id, full]);
  const loadPresets = useCallback(() => {
    request<UserPreset[]>('/api/presets').then(setUserPresets).catch(() => {});
  }, []);
  useEffect(loadPresets, [loadPresets]);

  /** Save a change built from the latest draft (never from a stale render). */
  const save = useCallback((update: EditSettings | ((current: EditSettings) => EditSettings), label: string) => {
    if (!edit) return;
    void commit(update, label);
  }, [edit, commit]);

  const selectMask = useCallback((layer: string | null, index: number | null) => { setMaskLayer(layer); setMaskComponent(index); }, []);
  // Drop a stale selection (undo, reset, another version).
  useEffect(() => {
    const layer = draft.masks.find(l => l.id === maskLayer);
    if (maskLayer && !layer) selectMask(null, null);
    else if (layer && maskComponent !== null && maskComponent >= layer.components.length) setMaskComponent(null);
  }, [draft.masks, maskLayer, maskComponent, selectMask]);

  /** Put an AI selection into a new mask, or add / subtract it from the selected one. */
  async function aiSelect(kind: AiSelection | 'segment', target: 'new' | ComponentMode, body: object, label: string) {
    setCreation(null);
    setMaskWorking(kind === 'subject' ? 'Selecting subject…' : kind === 'sky' ? 'Selecting sky…' : kind === 'describe' ? `Finding “${label}”…` : 'Selecting object…');
    setProblem('');
    try {
      // The first selection loads the models, which can take a while.
      const result = await request<Selection>(`/api/photos/${photo.id}/masks/${kind}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
      const name = kind === 'subject' ? 'Subject' : kind === 'sky' ? 'Sky' : kind === 'describe' ? label : 'Object';
      const into = target !== 'new' && maskLayer && draftRef.current.masks.some(l => l.id === maskLayer) ? maskLayer : null;
      const c = component('bitmap', { asset: result.asset, label: kind === 'describe' ? `“${label}”` : name, mode: into ? target as ComponentMode : 'add' });
      if (into) {
        const index = draftRef.current.masks.find(l => l.id === into)!.components.length;
        save(d => addComponent(d, into, c), `${target === 'subtract' ? 'Subtract' : 'Add'} ${name.toLowerCase()}`);
        selectMask(into, index);
      } else {
        const id = newLayerId(draftRef.current.masks);
        save(d => addLayer(d, c, name).settings, `Mask: ${name}`);
        selectMask(id, null);
      }
      if (result.coverage < 0.001) setStatus('The selection is very small — try a box, or describe it differently.');
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Selection failed.'); }
    finally { setMaskWorking(''); }
  }
  function objectSelected(prompt: ObjectPrompt) {
    const target = creation?.mode ?? 'new';
    void aiSelect('segment', target, prompt, 'Object');
  }
  // ---- AI removal (retouch layers) ----
  const withSelection = (settings: EditSettings): EditSettings => removalRef.current
    ? { ...settings, masks: [{ ...emptySelection(), components: removalRef.current.components }, ...settings.masks] } : settings;
  function startRemoval() {
    setCreation(null); selectMask(null, null); setCropMode(false); setTool('hand');
    setRemoval({ components: [], mode: 'add', protect: true });
    setRemovalTool(aiStatus?.segment === false ? 'brush' : 'object');
  }
  function endRemoval() { setRemoval(null); setRemovalTool(null); }
  async function removalSelect(kind: 'segment' | 'describe', body: object, label: string) {
    setRemoveWorking(kind === 'describe' ? `Finding “${label}”…` : 'Selecting…');
    setProblem('');
    try {
      const result = await request<Selection>(`/api/photos/${photo.id}/masks/${kind}`, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(180000) });
      const c = component('bitmap', { asset: result.asset, label: kind === 'describe' ? `“${label}”` : 'Object', mode: removalRef.current?.mode ?? 'add' });
      setRemoval(r => r && { ...r, components: [...r.components, c].slice(-50) });
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Selection failed.'); }
    finally { setRemoveWorking(''); }
  }
  async function runRemoval() {
    const session = removalRef.current;
    if (!session) return;
    setRemovalTool(null); setProblem('');
    setRemoveWorking('Removing… the first removal loads the model.');
    try {
      const result = await generateRemoval(photo.id, session.components, { width: photo.width, height: photo.height }, session.protect, draftRef.current.retouch);
      const name = removalName(session.components);
      const id = newRetouchId(draftRef.current.retouch);
      save(d => addRetouch(d, { id, name, enabled: true, components: session.components, protect_subjects: session.protect, variants: result.variants, selected: 0, model: result.model }), name);
      endRemoval();
      setStatus(result.protected > 0 ? `Removed. People & animals next to it were protected (${(result.protected * 100).toFixed(1)}% of the photo).` : 'Removed. Try fills 2 and 3 in the Remove panel.');
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Removal failed.'); }
    finally { setRemoveWorking(''); }
  }
  async function rerunRemoval(id: string) {
    const layers = draftRef.current.retouch, index = layers.findIndex(l => l.id === id);
    if (index < 0) return;
    const layer = layers[index];
    setRemoveWorking(`Re-running ${layer.name}…`); setProblem('');
    try {
      const result = await generateRemoval(photo.id, layer.components, { width: photo.width, height: photo.height }, layer.protect_subjects, layers.slice(0, index));
      save(d => updateRetouch(d, id, l => ({ ...l, variants: result.variants, selected: 0, model: result.model })), `Re-run ${layer.name}`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Removal failed.'); }
    finally { setRemoveWorking(''); }
  }

  async function previewCommand(text: string) {
    const commands = parseCommand(text);
    if (!commands.length) return;
    setCreation(null); selectMask(null, null); endRemoval(); setCropMode(false); setProblem('');
    setProposalWorking('Reading your request…');
    try {
      const steps = await prepare(photo.id, commands, draftRef.current, { width: photo.width, height: photo.height }, setProposalWorking);
      setProposalMask(true);
      setProposal({ text, steps });
    } catch (e) { setProblem(e instanceof Error ? e.message : 'That edit could not be prepared.'); }
    finally { setProposalWorking(''); }
  }
  function applyCommand() {
    if (!proposal) return;
    const { steps, text } = proposal;
    const { maskIds } = applyProposal(draftRef.current, steps);
    save(d => applyProposal(d, steps).settings, `“${text}”`);
    setProposal(null);
    if (maskIds.length) selectMask(maskIds[maskIds.length - 1], null);
  }

  function startTool(tool: Creation['tool']) {
    if (removalRef.current) return;
    setTool('hand'); setCropMode(false);
    if (maskLayer) setCreation({ tool, mode: 'add' }); else setCreation({ tool, mode: 'new' });
  }

  const presets: Preset[] = useMemo(() => userPresets.map(p => ({ id: p.id, name: p.name, groups: p.groups, patch: pickGroups(p.settings, p.groups) })), [userPresets]);
  const proposed = proposal ? applyProposal(draft, proposal.steps) : null;
  const shown = proposed ? proposed.settings : hoverPreset ? applyPreset(draft, hoverPreset) : draft;
  const before = compare === 'off' ? null : { ...DEFAULT_SETTINGS, crop: draft.crop };
  const source = full ?? proxy;

  function slider(spec: SliderSpec) {
    return <Slider key={spec.key} id={`slider-${spec.key}`} label={spec.label} value={readSlider(draft, spec)} min={spec.min} max={spec.max}
      step={spec.step} precision={spec.precision} unit={spec.unit} gradient={spec.gradient} defaultValue={spec.defaultValue}
      onInput={v => setDraft(d => writeSlider(d, spec, v))}
      onCommit={v => save(d => writeSlider(d, spec, v), `${spec.label} ${formatValue(spec, v)}`)} />;
  }
  const changed = (group: keyof EditSettings, defaults: unknown) => JSON.stringify(draft[group]) !== JSON.stringify(defaults);
  const resetGroup = (group: keyof EditSettings, defaults: unknown, label: string) => save(d => ({ ...d, [group]: defaults }) as EditSettings, label);

  function pick(point: { x: number; y: number }) {
    const r = renderer.current;
    if (!r?.source) return;
    const { u, v } = sourceCoordinate(draftRef.current, point, r.source.width, r.source.height);
    const rgb = r.sampleSource(u, v);
    setTool('hand');
    if (!rgb) return;
    const wb = neutralise(rgb);
    save(d => ({ ...d, basic: { ...d.basic, ...wb } }), 'White balance (eyedropper)');
  }
  function auto() {
    if (!renderer.current?.source) return;
    const tone = autoTone(renderer.current, draftRef.current);
    save(d => ({ ...d, basic: { ...d.basic, ...tone } }), 'Auto tone');
  }
  function paste() {
    const copied = settingsClipboard.get();
    if (!copied) return;
    save(d => applyPreset(d, { groups: copied.groups, patch: pickGroups(copied.settings, copied.groups) }), 'Paste settings');
  }
  function setCrop(crop: EditSettings['crop'], label: string, commitNow = true) {
    const update = (d: EditSettings) => ({ ...d, crop: constrainCrop(crop, photo.width, photo.height) });
    if (commitNow) save(update, label); else setDraft(update);
  }
  const aspectValue = aspect === 'free' ? null : aspect === 'original'
    ? (draft.crop.rotation % 180 ? photo.height / photo.width : photo.width / photo.height) : Number(aspect);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (target instanceof HTMLInputElement && target.type !== 'range' || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      if (document.querySelector('dialog[open]')) return;
      const command = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
      const inRange = target instanceof HTMLInputElement && target.type === 'range';
      if (command && key === 'z') { event.preventDefault(); void (event.shiftKey ? redo() : undo()); return; }
      if (command && event.shiftKey && key === 'c') { event.preventDefault(); setDialog('copy'); return; }
      if (command && event.shiftKey && key === 'v') { event.preventDefault(); paste(); return; }
      if (command) return;
      if (event.key === 'Escape' && proposal) { setProposal(null); return; }
      if (event.key === '/' && !proposal) { event.preventDefault(); commandInput.current?.focus(); return; }
      if (proposal) return; // reviewing a proposal: other shortcuts would change what is being previewed
      if (event.key === 'Escape' && removal) { if (removalTool) setRemovalTool(null); else endRemoval(); return; }
      if (key === 'q' && !removal && aiStatus?.remove) { startRemoval(); return; }
      if (removal && removalTool === 'brush' && (event.key === '[' || event.key === ']')) {
        setBrush(b => ({ ...b, size: Math.min(0.5, Math.max(0.001, b.size * (event.key === ']' ? 1.15 : 1 / 1.15))) })); return;
      }
      if (event.key === 'Escape' && (creation || maskLayer)) { if (creation) setCreation(null); else selectMask(null, null); return; }
      if (key === 'o' && maskLayer) { setMaskOverlay(v => !v); return; }
      if (key === 'k') { startTool('brush'); return; }
      if (key === 'm') { startTool(event.shiftKey ? 'radial' : 'linear'); return; }
      if (creation?.tool === 'brush' && (event.key === '[' || event.key === ']')) {
        setBrush(b => ({ ...b, size: Math.min(0.5, Math.max(0.001, b.size * (event.key === ']' ? 1.15 : 1 / 1.15))) })); return;
      }
      if (event.key === '\\') { event.preventDefault(); setCompare(c => c === 'toggle' ? 'off' : 'toggle'); }
      else if (key === 'y') setCompare(c => c === 'split' ? 'off' : 'split');
      else if (key === 'j') setClipWarning(v => !v);
      else if (key === 'z') setZoom(z => z === 'fit' ? 1 : 'fit');
      else if (key === 'r') { setCreation(null); setCropMode(v => !v); }
      else if (key === 'w') setTool(t => t === 'eyedropper' ? 'hand' : 'eyedropper');
      else if (event.key === 'Escape') { setCropMode(false); setTool('hand'); }
      else if (!inRange && ['0', '1', '2', '3', '4', '5'].includes(event.key)) cull({ rating: Number(event.key) });
      else if (!inRange && key === 'p') cull({ flag: 'pick' });
      else if (!inRange && key === 'x') cull({ flag: 'reject' });
      else if (!inRange && key === 'u') cull({ flag: 'none' });
      else if (!inRange && ['6', '7', '8', '9'].includes(event.key)) {
        const label = (['red', 'yellow', 'green', 'blue'] as const)[Number(event.key) - 6];
        cull({ color_label: culling.color_label === label ? 'none' : label });
      }
      else if (!inRange && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        const index = photos.findIndex(p => p.id === photo.id);
        const next = photos[index + (event.key === 'ArrowRight' ? 1 : -1)];
        if (next) { event.preventDefault(); onNavigate(next); }
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  async function runExport() {
    setExporting(true); setExportStatus('');
    try {
      // Own offscreen GPU context: the on-screen preview keeps its texture and keeps drawing.
      const session = await exportPhoto(photo.id, draftRef.current, exportOptions, setExportStatus, undefined, full ?? undefined);
      const stem = photo.filename.replace(/\.[^.]+$/, '');
      setExportStatus('Saving…');
      const saved = await window.shotcheck.saveExport(session, `${stem}-edited.${EXTENSIONS[exportOptions.format]}`);
      setExportStatus(saved ? `Exported to ${saved}` : 'Export cancelled.');
    } catch (e) { setExportStatus(e instanceof Error ? e.message : 'Export failed.'); }
    finally { setExporting(false); }
  }

  return <div className="develop">
    <div className="develop-toolbar">
      <button onClick={onBack}>← Library</button>
      <strong className="develop-title" title={photo.original_path}>{photo.filename}</strong>
      <select aria-label="Zoom" value={String(zoom)} onChange={e => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))}>
        {ZOOMS.map(z => <option key={z.value} value={z.value}>{z.label}</option>)}
        {zoom !== 'fit' && !ZOOMS.some(z => z.value === String(zoom)) && <option value={String(zoom)}>{Math.round(zoom * 100)}%</option>}
      </select>
      <div className="segmented compact" role="group" aria-label="Compare">
        <button aria-pressed={compare === 'toggle'} onClick={() => setCompare(c => c === 'toggle' ? 'off' : 'toggle')} title="Show before (\)">Before</button>
        <button aria-pressed={compare === 'split'} onClick={() => setCompare(c => c === 'split' ? 'off' : 'split')} title="Before | after (Y)">Split</button>
      </div>
      <button aria-pressed={clipWarning} onClick={() => setClipWarning(v => !v)} title="Show clipped highlights (red) and shadows (blue) (J)">Clipping</button>
      <CullingControls rating={culling.rating} flag={culling.flag} label={culling.color_label}
        onRating={rating => cull({ rating })} onFlag={flag => cull({ flag })} onLabel={color_label => cull({ color_label })} />
      <span className="spacer" />
      {status && <span className="muted toolbar-status" role="status">{status}</span>}
      <button onClick={() => setDialog('copy')} title="Copy settings (⇧⌘C)">Copy</button>
      <button onClick={paste} disabled={!clipboard} title="Paste settings (⇧⌘V)">Paste</button>
      <button onClick={() => void undo()} disabled={!edit?.can_undo} title="Undo (⌘Z)">Undo</button>
      <button onClick={() => void redo()} disabled={!edit?.can_redo} title="Redo (⇧⌘Z)">Redo</button>
      <button onClick={() => save({ ...DEFAULT_SETTINGS }, 'Reset all')} title="Reset every setting">Reset all</button>
    </div>
    {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
    <div className="develop-body three">
      <aside className="develop-left" aria-label="Versions, presets, and history">
        <section className="dev-panel open">
          <div className="dev-panel-head"><span className="dev-panel-title">Versions</span></div>
          <div className="dev-panel-body versions">
            {edits.length > 0 && <select aria-label="Edit version" value={edit?.id ?? ''} onChange={e => void select(e.target.value)}>
              {edits.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>}
            <button onClick={() => void duplicate()} disabled={!edit} title="Duplicate this edit to try a different look">+ Virtual copy</button>
            <div className="xmp-buttons">
              <button onClick={() => void writeXmp()} disabled={!edit || (sidecar?.exists && !sidecar.ours)}
                title={sidecar?.exists && !sidecar.ours ? `${sidecar.name} was written by another app; ShotCheck will not overwrite it` : 'Save this edit as an XMP sidecar beside the original, for other raw editors'}>Write XMP</button>
              <button onClick={() => void importXmp().then(() => setStatus(`Imported ${sidecar?.name} as a new version.`))} disabled={!sidecar?.exists}
                title={sidecar?.exists ? `Read ${sidecar.name} into a new version` : 'No XMP sidecar beside this photo'}>Import XMP</button>
            </div>
          </div>
        </section>
        <Panel title="Presets">
          <PresetsPanel builtIn={BUILT_IN_PRESETS} user={presets} onHover={setHoverPreset}
            onApply={preset => { setHoverPreset(null); save(d => applyPreset(d, preset), `Preset: ${preset.name}`); }}
            onSave={() => setDialog('save-preset')}
            onDelete={preset => { void request(`/api/presets/${preset.id}`, { method: 'DELETE' }).then(loadPresets); }} />
        </Panel>
        <Panel title="History">
          {edit && <HistoryPanel entries={history} current={edit.revision} onSelect={revision => void goTo(revision)} />}
        </Panel>
      </aside>
      <div className="develop-centre">
        <CommandBar ref={commandInput} working={proposalWorking} proposal={proposal} showMask={proposalMask} disabled={!edit}
          onSubmit={text => void previewCommand(text)} onApply={applyCommand} onCancel={() => setProposal(null)} onShowMask={setProposalMask} />
        <DevelopCanvas source={source} fullSize={{ width: photo.width, height: photo.height }} settings={withSelection(shown)} before={before} split={compare === 'split'}
          cropMode={cropMode} clipWarning={clipWarning} zoom={zoom} tool={tool} onZoom={setZoom} onNeedFullResolution={needFull} busy={exporting}
          onPick={pick} onRenderer={onRenderer} onHistogram={setHistogram} onError={onError}
          showMask={proposed ? (proposalMask ? proposed.maskIds[0] ?? null : null) : removal ? REMOVAL_ID : maskLayer && (maskOverlay || maskInteracting) ? maskLayer : null} maskInteractive={maskInteracting}>
          {view => proposal ? null : cropMode
            ? <CropOverlay crop={draft.crop} aspect={aspectValue} source={{ width: photo.width, height: photo.height }}
                onChange={crop => setDraft(d => ({ ...d, crop }))} onCommit={crop => save(d => ({ ...d, crop }), 'Crop')} />
            : removal && compare === 'off' ? <MaskOverlay view={view} fullSize={{ width: photo.width, height: photo.height }}
                settings={withSelection(draft)} latest={() => withSelection(draftRef.current)} layerId={REMOVAL_ID}
                componentIndex={removal.components.length && removal.components[removal.components.length - 1].kind === 'brush' ? removal.components.length - 1 : null}
                creation={removalTool ? { tool: removalTool, mode: removal.mode } : null} brush={brush}
                onLive={next => { const selection = next.masks.find(m => m.id === REMOVAL_ID); if (selection) setRemoval(r => r && { ...r, components: selection.components }); }}
                onCommit={() => {}} onPlaced={() => {}}
                onObject={prompt => void removalSelect('segment', prompt, 'Object')} onInteracting={setMaskInteracting} onBrushSize={size => setBrush(b => ({ ...b, size }))} />
            : compare === 'off' && !hoverPreset && (creation || maskLayer) ? <MaskOverlay view={view} fullSize={{ width: photo.width, height: photo.height }}
                settings={draft} latest={() => draftRef.current} layerId={maskLayer} componentIndex={maskComponent} creation={creation} brush={brush}
                onLive={next => setDraft(() => next)} onCommit={label => save(d => d, label)}
                onPlaced={(layer, index) => {
                  selectMask(layer, index);
                  setCreation(c => c && (c.tool === 'brush' ? { ...c, mode: c.mode === 'new' ? 'add' : c.mode } : null));
                }}
                onObject={objectSelected} onInteracting={setMaskInteracting} onBrushSize={size => setBrush(b => ({ ...b, size }))} />
            : null}
        </DevelopCanvas>
        <Filmstrip photos={photos} current={photo.id} onSelect={onNavigate} />
      </div>
      <aside className="develop-panel" aria-label="Adjustments">
        <HistogramView histogram={histogram} />
        <Panel title={`Remove${draft.retouch.length ? ` (${draft.retouch.length})` : ''}`} onReset={() => { endRemoval(); resetGroup('retouch', [], 'Delete all removals'); }} canReset={draft.retouch.length > 0}>
          <RemovePanel layers={draft.retouch} session={removal} tool={removalTool} working={removeWorking} available={aiStatus}
            onStart={startRemoval} onCancel={endRemoval} onRemove={() => void runRemoval()} onTool={setRemovalTool}
            onSession={setRemoval} onDescribe={text => void removalSelect('describe', { text }, text)}
            onToggle={(id, enabled) => save(d => updateRetouch(d, id, l => ({ ...l, enabled })), `${enabled ? 'Show' : 'Hide'} removal`)}
            onVariant={(id, index) => save(d => updateRetouch(d, id, l => ({ ...l, selected: index })), `Removal fill ${index + 1}`)}
            onRerun={id => void rerunRemoval(id)}
            onDelete={id => save(d => ({ ...d, retouch: d.retouch.filter(l => l.id !== id) }), 'Delete removal')} />
        </Panel>
        <Panel title={`Masks${draft.masks.length ? ` (${draft.masks.length})` : ''}`} onReset={() => { setCreation(null); selectMask(null, null); resetGroup('masks', [], 'Delete all masks'); }} canReset={draft.masks.length > 0}>
          <MasksPanel settings={draft} layerId={maskLayer} componentIndex={maskComponent} creation={creation} brush={brush} overlay={maskOverlay}
            working={maskWorking} aiAvailable={aiStatus ? aiStatus.describe : null}
            onSelect={selectMask} onCreation={c => { if (c) { setTool('hand'); setCropMode(false); } setCreation(c); }} onBrush={setBrush} onOverlay={setMaskOverlay}
            onAi={(kind, target, text) => void aiSelect(kind, target, kind === 'describe' ? { text } : {}, text ?? kind)}
            onLive={update => setDraft(update)} onCommit={(update, label) => save(update, label)}
            onRemoveLayer={id => { selectMask(null, null); setCreation(null); save(d => removeLayer(d, id), 'Delete mask'); }}
            onDuplicateLayer={id => { const { id: copy } = duplicateLayer(draftRef.current, id); if (copy) { save(d => duplicateLayer(d, id).settings, 'Duplicate mask'); selectMask(copy, null); } }}
            onRemoveComponent={(id, index) => {
              const layer = draftRef.current.masks.find(l => l.id === id);
              setMaskComponent(null);
              if (layer && layer.components.length <= 1) { selectMask(null, null); save(d => removeLayer(d, id), 'Delete mask'); }
              else save(d => removeComponent(d, id, index), 'Remove from mask');
            }} />
        </Panel>
        <Panel title="Basic" onReset={() => save(d => ({ ...d, basic: { ...DEFAULT_SETTINGS.basic } }), 'Reset basic')}
          canReset={JSON.stringify(draft.basic) !== JSON.stringify(DEFAULT_SETTINGS.basic)}
          actions={<button className="panel-action" onClick={auto} title="Set tone automatically">Auto</button>}>
          <label className="field inline profile-field"><span>Profile</span>
            <select value={draft.profile} onChange={e => { const profile = e.target.value as Profile; save(d => ({ ...d, profile }), `Profile: ${PROFILES.find(p => p.value === profile)!.label}`); }}
              title={PROFILES.find(p => p.value === draft.profile)?.hint}>
              {PROFILES.map(p => <option key={p.value} value={p.value} title={p.hint}>{p.label}</option>)}
            </select>
          </label>
          <div className="sub-head"><span>White balance</span>
            <button className={tool === 'eyedropper' ? 'tool active' : 'tool'} aria-pressed={tool === 'eyedropper'} onClick={() => setTool(t => t === 'eyedropper' ? 'hand' : 'eyedropper')}
              title="Click something that should be neutral grey (W)">Eyedropper</button></div>
          {WHITE_BALANCE.map(slider)}
          <div className="sub-head"><span>Tone</span></div>
          {TONE.map(slider)}
          <div className="sub-head"><span>Presence</span></div>
          {PRESENCE.map(slider)}
        </Panel>
        <Panel title="Tone curve" defaultOpen={false} onReset={() => resetGroup('tone_curve', DEFAULT_SETTINGS.tone_curve, 'Reset tone curve')} canReset={changed('tone_curve', DEFAULT_SETTINGS.tone_curve)}>
          <ToneCurveEditor curve={draft.tone_curve} histogram={histogram} onChange={tone_curve => setDraft(d => ({ ...d, tone_curve }))}
            onCommit={(tone_curve, label) => save(d => ({ ...d, tone_curve }), label)} />
        </Panel>
        <Panel title="Colour mixer" defaultOpen={false} onReset={() => resetGroup('color_mixer', DEFAULT_COLOR_MIXER, 'Reset colour mixer')} canReset={changed('color_mixer', DEFAULT_COLOR_MIXER)}>
          <ColorMixer mixer={draft.color_mixer} onChange={color_mixer => setDraft(d => ({ ...d, color_mixer }))}
            onCommit={(color_mixer, label) => save(d => ({ ...d, color_mixer }), label)} />
        </Panel>
        <Panel title="Colour grading" defaultOpen={false} onReset={() => resetGroup('color_grading', DEFAULT_COLOR_GRADING, 'Reset colour grading')} canReset={changed('color_grading', DEFAULT_COLOR_GRADING)}>
          <ColorGrading grading={draft.color_grading} onChange={color_grading => setDraft(d => ({ ...d, color_grading }))}
            onCommit={(color_grading, label) => save(d => ({ ...d, color_grading }), label)} />
        </Panel>
        <Panel title="Detail" defaultOpen={false} onReset={() => resetGroup('detail', DEFAULT_DETAIL, 'Reset detail')} canReset={changed('detail', DEFAULT_DETAIL)}>
          {zoom === 'fit' && <p className="muted hint">Zoom to 100% (Z) to judge sharpening and noise reduction.</p>}
          {SHARPENING.map(slider)}
          <div className="sub-head"><span>Noise reduction</span></div>
          {NOISE.map(slider)}
        </Panel>
        <Panel title="Effects" defaultOpen={false} onReset={() => resetGroup('effects', DEFAULT_EFFECTS, 'Reset effects')} canReset={changed('effects', DEFAULT_EFFECTS)}>
          <div className="sub-head"><span>Post-crop vignette</span></div>
          {VIGNETTE.map(slider)}
          <div className="sub-head"><span>Grain</span></div>
          {GRAIN.map(slider)}
        </Panel>
        <Panel title="Crop & geometry" defaultOpen={false} onReset={() => { setCropMode(false); resetGroup('crop', DEFAULT_CROP, 'Reset crop'); }} canReset={changed('crop', DEFAULT_CROP)}
          actions={<button className={cropMode ? 'panel-action active' : 'panel-action'} aria-pressed={cropMode} onClick={() => setCropMode(v => !v)} title="Crop (R)">{cropMode ? 'Done' : 'Crop'}</button>}>
          <label className="field inline"><span>Aspect</span>
            <select value={aspect} onChange={e => {
              setAspect(e.target.value);
              const value = e.target.value === 'free' ? null : e.target.value === 'original' ? (draft.crop.rotation % 180 ? photo.height / photo.width : photo.width / photo.height) : Number(e.target.value);
              if (value) { const frame = draft.crop.rotation % 180 ? { width: photo.height, height: photo.width } : { width: photo.width, height: photo.height }; setCrop(fitAspect(draft.crop, value, frame), 'Crop aspect'); setCropMode(true); }
            }}>{ASPECTS.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}</select>
            {aspectValue && aspectValue !== 1 && <button className="tool" onClick={() => setAspect(String(1 / aspectValue))} title="Swap portrait / landscape">⇄</button>}
          </label>
          <div className="geometry-buttons">
            <button onClick={() => setCrop({ ...DEFAULT_CROP, rotation: ((draft.crop.rotation + 270) % 360) as 0, flip_horizontal: draft.crop.flip_horizontal }, `Rotate ${(draft.crop.rotation + 270) % 360}°`)} title="Rotate left">⟲ Rotate left</button>
            <button onClick={() => setCrop({ ...DEFAULT_CROP, rotation: ((draft.crop.rotation + 90) % 360) as 0, flip_horizontal: draft.crop.flip_horizontal }, `Rotate ${(draft.crop.rotation + 90) % 360}°`)} title="Rotate right">⟳ Rotate right</button>
            <button aria-pressed={draft.crop.flip_horizontal} onClick={() => setCrop({ ...draft.crop, flip_horizontal: !draft.crop.flip_horizontal }, 'Flip horizontal')}>⇋ Flip</button>
          </div>
          <Slider id="slider-angle" label="Straighten" value={draft.crop.angle} min={-45} max={45} step={0.1} precision={1} unit="°"
            onInput={v => setCrop({ ...draft.crop, angle: v }, '', false)} onCommit={v => setCrop({ ...draft.crop, angle: v }, `Straighten ${v.toFixed(1)}°`)} />
        </Panel>
        <Panel title="Lens & transform" defaultOpen={false}
          onReset={() => save(d => ({ ...d, lens: { ...DEFAULT_LENS }, transform: { ...DEFAULT_TRANSFORM } }), 'Reset lens & transform')}
          canReset={changed('lens', DEFAULT_LENS) || changed('transform', DEFAULT_TRANSFORM)}>
          <div className="sub-head"><span>Lens corrections</span></div>
          {LENS.map(slider)}
          <div className="sub-head"><span>Chromatic aberration</span></div>
          {CHROMATIC.map(slider)}
          <div className="sub-head"><span>Transform</span></div>
          {TRANSFORM.map(slider)}
          <p className="muted hint">Masks and removals stay attached to the photo. Use Scale to fill any empty edges.</p>
        </Panel>
        <Panel title="Export">
          <ExportOptionsForm options={exportOptions} onChange={setExportOptions} />
          <button className="primary" onClick={() => void runExport()} disabled={exporting || !edit}>{exporting ? 'Exporting…' : 'Export photo'}</button>
          {exportStatus && <p className="muted export-status" role="status">{exportStatus}</p>}
        </Panel>
      </aside>
    </div>
    {dialog === 'copy' && <GroupsDialog title="Copy settings" confirmLabel="Copy" initial={clipboard?.groups}
      onClose={() => setDialog(null)} onConfirm={groups => { settingsClipboard.set({ settings: draft, groups }); setDialog(null); setStatus('Settings copied — paste with ⇧⌘V'); }} />}
    {dialog === 'save-preset' && <GroupsDialog title="Save preset" confirmLabel="Save preset" withName
      onClose={() => setDialog(null)} onConfirm={(groups, name) => {
        void request('/api/presets', { method: 'POST', body: JSON.stringify({ name, groups, settings: draft }) })
          .then(() => { loadPresets(); setDialog(null); })
          .catch(e => setProblem(e instanceof Error ? e.message : 'Could not save the preset.'));
      }} />}
  </div>;
}
