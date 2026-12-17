import type { Photo } from '../types/api';
import { CullingBadges } from './Culling';
import { LocalImage } from './LocalImage';
import { MatchLabel } from './MatchLabel';

interface Props {
  photos: Photo[];
  selected?: Set<string>;
  focused?: string | null;
  onClick?: (photo: Photo, event: React.MouseEvent) => void;
  onOpen?: (photo: Photo) => void;
}

/** Click selects (⌘ toggles, ⇧ extends); double-click opens. */
export function PhotoGrid({ photos, selected, focused, onClick, onOpen }: Props) {
  return <div className="photo-grid" role="listbox" aria-multiselectable="true" aria-label="Photos">
    {photos.map(photo => <button key={photo.id} role="option" aria-selected={selected?.has(photo.id) ?? false} data-photo-id={photo.id}
      className={`photo-card${selected?.has(photo.id) ? ' selected' : ''}${focused === photo.id ? ' focused' : ''}${photo.flag === 'reject' ? ' rejected' : ''}`}
      onClick={event => onClick?.(photo, event)} onDoubleClick={() => onOpen?.(photo)} aria-label={photo.filename} tabIndex={focused === photo.id || (!focused && photo === photos[0]) ? 0 : -1}>
      <LocalImage path={photo.thumbnail_url} alt={photo.filename} />
      <div className="photo-caption"><span title={photo.filename}>{photo.filename}</span><MatchLabel match={photo.match} score={photo.score} /></div>
      <CullingBadges photo={photo} />
    </button>)}
  </div>;
}
