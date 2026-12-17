import type { Library } from '../types/api';

export function LibraryCard({ library, onOpen }: { library: Library; onOpen: (library: Library) => void }) {
  return <button className="library-card" onClick={() => onOpen(library)}>
    <span className="folder-icon" aria-hidden="true">▱</span>
    <h2>{library.name}</h2><p className="path" title={library.folder_path}>{library.folder_path}</p>
    <div className="card-meta"><span>{library.photo_count.toLocaleString()} photos</span><span>{library.index_status ?? 'Not indexed'}</span></div>
    <small>{library.last_indexed_at ? `Last indexed ${new Date(library.last_indexed_at).toLocaleString()}` : 'Ready to index'}</small>
  </button>;
}
