import { useState } from 'react';
import type { SearchMode } from '../types/api';

export function SearchBar({ onSearch, busy, onClear, hasResults }: { onSearch: (query: string, mode: SearchMode) => void; busy: boolean; onClear: () => void; hasResults: boolean }) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('semantic');
  return <section className="search-panel" aria-label="Photo search">
    <form className="search-bar" onSubmit={e => { e.preventDefault(); if (!busy && query.trim()) onSearch(query.trim(), mode); }} onKeyDown={e => { if (e.key === 'Escape') onClear(); }}>
    <label className="sr-only" htmlFor="search-mode">Search by</label>
    <select id="search-mode" value={mode} disabled={busy} onChange={e => { setMode(e.target.value as SearchMode); onClear(); }}>
      <option value="semantic">Description</option><option value="filename">Filename</option>
    </select>
    <label className="sr-only" htmlFor="photo-search">{mode === 'filename' ? 'Search filenames' : 'Describe a photo'}</label>
    <input id="photo-search" aria-describedby="search-help" value={query} onChange={e => setQuery(e.target.value)} maxLength={500} placeholder={mode === 'filename' ? 'Filename or part of a filename…' : "Describe the photo you're looking for…"} />
    <button className="primary" disabled={busy || !query.trim()} type="submit">{busy ? 'Searching…' : 'Search'}</button>
    {busy ? <button type="button" onClick={onClear}>Cancel</button> : hasResults && <button type="button" onClick={() => { setQuery(''); onClear(); }}>Clear</button>}
    </form>
    <p id="search-help" className="muted search-help">{mode === 'filename' ? 'Find a file by name. Letter case does not matter.' : 'Describe the subject, setting, colors, or lighting. Results show the closest photos, even if no photo fits exactly.'}</p>
    {mode === 'semantic' && <div className="search-examples" aria-label="Example descriptions"><span className="muted">Try:</span>{['close-up of wedding rings', 'sunset at the beach', 'people dancing indoors'].map(example => <button key={example} type="button" disabled={busy} onClick={() => setQuery(example)}>{example}</button>)}</div>}
  </section>;
}
