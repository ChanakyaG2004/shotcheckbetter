import { useEffect, useRef, useState } from 'react';
import { request } from '../services/api';
import type { SearchMode, SearchResponse } from '../types/api';

export function useSearch(libraryId: string) {
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current?.abort();
    setResult(null); setError(''); setBusy(false);
    return () => controller.current?.abort();
  }, [libraryId]);
  async function search(query: string, mode: SearchMode = 'semantic') {
    query = query.trim();
    if (!query) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError(''); setResult(null);
    try {
      const response = await request<SearchResponse>(`/api/libraries/${libraryId}/search`, {
        method: 'POST', body: JSON.stringify({ query, mode, limit: 60 }), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120000)]),
      });
      if (!abort.signal.aborted) setResult(response);
    } catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Search failed. Try again.'); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  function clear() { controller.current?.abort(); setResult(null); setError(''); setBusy(false); }
  return { result, busy, error, search, clear };
}
