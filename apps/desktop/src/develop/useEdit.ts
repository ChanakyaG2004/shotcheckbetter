import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../services/api';
import { DEFAULT_SETTINGS, type EditSettings } from './settings';

export interface EditResponse {
  id: string; photo_id: string; name: string; revision: number; latest_revision: number;
  label: string; settings: EditSettings; can_undo: boolean; can_redo: boolean;
}
export interface HistoryEntry { revision: number; label: string; created_at: string }

/** Server-backed edit with a local draft: sliders change the draft live; commits add history. */
export function useEdit(photoId: string) {
  const [edits, setEdits] = useState<EditResponse[]>([]);
  const [edit, setEditState] = useState<EditResponse | null>(null);
  const [draft, setDraft] = useState<EditSettings>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [error, setError] = useState('');
  const current = useRef<EditResponse | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const apply = useCallback((next: EditResponse) => {
    current.current = next; setEditState(next); setDraft(next.settings);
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
    const next = queue.current.then(async () => {
      try { apply(await task()); setError(''); }
      catch (e) {
        const message = e instanceof Error ? e.message : 'Could not save the edit.';
        setError(message);
        if (current.current && /changed elsewhere/i.test(message)) apply(await request<EditResponse>(`/api/edits/${current.current.id}`));
        else if (current.current) setDraft(current.current.settings);
      }
    });
    queue.current = next;
    return next;
  }, [apply]);

  const commit = useCallback((settings: EditSettings, label: string) => run(() => {
    const base = current.current!;
    return request<EditResponse>(`/api/edits/${base.id}`, { method: 'PUT', body: JSON.stringify({ settings, label, base_revision: base.revision }) });
  }), [run]);
  const undo = useCallback(() => current.current?.can_undo ? run(() => request<EditResponse>(`/api/edits/${current.current!.id}/undo`, { method: 'POST' })) : Promise.resolve(), [run]);
  const redo = useCallback(() => current.current?.can_redo ? run(() => request<EditResponse>(`/api/edits/${current.current!.id}/redo`, { method: 'POST' })) : Promise.resolve(), [run]);
  const goTo = useCallback((revision: number) => run(() => request<EditResponse>(`/api/edits/${current.current!.id}/revision`, { method: 'POST', body: JSON.stringify({ revision }) })), [run]);
  const select = useCallback((id: string) => run(() => request<EditResponse>(`/api/edits/${id}`)), [run]);
  const duplicate = useCallback(() => run(() => request<EditResponse>(`/api/photos/${photoId}/edits`, { method: 'POST', body: JSON.stringify({ copy_from: current.current!.id }) })), [run, photoId]);

  return { edits, edit, draft, setDraft, history, error, commit, undo, redo, goTo, select, duplicate };
}
