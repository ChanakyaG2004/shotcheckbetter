import { useCallback, useEffect, useState } from 'react';
import { LibraryCard } from '../components/LibraryCard';
import { request } from '../services/api';
import type { Collection, Library } from '../types/api';

export function LibrariesPage({ onOpen, onOpenCollection }: { onOpen: (library: Library) => void; onOpenCollection: (collection: Collection) => void }) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const loadCollections = useCallback(() => { request<Collection[]>('/api/collections').then(setCollections).catch(() => {}); }, []);
  useEffect(loadCollections, [loadCollections]);
  async function newCollection() {
    const name = window.prompt('New collection name');
    if (!name?.trim()) return;
    try { await request('/api/collections', { method: 'POST', body: JSON.stringify({ name }) }); loadCollections(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create the collection.'); }
  }
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try { setLibraries(await request<Library[]>('/api/libraries')); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load libraries.'); }
    finally { setLoading(false); }
  }, []);
  const indexing = libraries.some(library => !!library.active_job_id);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    // Card status only changes quickly while a library is indexing.
    const timer = setInterval(() => void refresh(), indexing ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [refresh, indexing]);
  async function addLibrary() {
    setAdding(true); setError('');
    try {
      const folder = await window.shotcheck.selectFolder();
      if (!folder) return;
      await request<Library>('/api/libraries', { method: 'POST', body: JSON.stringify({ folder_path: folder }) });
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add library.'); }
    finally { setAdding(false); }
  }
  return <>
    <p className="eyebrow">YOUR PHOTOS. ON YOUR MAC.</p>
    <div className="page-heading"><div><h1>My Libraries</h1><p className="muted">A home for your shoots. Find the moment you remember.</p></div>
      <button className="primary" onClick={() => void addLibrary()} disabled={adding}>{adding ? 'Adding…' : '+ Add Library'}</button></div>
    {error && <div className="error" role="alert">{error} <button onClick={() => void refresh()}>Retry</button></div>}
    {loading ? <p role="status">Loading libraries…</p> : libraries.length ?
      <div className="library-grid">{libraries.map(library => <LibraryCard key={library.id} library={library} onOpen={onOpen} />)}</div> :
      <div className="empty"><span className="folder-icon">▱</span><h2>Your first shoot starts here</h2><p>Add a folder of photos to your local library.</p><p className="muted">Your originals stay exactly where they are.</p></div>}
    <div className="page-heading collections-heading"><div><h2>Collections</h2><p className="muted">Group photos from any library — selects, portfolios, client deliveries.</p></div>
      <button onClick={() => void newCollection()}>+ New collection</button></div>
    {collections.length ? <div className="library-grid">{collections.map(c => <button key={c.id} className="library-card collection-card" onClick={() => onOpenCollection(c)}>
      <span className="folder-icon" aria-hidden="true">❏</span><h2>{c.name}</h2>
      <div className="card-meta"><span>{c.photo_count.toLocaleString()} photos</span><span>Collection</span></div></button>)}</div>
      : <p className="muted">No collections yet.</p>}
  </>;
}
