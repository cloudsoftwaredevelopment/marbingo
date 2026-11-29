import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useModal } from '../pages/Orders';
import { fmtVisitTime } from './VisitCard';
import '../styles/visits.css';

// Full-size viewer for a visit's photos. ←/→ to move, Esc to close (focus trapped by useModal).
export default function PhotoLightbox({ visit, index, onClose, onExpired }) {
  const ref = useModal(onClose);
  const photos = visit.photos;
  const [i, setI] = useState(index);
  const p = photos[i];
  const go = (d) => setI((x) => (x + d + photos.length) % photos.length);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photos.length]);

  const title = `${visit.customer?.name || 'Store'} · photo ${i + 1} of ${photos.length}`;
  return createPortal(
    <div className="modal-back lb-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="lb" role="dialog" aria-modal="true" aria-label={title}>
        <div className="lb-head">
          <span className="lb-title">{title}</span>
          <button type="button" className="btn btn-ghost btn-sm lb-close" onClick={onClose} data-autofocus>Close</button>
        </div>
        <div className="lb-stage">
          {p.url
            ? <img key={p.id} src={p.url} alt={`Visit photo ${i + 1} at ${visit.customer?.name || 'the store'}`} onError={onExpired} />
            : <p className="lb-gone">Photo removed (photos are kept for 1 year).</p>}
          {photos.length > 1 && <>
            <button type="button" className="lb-nav prev" onClick={() => go(-1)} aria-label="Previous photo">‹</button>
            <button type="button" className="lb-nav next" onClick={() => go(1)} aria-label="Next photo">›</button>
          </>}
        </div>
        <div className="lb-meta">
          <span>Taken {fmtVisitTime(p.takenAt)}</span>
          {p.lat != null && (
            <a href={`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=18/${p.lat}/${p.lng}`} target="_blank" rel="noreferrer">
              GPS {p.lat.toFixed(5)}, {p.lng.toFixed(5)}{p.accuracy != null ? ` (±${Math.round(p.accuracy)} m)` : ''}
            </a>
          )}
          {p.lat == null && <span className="muted">No GPS fix</span>}
          {p.url && <a href={p.url} target="_blank" rel="noreferrer">Open full size</a>}
        </div>
      </div>
    </div>,
    document.body
  );
}
