import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import VisitCard from '../components/VisitCard';
import PhotoLightbox from '../components/PhotoLightbox';
import '../styles/forms.css';
import '../styles/orders.css';
import '../styles/visits.css';

const fullName = (u) => [u.firstName, u.lastName].filter(Boolean).join(' ');

// Hook shared with the store page: loads visits for `params`, re-fetching once when a signed photo link
// has expired (links last 1 hour), and manages the lightbox.
export function useVisits(params) {
  const [data, setData] = useState(null);
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(true);
  const [viewer, setViewer] = useState(null); // { visit, index }
  const lastLoad = useRef(0);
  const key = JSON.stringify(params);

  const load = useCallback(() => {
    setLoading(true);
    lastLoad.current = Date.now();
    return api.get('/visits', { params: JSON.parse(key) })
      .then((r) => { setData(r.data); setFailure(''); })
      .catch((e) => setFailure(apiError(e).message))
      .finally(() => setLoading(false));
  }, [key]);
  useEffect(() => { load(); }, [load]);

  // An <img> failed: most likely an expired link. Reload at most once a minute.
  const onExpired = useCallback(() => { if (Date.now() - lastLoad.current > 60000) load(); }, [load]);
  const lightbox = viewer && (
    <PhotoLightbox
      visit={data?.visits.find((v) => v.id === viewer.visit.id) || viewer.visit}
      index={viewer.index} onExpired={onExpired} onClose={() => setViewer(null)}
    />
  );
  return { data, failure, loading, onExpired, openPhoto: (visit, index) => setViewer({ visit, index }), lightbox };
}

export default function Visits() {
  const [sp, setSp] = useSearchParams();
  const [opts, setOpts] = useState({ agents: [], stores: [] });
  const f = { from: sp.get('from') || '', to: sp.get('to') || '', agentId: sp.get('agentId') || '', customerId: sp.get('customerId') || '', hasOrder: sp.get('hasOrder') || '', page: sp.get('page') || '1' };
  const params = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''));
  const { data, failure, loading, onExpired, openPhoto, lightbox } = useVisits(params);

  useEffect(() => { api.get('/visits/options').then((r) => setOpts(r.data)).catch(() => {}); }, []);
  const set = (k) => (e) => {
    const next = new URLSearchParams(sp);
    if (e.target.value) next.set(k, e.target.value); else next.delete(k);
    next.delete('page');
    setSp(next, { replace: true });
  };
  const goPage = (p) => { const next = new URLSearchParams(sp); next.set('page', String(p)); setSp(next); window.scrollTo(0, 0); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = f.agentId || f.customerId || f.hasOrder || f.from || f.to;

  return (
    <div className="page-col">
      <header className="page-head">
        <p className="eyebrow">Field agents</p>
        <h1 className="page-title">Visits</h1>
        <p className="page-sub">Photos agents took at each store visit. Photos are kept for 1 year.</p>
      </header>

      <section className="card" aria-label="Filters">
        <div className="filter-bar visit-filters">
          <div className="fld">
            <label htmlFor="v-from">From</label>
            <input id="v-from" type="date" className="input mono" value={f.from || data?.from || ''} max={f.to || undefined} onChange={set('from')} />
          </div>
          <div className="fld">
            <label htmlFor="v-to">To</label>
            <input id="v-to" type="date" className="input mono" value={f.to || data?.to || ''} min={f.from || undefined} onChange={set('to')} />
          </div>
          <div className="fld">
            <label htmlFor="v-agent">Agent</label>
            <select id="v-agent" className="select" value={f.agentId} onChange={set('agentId')}>
              <option value="">All agents</option>
              {opts.agents.map((a) => <option key={a.id} value={a.id}>{fullName(a)}</option>)}
            </select>
          </div>
          <div className="fld">
            <label htmlFor="v-store">Store</label>
            <select id="v-store" className="select" value={f.customerId} onChange={set('customerId')}>
              <option value="">All stores</option>
              {opts.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="fld">
            <label htmlFor="v-order">Order</label>
            <select id="v-order" className="select" value={f.hasOrder} onChange={set('hasOrder')}>
              <option value="">With or without</option>
              <option value="1">With an order</option>
              <option value="0">No order</option>
            </select>
          </div>
          {filtered && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSp({}, { replace: true })}>Clear filters</button>}
        </div>
      </section>

      <section className="card" aria-label="Visits" aria-busy={loading} style={{ padding: 16, opacity: loading && data ? 0.55 : 1 }}>
        {failure && <div role="alert" className="banner-err">{failure}</div>}
        {!data && loading ? <p className="empty">Loading visits…</p>
          : data && data.visits.length === 0 ? <p className="empty">No visits in this period{filtered ? ' with these filters' : ''}.</p>
          : data && (
            <>
              <p className="hint" style={{ margin: '0 0 10px' }}>{data.total} visit{data.total === 1 ? '' : 's'}</p>
              <div className="visit-list">
                {data.visits.map((v) => <VisitCard key={v.id} v={v} onPhoto={openPhoto} onExpired={onExpired} />)}
              </div>
              {pages > 1 && (
                <nav className="pager" aria-label="Pages">
                  <button type="button" className="btn btn-secondary btn-sm" disabled={data.page <= 1} onClick={() => goPage(data.page - 1)}>Previous</button>
                  <span>Page {data.page} of {pages}</span>
                  <button type="button" className="btn btn-secondary btn-sm" disabled={data.page >= pages} onClick={() => goPage(data.page + 1)}>Next</button>
                </nav>
              )}
            </>
          )}
      </section>
      {lightbox}
    </div>
  );
}
