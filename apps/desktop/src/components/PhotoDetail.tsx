import { useEffect, useRef, useState } from 'react';
import type { Photo } from '../types/api';
import { LocalImage } from './LocalImage';
import { MatchLabel } from './MatchLabel';
import { CullingControls } from './Culling';
import type { CullingPatch } from '../services/catalog';

interface Props {
  photo: Photo; position: number; count: number;
  onClose: () => void; onPrevious: () => void; onNext: () => void; onEdit?: () => void; onCull?: (patch: CullingPatch) => void;
}

export function PhotoDetail({ photo, position, count, onClose, onPrevious, onNext, onEdit, onCull }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const hasPrevious = position > 0;
  const hasNext = position < count - 1;
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close(); }, []);
  useEffect(() => setError(''), [photo.id]);
  async function reveal() {
    try { await window.shotcheck.revealPhoto(photo.id); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not reveal photo.'); }
  }
  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowLeft' && hasPrevious) { event.preventDefault(); onPrevious(); }
    if (event.key === 'ArrowRight' && hasNext) { event.preventDefault(); onNext(); }
  }
  return <dialog ref={ref} className="photo-detail" onCancel={onClose} onKeyDown={onKeyDown} aria-labelledby="photo-title" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="detail-toolbar"><h2 id="photo-title">{photo.filename}</h2>
      <div className="detail-nav">
        <button onClick={onPrevious} disabled={!hasPrevious} aria-label="Previous photo" title="Previous (←)">←</button>
        <span className="muted" aria-live="polite">{(position + 1).toLocaleString()} of {count.toLocaleString()}</span>
        <button onClick={onNext} disabled={!hasNext} aria-label="Next photo" title="Next (→)">→</button>
        <button onClick={onClose} aria-label="Close preview">✕</button>
      </div></div>
    <LocalImage path={photo.preview_url} alt={photo.filename} eager />
    {onCull && <CullingControls rating={photo.rating ?? 0} flag={photo.flag} label={photo.color_label}
      onRating={rating => onCull({ rating })} onFlag={flag => onCull({ flag })} onLabel={color_label => onCull({ color_label })} />}
    <div className="detail-footer"><div><p>{photo.width} × {photo.height}{photo.score != null && <> · Similarity {photo.score.toFixed(3)} <MatchLabel match={photo.match} /></>}</p><p className="path" title={photo.original_path}>{photo.original_path}</p></div>
      <div className="detail-actions">{onEdit && <button className="primary" onClick={onEdit}>Edit</button>}<button onClick={() => void reveal()}>Reveal in Finder</button></div></div>
    {error && <p className="error" role="alert">{error}</p>}
  </dialog>;
}
