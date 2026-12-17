import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../services/api';
import { catalogEvents } from '../services/catalog';
import type { Photo, PhotoFilters, PhotoPage } from '../types/api';

export type PhotoSource = { kind: 'library' | 'collection'; id: string };

function query(filters: PhotoFilters, cursor: string | null): string {
  const params = new URLSearchParams({ limit: '100' });
  if (cursor) params.set('cursor', cursor);
  if (filters.min_rating) params.set('min_rating', String(filters.min_rating));
  if (filters.flag) params.set('flag', filters.flag);
  if (filters.color_label) params.set('color_label', filters.color_label);
  if (filters.edited) params.set('edited', filters.edited);
  return params.toString();
}

export function usePhotos(source: PhotoSource, revision: string, filters: PhotoFilters) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const latest = useRef<AbortController | null>(null);
  const [events, setEvents] = useState(0);
  useEffect(() => catalogEvents.subscribe(() => setEvents(n => n + 1)), []);
  const base = source.kind === 'library' ? `/api/libraries/${source.id}/photos` : `/api/collections/${source.id}/photos`;
  const key = JSON.stringify(filters);
  // A null cursor loads the first page; otherwise the page after that keyset cursor.
  const load = useCallback(async (after: string | null) => {
    latest.current?.abort();
    const abort = new AbortController(); latest.current = abort;
    setLoading(true);
    try {
      const page = await request<PhotoPage>(`${base}?${query(JSON.parse(key) as PhotoFilters, after)}`, { signal: abort.signal });
      if (abort.signal.aborted) return;
      setPhotos(previous => after ? [...previous, ...page.items.filter(p => !previous.some(old => old.id === p.id))] : page.items);
      setTotal(page.total); setCursor(page.next_cursor ?? null); setError('');
    } catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load photos.'); }
    finally { if (!abort.signal.aborted) setLoading(false); }
  }, [base, key]);
  useEffect(() => {
    void load(null);
    return () => latest.current?.abort();
  }, [load, revision]);
  // Catalogue changes (renditions, culling): refresh what is loaded without losing the scroll position.
  const loadedCount = useRef(0);
  loadedCount.current = photos.length;
  useEffect(() => {
    if (!events) return;
    const abort = new AbortController();
    const limit = Math.min(200, Math.max(100, loadedCount.current));
    request<PhotoPage>(`${base}?${query(JSON.parse(key) as PhotoFilters, null).replace('limit=100', `limit=${limit}`)}`, { signal: abort.signal })
      .then(page => { setPhotos(page.items); setTotal(page.total); setCursor(page.next_cursor ?? null); })
      .catch(() => {});
    return () => abort.abort();
  }, [events, base, key]);
  return {
    photos, total, loading, error, hasMore: cursor !== null,
    loadMore: () => cursor ? load(cursor) : Promise.resolve(), retry: () => load(null),
  };
}
