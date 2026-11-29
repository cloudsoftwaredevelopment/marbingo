import { peso } from '../lib/format';
import '../styles/visits.css';

const dtFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
export const fmtVisitTime = (iso) => (iso ? dtFmt.format(new Date(iso)) : '—');
const fullName = (u) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : '—');
const STATUS = { pending: 'Pending', delivered: 'Delivered', cancelled: 'Cancelled' };

// One visit: store, agent, time, photo strip and any order taken during it. onPhoto(visit, index) opens the viewer.
export default function VisitCard({ v, onPhoto, onExpired, showStore = true }) {
  const missing = v.expectedPhotos > v.photoCount;
  return (
    <article className="visit-card" aria-label={`Visit to ${v.customer?.name} by ${fullName(v.agent)}`}>
      <header className="vc-head">
        <div className="vc-who">
          {showStore && <span className="vc-store">{v.customer?.name}</span>}
          <span className="vc-sub">{fullName(v.agent)} · {fmtVisitTime(v.startedAt)}</span>
        </div>
        <div className="vc-tags">
          {v.orders.length > 0
            ? v.orders.map((o) => <span key={o.id} className="badge badge-in" title={`${STATUS[o.status] || o.status} order`}>Order #{o.id} · {peso(o.total)}</span>)
            : <span className="badge badge-none">No order</span>}
          {missing && <span className="badge badge-low" title="The tablet has not uploaded every photo yet">{v.photoCount} of {v.expectedPhotos} photos uploaded</span>}
        </div>
      </header>
      {v.photos.length === 0 ? (
        <p className="vc-empty">{v.expectedPhotos ? 'Photos are still uploading from the tablet.' : 'No photos.'}</p>
      ) : (
        <ul className="vc-strip">
          {v.photos.map((p, i) => (
            <li key={p.id}>
              <button type="button" className="vc-thumb" onClick={() => onPhoto(v, i)} aria-label={`Open photo ${i + 1} of ${v.photos.length}`}>
                {p.thumbUrl
                  ? <img src={p.thumbUrl} alt="" loading="lazy" onError={onExpired} />
                  : <span className="vc-gone">Removed</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
