import { useState } from 'react';
import { FilterBar } from '../components/Culling';
import { PhotoBrowser } from '../components/PhotoBrowser';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { usePhotos } from '../hooks/usePhotos';
import { request } from '../services/api';
import { NO_FILTERS, type Collection, type Photo, type PhotoFilters } from '../types/api';

export function CollectionPage({ collection, onBack, onEdit }: { collection: Collection; onBack: () => void; onEdit: (photo: Photo, photos: Photo[]) => void }) {
  const [filters, setFilters] = useState<PhotoFilters>(NO_FILTERS);
  const [name, setName] = useState(collection.name);
  const [error, setError] = useState('');
  const gallery = usePhotos({ kind: 'collection', id: collection.id }, '', filters);
  const sentinel = useInfiniteScroll(gallery.hasMore && !gallery.loading && !gallery.error, () => void gallery.loadMore());
  async function rename(event: React.FormEvent) {
    event.preventDefault();
    try { await request(`/api/collections/${collection.id}`, { method: 'PATCH', body: JSON.stringify({ name }) }); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not rename.'); }
  }
  async function remove() {
    try { await request(`/api/collections/${collection.id}`, { method: 'DELETE' }); onBack(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not delete the collection.'); }
  }
  return <>
    <button onClick={onBack}>← My Libraries</button>
    <div className="page-heading"><div><p className="eyebrow collection-eyebrow">COLLECTION</p><h1>{name}</h1>
      <p className="muted">{gallery.total.toLocaleString()} photos · photos stay in their libraries</p></div></div>
    {error && <p role="alert" className="error">{error}</p>}
    <FilterBar filters={filters} onChange={setFilters} total={gallery.total} />
    <PhotoBrowser photos={gallery.photos} onEdit={onEdit} collectionId={collection.id}>
      {gallery.loading && <p role="status">Loading photos…</p>}
      {gallery.hasMore && <div ref={sentinel} className="load-more"><button onClick={() => void gallery.loadMore()}>Load more photos</button></div>}
      {!gallery.loading && gallery.total === 0 && <div className="empty"><h2>{JSON.stringify(filters) === JSON.stringify(NO_FILTERS) ? 'This collection is empty' : 'No photos match these filters'}</h2>
        <p>Select photos in a library and choose “Add to collection”.</p></div>}
    </PhotoBrowser>
    <details className="library-settings"><summary>Collection settings</summary>
      <form className="rename-form" onSubmit={e => void rename(e)}>
        <label htmlFor="collection-name">Collection name</label>
        <input id="collection-name" value={name} maxLength={200} onChange={e => setName(e.target.value)} />
        <button type="submit" disabled={!name.trim()}>Rename</button>
      </form>
      <p>Delete this collection. The photos stay in their libraries.</p>
      <button onClick={() => void remove()}>Delete collection</button>
    </details>
  </>;
}
