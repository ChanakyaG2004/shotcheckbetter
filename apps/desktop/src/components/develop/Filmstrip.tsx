import { useEffect, useRef } from 'react';
import type { Photo } from '../../types/api';
import { LocalImage } from '../LocalImage';

export function Filmstrip({ photos, current, onSelect }: { photos: Photo[]; current: string; onSelect: (photo: Photo) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [current]);
  if (photos.length < 2) return null;
  return <div ref={strip} className="filmstrip" role="listbox" aria-label="Filmstrip">
    {photos.map(photo => <button key={photo.id} role="option" aria-selected={photo.id === current} aria-current={photo.id === current}
      className="filmstrip-item" onClick={() => onSelect(photo)} title={photo.filename}>
      <LocalImage path={photo.thumbnail_url} alt={photo.filename} />
    </button>)}
  </div>;
}
