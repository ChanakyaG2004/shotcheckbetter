import type { ColorLabel, Flag, Photo, PhotoFilters } from '../types/api';

export const LABELS: { value: ColorLabel; name: string; key: string }[] = [
  { value: 'red', name: 'Red', key: '6' }, { value: 'yellow', name: 'Yellow', key: '7' }, { value: 'green', name: 'Green', key: '8' },
  { value: 'blue', name: 'Blue', key: '9' }, { value: 'purple', name: 'Purple', key: '' },
];

/** Compact read-only culling state for a thumbnail. */
export function CullingBadges({ photo }: { photo: Photo }) {
  return <span className="badges">
    {photo.flag === 'pick' && <span className="badge flag-pick" title="Pick" aria-label="Pick">⚑</span>}
    {photo.flag === 'reject' && <span className="badge flag-reject" title="Rejected" aria-label="Rejected">✕</span>}
    {!!photo.rating && <span className="badge stars" aria-label={`${photo.rating} stars`}>{'★'.repeat(photo.rating)}</span>}
    {photo.edited && <span className="badge edited" title="Edited" aria-label="Edited">◐</span>}
    {photo.color_label && <span className={`badge label-dot ${photo.color_label}`} title={`${photo.color_label} label`} aria-label={`${photo.color_label} label`} />}
  </span>;
}

interface ControlsProps {
  rating: number | null; flag: Flag | null | undefined; label: ColorLabel | null | undefined; mixed?: boolean;
  onRating: (rating: number) => void; onFlag: (flag: Flag | 'none') => void; onLabel: (label: ColorLabel | 'none') => void;
}

/** Interactive rating, flag, and label controls (single photo or a selection). */
export function CullingControls({ rating, flag, label, onRating, onFlag, onLabel }: ControlsProps) {
  return <div className="culling-controls">
    <span className="stars-input" role="group" aria-label="Rating">
      {[1, 2, 3, 4, 5].map(n => <button key={n} type="button" className={rating !== null && n <= rating ? 'on' : ''}
        aria-label={`${n} star${n > 1 ? 's' : ''}`} aria-pressed={rating === n} title={`${n} (key ${n}); click again to clear`}
        onClick={() => onRating(rating === n ? 0 : n)}>★</button>)}
    </span>
    <span className="flag-input" role="group" aria-label="Flag">
      <button type="button" aria-pressed={flag === 'pick'} className={flag === 'pick' ? 'on pick' : ''} onClick={() => onFlag(flag === 'pick' ? 'none' : 'pick')} title="Pick (P)">⚑ Pick</button>
      <button type="button" aria-pressed={flag === 'reject'} className={flag === 'reject' ? 'on reject' : ''} onClick={() => onFlag(flag === 'reject' ? 'none' : 'reject')} title="Reject (X)">✕ Reject</button>
    </span>
    <span className="label-input" role="group" aria-label="Colour label">
      {LABELS.map(l => <button key={l.value} type="button" className={`label-dot ${l.value}${label === l.value ? ' on' : ''}`}
        aria-label={`${l.name} label`} aria-pressed={label === l.value} title={`${l.name}${l.key ? ` (${l.key})` : ''}`}
        onClick={() => onLabel(label === l.value ? 'none' : l.value)} />)}
    </span>
  </div>;
}

export function FilterBar({ filters, onChange, total }: { filters: PhotoFilters; onChange: (f: PhotoFilters) => void; total: number }) {
  const active = filters.min_rating > 0 || !!filters.flag || !!filters.color_label || !!filters.edited;
  return <div className="filter-bar" role="group" aria-label="Filter photos">
    <span className="muted">Show</span>
    <select aria-label="Minimum rating" value={filters.min_rating} onChange={e => onChange({ ...filters, min_rating: Number(e.target.value) })}>
      <option value={0}>Any rating</option>{[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{'★'.repeat(n)} and up</option>)}
    </select>
    <select aria-label="Flag filter" value={filters.flag} onChange={e => onChange({ ...filters, flag: e.target.value as PhotoFilters['flag'] })}>
      <option value="">Any flag</option><option value="pick">Picks</option><option value="unflagged">Unflagged</option><option value="reject">Rejected</option>
    </select>
    <select aria-label="Label filter" value={filters.color_label} onChange={e => onChange({ ...filters, color_label: e.target.value as PhotoFilters['color_label'] })}>
      <option value="">Any label</option>{LABELS.map(l => <option key={l.value} value={l.value}>{l.name}</option>)}<option value="none">No label</option>
    </select>
    <select aria-label="Edited filter" value={filters.edited} onChange={e => onChange({ ...filters, edited: e.target.value as PhotoFilters['edited'] })}>
      <option value="">Edited or not</option><option value="true">Edited</option><option value="false">Not edited</option>
    </select>
    {active && <button type="button" className="link-button" onClick={() => onChange({ min_rating: 0, flag: '', color_label: '', edited: '' })}>Clear filters</button>}
    <span className="muted filter-count">{total.toLocaleString()} photo{total === 1 ? '' : 's'}</span>
  </div>;
}
