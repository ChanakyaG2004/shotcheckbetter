import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { settingsClipboard } from '../develop/clipboard';
import { request } from '../services/api';
import { addToCollection, catalogEvents, removeFromCollection, setCulling, type CullingPatch } from '../services/catalog';
import type { Collection, ColorLabel, Flag, Photo } from '../types/api';
import { CullingControls, LABELS } from './Culling';
import { BatchExportDialog } from './BatchExportDialog';
import { PhotoDetail } from './PhotoDetail';
import { PhotoGrid } from './PhotoGrid';

interface Props {
  photos: Photo[];
  onEdit?: (photo: Photo, photos: Photo[]) => void;
  collectionId?: string;
  children?: ReactNode; // rendered below the grid (load more, empty states)
}

const RATING_KEYS = ['0', '1', '2', '3', '4', '5'];

/** Grid with selection, keyboard culling, a selection toolbar, and the preview dialog. */
export function PhotoBrowser({ photos: source, onEdit, collectionId, children }: Props) {
  const [overlay, setOverlay] = useState<Record<string, Partial<Photo>>>({});
  const photos = useMemo(() => source.map(p => overlay[p.id] ? { ...p, ...overlay[p.id] } : p), [source, overlay]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [status, setStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  const [clipboard, setClipboard] = useState(settingsClipboard.get());
  useEffect(() => settingsClipboard.subscribe(() => setClipboard(settingsClipboard.get())), []);
  useEffect(() => { request<Collection[]>('/api/collections').then(setCollections).catch(() => {}); }, []);
  // Drop selections of photos that left the list (e.g. filtered out).
  useEffect(() => setSelected(current => {
    const ids = new Set(source.map(p => p.id));
    const kept = [...current].filter(id => ids.has(id));
    return kept.length === current.size ? current : new Set(kept);
  }), [source]);

  const targets = useCallback(() => selected.size ? [...selected] : focused ? [focused] : [], [selected, focused]);
  const cull = useCallback(async (patch: CullingPatch, ids = targets()) => {
    if (!ids.length) return;
    const local: Partial<Photo> = {};
    if (patch.rating !== undefined) local.rating = patch.rating;
    if (patch.flag !== undefined) local.flag = patch.flag === 'none' ? null : patch.flag;
    if (patch.color_label !== undefined) local.color_label = patch.color_label === 'none' ? null : patch.color_label;
    setOverlay(current => ({ ...current, ...Object.fromEntries(ids.map(id => [id, { ...current[id], ...local }])) }));
    try { await setCulling(ids, patch); catalogEvents.emit(); }
    catch (e) { setStatus(e instanceof Error ? e.message : 'Could not save.'); }
  }, [targets]);

  function click(photo: Photo, event: React.MouseEvent) {
    setFocused(photo.id);
    if (event.shiftKey && anchor) {
      const a = photos.findIndex(p => p.id === anchor), b = photos.findIndex(p => p.id === photo.id);
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelected(new Set(photos.slice(from, to + 1).map(p => p.id)));
    } else if (event.metaKey || event.ctrlKey) {
      setSelected(current => { const next = new Set(current); if (next.has(photo.id)) next.delete(photo.id); else next.add(photo.id); return next; });
      setAnchor(photo.id);
    } else {
      setSelected(new Set([photo.id])); setAnchor(photo.id);
    }
  }
  const move = (delta: number, extend: boolean) => {
    const index = Math.max(0, photos.findIndex(p => p.id === focused));
    const next = photos[Math.min(photos.length - 1, Math.max(0, index + delta))];
    if (!next) return;
    setFocused(next.id);
    if (extend) setSelected(current => new Set([...current, next.id])); else { setSelected(new Set([next.id])); setAnchor(next.id); }
    (document.querySelector(`[data-photo-id="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  const columns = () => {
    const cards = [...document.querySelectorAll<HTMLElement>('.photo-grid .photo-card')];
    const top = cards[0]?.offsetTop;
    return Math.max(1, cards.filter(c => c.offsetTop === top).length);
  };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (previewId === null && (target.closest('input, select, textarea, dialog') || document.querySelector('dialog[open]'))) return;
      if (previewId !== null && target.closest('input, select, textarea')) return;
      const key = event.key.toLowerCase(), command = event.metaKey || event.ctrlKey;
      const ids = previewId ? [previewId] : targets();
      if (command && key === 'a' && !previewId) { event.preventDefault(); setSelected(new Set(photos.map(p => p.id))); return; }
      if (command || event.altKey) return;
      if (RATING_KEYS.includes(event.key)) { event.preventDefault(); void cull({ rating: Number(event.key) }, ids); }
      else if (key === 'p') void cull({ flag: 'pick' }, ids);
      else if (key === 'x') void cull({ flag: 'reject' }, ids);
      else if (key === 'u') void cull({ flag: 'none' }, ids);
      else if (LABELS.some(l => l.key === event.key)) {
        const label = LABELS.find(l => l.key === event.key)!.value;
        const current = photos.find(p => p.id === ids[0])?.color_label;
        void cull({ color_label: current === label ? 'none' : label }, ids);
      }
      else if (previewId) return;
      else if (key === 'escape') setSelected(new Set());
      else if (key === 'enter' && focused) setPreviewId(focused);
      else if (key === 'd' && focused && onEdit) onEdit(photos.find(p => p.id === focused)!, photos);
      else if (key === 'arrowright') { event.preventDefault(); move(1, event.shiftKey); }
      else if (key === 'arrowleft') { event.preventDefault(); move(-1, event.shiftKey); }
      else if (key === 'arrowdown') { event.preventDefault(); move(columns(), event.shiftKey); }
      else if (key === 'arrowup') { event.preventDefault(); move(-columns(), event.shiftKey); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const chosen = photos.filter(p => selected.has(p.id));
  const same = <K extends keyof Photo>(key: K) => chosen.length && chosen.every(p => p[key] === chosen[0][key]) ? chosen[0][key] : undefined;
  async function addTo(value: string) {
    let id = value;
    if (value === '__new') {
      const name = window.prompt('New collection name');
      if (!name?.trim()) return;
      try { id = (await request<Collection>('/api/collections', { method: 'POST', body: JSON.stringify({ name }) })).id; }
      catch (e) { setStatus(e instanceof Error ? e.message : 'Could not create the collection.'); return; }
    }
    const updated = await addToCollection(id, [...selected]) as Collection;
    setCollections(await request<Collection[]>('/api/collections'));
    setStatus(`Added to ${updated.name} (${updated.photo_count} photos)`);
  }
  async function paste() {
    const copied = settingsClipboard.get();
    if (!copied) return;
    const result = await request<{ updated: number }>('/api/edits/apply', { method: 'POST', body: JSON.stringify({ photo_ids: [...selected], groups: copied.groups, settings: copied.settings, label: 'Paste settings' }) });
    setStatus(`Settings pasted to ${result.updated} photo${result.updated === 1 ? '' : 's'}`);
    catalogEvents.emit();
  }

  const preview = previewId ? photos.findIndex(p => p.id === previewId) : -1;
  return <>
    {selected.size > 0 && <div className="selection-bar" role="toolbar" aria-label="Selected photos">
      <strong>{selected.size} selected</strong>
      <CullingControls rating={(same('rating') as number | undefined) ?? null} flag={same('flag') as Flag | null | undefined} label={same('color_label') as ColorLabel | null | undefined}
        onRating={rating => void cull({ rating })} onFlag={flag => void cull({ flag })} onLabel={color_label => void cull({ color_label })} />
      <select aria-label="Add to collection" value="" onChange={e => void addTo(e.target.value)}>
        <option value="" disabled>Add to collection…</option>
        {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        <option value="__new">New collection…</option>
      </select>
      {collectionId && <button onClick={() => void removeFromCollection(collectionId, [...selected]).then(() => { catalogEvents.emit(); setSelected(new Set()); })}>Remove from collection</button>}
      <button onClick={() => void paste()} disabled={!clipboard} title={clipboard ? 'Apply copied develop settings' : 'Copy settings in Develop first (⇧⌘C)'}>Paste settings</button>
      <button onClick={() => setExporting(true)}>Export…</button>
      {selected.size === 1 && onEdit && <button className="primary" onClick={() => onEdit(chosen[0], photos)}>Edit</button>}
      <button className="link-button" onClick={() => setSelected(new Set())}>Clear</button>
    </div>}
    {status && <p className="muted selection-status" role="status">{status}</p>}
    <PhotoGrid photos={photos} selected={selected} focused={focused} onClick={click} onOpen={photo => { setFocused(photo.id); setPreviewId(photo.id); }} />
    {children}
    {exporting && <BatchExportDialog photos={chosen} onClose={() => setExporting(false)} />}
    {preview >= 0 && <PhotoDetail photo={photos[preview]} position={preview} count={photos.length}
      onClose={() => setPreviewId(null)}
      onPrevious={() => setPreviewId(photos[preview - 1]?.id ?? previewId)} onNext={() => setPreviewId(photos[preview + 1]?.id ?? previewId)}
      onCull={patch => void cull(patch, [photos[preview].id])}
      onEdit={onEdit ? () => onEdit(photos[preview], photos) : undefined} />}
  </>;
}
