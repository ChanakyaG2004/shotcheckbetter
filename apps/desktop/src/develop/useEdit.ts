import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../services/api';
import { DEFAULT_SETTINGS, normalise, type EditSettings } from './settings';

export interface EditResponse {
  id: string; photo_id: string; name: string; revision: number; latest_revision: number;
  label: string; settings: EditSettings; can_undo: boolean; can_redo: boolean;
}
export interface HistoryEntry { revision: number; label: string; created_at: string }

/** Server-backed edit with a local draft: sliders change the draft live; commits add history. */
export function useEdit(photoId: string) {
  const [edits, setEdits] = useState<EditResponse[]>([]);
  const [edit, setEditState] = useState<EditResponse | null>(null);
  const [draft, setDraftState] = useState<EditSettings>(DEFAULT_SETTINGS);
  // The latest local settings, updated synchronously so rapid changes never build on stale state.
  const draftRef = useRef<EditSettings>(DEFAULT_SETTINGS);
  const localVersion = useRef(0); // bumps on every local change, saved or not
  const replaceDraft = useCallback((next: EditSettings) => { draftRef.current = next; setDraftState(next); }, []);
  const setDraft = useCallback((update: EditSettings | ((current: EditSettings) => EditSettings)) => {
    localVersion.current++;
    replaceDraft(typeof update === 'function' ? update(draftRef.current) : update);
  }, [replaceDraft]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [error, setError] = useState('');
  const current = useRef<EditResponse | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  // \`useSettings\` is false when the draft changed locally after this request was queued:
  // a server response must never overwrite newer local work.
  const apply = useCallback((response: EditResponse, useSettings = true) => {
    const next = { ...response, settings: normalise(response.settings) };
    current.current = next; setEditState(next);
    if (useSettings) replaceDraft(next.settings);
    setEdits(list => list.some(e => e.id === next.id) ? list.map(e => e.id === next.id ? next : e) : [...list, next]);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let list = await request<EditResponse[]>(`/api/photos/${photoId}/edits`);
        if (!list.length) list = [await request<EditResponse>(`/api/photos/${photoId}/edits`, { method: 'POST', body: '{}' })];
        if (!active) return;
        setEdits(list); apply(list[0]);
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Could not open this photo for editing.'); }
    })();
    return () => { active = false; };
  }, [photoId, apply]);

  useEffect(() => {
    if (!edit) return;
    let active = true;
    request<{ entries: HistoryEntry[] }>(`/api/edits/${edit.id}/history`)
      .then(result => { if (active) setHistory(result.entries); }).catch(() => {});
    return () => { active = false; };
  }, [edit?.id, edit?.revision, edit?.latest_revision]);

  /** Serialise server calls so revisions are applied in order. */
  const run = useCallback((task: () => Promise<EditResponse>) => {
    const queuedAt = localVersion.current;
    const next = queue.current.then(async () => {
      try { apply(await task(), localVersion.current === queuedAt); setError(''); }
      catch (e) {
        const message = e instanceof Error ? e.message : 'Could not save the edit.';
        setError(message);
        if (current.current && /changed elsewhere/i.test(message)) apply(await request<EditResponse>(`/api/edits/${current.current.id}`));
        else if (current.current && localVersion.current === queuedAt) replaceDraft(current.current.settings);
      }
    });
    queue.current = next;
    return next;
  }, [apply, replaceDraft]);

  /** Apply a change to the latest draft and save it as one history step. */
  const commit = useCallback((update: EditSettings | ((current: EditSettings) => EditSettings), label: string) => {
    const settings = typeof update === 'function' ? update(draftRef.current) : update;
    replaceDraft(settings); // the draft now equals what is being saved
    return run(() => {
      const base = current.current!; // revision read when this save actually runs, after earlier saves
      return request<EditResponse>(`/api/edits/${base.id}`, { method: 'PUT', body: JSON.stringify({ settings, label, base_revision: base.revision }) });
    });
  }, [run, replaceDraft]);
  const undo = useCallback(() => current.current?.can_undo ? run(() => request<EditResponse>(`/api/edits/${current.current!.id}/undo`, { method: 'POST' })) : Promise.resolve(), [run]);
  const redo = useCallback(() => current.current?.can_redo ? run(() => request<EditResponse>(`/api/edits/${current.current!.id}/redo`, { method: 'POST' })) : Promise.resolve(), [run]);
  const goTo = useCallback((revision: number) => run(() => request<EditResponse>(`/api/edits/${current.current!.id}/revision`, { method: 'POST', body: JSON.stringify({ revision }) })), [run]);
  const select = useCallback((id: string) => run(() => request<EditResponse>(`/api/edits/${id}`)), [run]);
  const duplicate = useCallback(() => run(() => request<EditResponse>(`/api/photos/${photoId}/edits`, { method: 'POST', body: JSON.stringify({ copy_from: current.current!.id }) })), [run, photoId]);

  /** Read the photo's XMP sidecar into a new version (existing versions are kept). */
  const importXmp = useCallback(() => run(() => request<EditResponse>(`/api/photos/${photoId}/xmp/import`, { method: 'POST' })), [run, photoId]);

  /** Resolves once every queued save has reached the server. */
  const flush = useCallback(() => queue.current.then(() => current.current), []);

  return { edits, edit, draft, draftRef, setDraft, history, error, commit, undo, redo, goTo, select, duplicate, importXmp, flush };
}
