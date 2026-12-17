import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { num, peso, pesoWhole, orderTotal } from '../lib/format';
import { matchReasons, personName } from '../lib/stores';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { isPhone } from '../lib/phoneOrders';
import VisitCard from '../components/VisitCard';
import { useVisits } from './Visits';
import '../styles/forms.css';
import '../styles/orders.css';

const BADGE = { pending: 'badge-low', delivered: 'badge-in', cancelled: 'badge-out' };
const dFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' });
const BLANK = { name: '', ownerName: '', phone: '', address: '', notes: '' };

function StoreFields({ f, set, fe, prefix }) {
  return (
    <div className="grid-fit" style={{ '--min': '200px' }}>
      <div className="field">
        <label htmlFor={prefix + 'name'}>Store name *</label>
        <input id={prefix + 'name'} className={'input' + (fe.name ? ' invalid' : '')} value={f.name} onChange={set('name')} aria-invalid={!!fe.name} />
        {fe.name && <span className="err">{fe.name}</span>}
      </div>
      <div className="field">
        <label htmlFor={prefix + 'owner'}>Owner</label>
        <input id={prefix + 'owner'} className="input" value={f.ownerName} onChange={set('ownerName')} />
      </div>
      <div className="field">
        <label htmlFor={prefix + 'phone'}>Phone</label>
        <input id={prefix + 'phone'} type="tel" className="input mono" value={f.phone} onChange={set('phone')} />
      </div>
      <div className="field">
        <label htmlFor={prefix + 'address'}>Address</label>
        <input id={prefix + 'address'} className="input" value={f.address} onChange={set('address')} />
      </div>
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label htmlFor={prefix + 'notes'}>Notes</label>
        <textarea id={prefix + 'notes'} rows="2" className="textarea" value={f.notes} onChange={set('notes')} />
      </div>
    </div>
  );
}

const LocChip = ({ c }) => (c.lat != null && c.lng != null
  ? <span className="badge badge-in">On map</span>
  : <span className="badge badge-none">No location</span>);

const toForm = (c) => ({ name: c.name || '', ownerName: c.ownerName || '', phone: c.phone || '', address: c.address || '', notes: c.notes || '' });
const subline = (c) => [c.ownerName, c.address, c.phone].filter(Boolean).join(' · ');
const h3 = { fontSize: 17, margin: 0 };
const linkBtn = { padding: '0 8px', fontWeight: 600, textAlign: 'left', color: 'var(--accent)' };

// Last year of visits to one store (newest first, one page). Shown to roles with the `visits` capability.
const yearAgo = () => new Date(Date.now() - 365 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
function StoreVisits({ customerId }) {
  const { data, failure, onExpired, openPhoto, lightbox } = useVisits({ customerId, from: yearAgo() });
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h3 className="h2" style={{ fontSize: 17 }}>Visits</h3>
        {data?.total > 0 && <Link to={`/visits?customerId=${customerId}&from=${yearAgo()}`}>See all {data.total} on the Visits page</Link>}
      </div>
      {failure && <div role="alert" className="banner-err">{failure}</div>}
      {!data ? <p className="empty" style={{ padding: 8 }}>Loading visits…</p>
        : data.visits.length === 0 ? <p className="empty" style={{ padding: 8 }}>No visits to this store yet.</p>
        : <div className="visit-list">{data.visits.slice(0, 5).map((v) => <VisitCard key={v.id} v={v} showStore={false} onPhoto={openPhoto} onExpired={onExpired} />)}</div>}
      {lightbox}
    </>
  );
}

// Merge this store (the duplicate) into another one: pick the store to keep, then confirm. MANAGER only.
function MergeBox({ d, suggestions, onMerged }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [keep, setKeep] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const me = d.customer;

  useEffect(() => {
    if (!open || !q.trim()) { setFound([]); return undefined; }
    const t = setTimeout(() => {
      api.get('/customers', { params: { q: q.trim() } })
        .then((r) => setFound((Array.isArray(r.data) ? r.data : []).filter((c) => c.id !== me.id).slice(0, 8)))
        .catch((e) => setErr(apiError(e).message));
    }, 250);
    return () => clearTimeout(t);
  }, [q, open, me.id]);

  async function merge() {
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/customers/${me.id}/merge`, { intoId: keep.id });
      onMerged(`“${me.name}” was merged into “${data.customer.name}”: ${num(data.moved.orders)} ${data.moved.orders === 1 ? 'order' : 'orders'}, ${num(data.moved.visits)} visits and ${num(data.moved.sales)} sales moved.`, data.customer.id);
    } catch (e) {
      setErr(apiError(e).message);
    } finally { setBusy(false); }
  }

  if (!open) {
    return (
      <div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>Merge into another store…</button>
      </div>
    );
  }
  const pick = (c) => (
    <button key={c.id} type="button" className="btn btn-ghost btn-sm" style={linkBtn} onClick={() => { setKeep(c); setErr(''); }}>
      {c.name}{subline(c) && <span className="muted" style={{ fontWeight: 400 }}> · {subline(c)}</span>}
    </button>
  );
  return (
    <section aria-labelledby="mg-h" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderRadius: 12, border: '1px solid var(--line)' }}>
      <h3 id="mg-h" className="h2" style={h3}>Merge “{me.name}” into another store</h3>
      {!keep ? (
        <>
          <p className="muted" style={{ margin: 0 }}>Pick the store to keep. This store is the duplicate that goes away.</p>
          {suggestions.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>{suggestions.map((m) => pick(m.customer))}</div>}
          <div className="field">
            <label htmlFor="mg-q">Search stores</label>
            <input id="mg-q" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, owner, phone or address" />
          </div>
          {found.length > 0 && <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>{found.map(pick)}</div>}
          {q.trim() && found.length === 0 && <p className="muted" style={{ margin: 0 }}>No other active store matches.</p>}
          <div className="actions"><button type="button" className="btn btn-ghost" onClick={() => { setOpen(false); setQ(''); }}>Cancel</button></div>
        </>
      ) : (
        <>
          <p style={{ margin: 0 }}>
            Keep <strong>{keep.name}</strong> and merge <strong>{me.name}</strong> into it?
          </p>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            <li>All {num(d.totals.orderCount)} orders, the visits and the delivered sales of “{me.name}” move to “{keep.name}”.</li>
            <li>“{keep.name}” gets any details it is missing (owner, phone, address, notes, map pin).</li>
            <li>“{me.name}” becomes inactive: agents stop seeing it, and tablets still holding it send to “{keep.name}”.</li>
            <li>This can't be undone.</li>
          </ul>
          {err && <div role="alert" className="banner-err">{err}</div>}
          <div className="actions">
            <button type="button" className="btn btn-ghost" onClick={() => setKeep(null)} disabled={busy}>Back</button>
            <button type="button" className="btn btn-primary" onClick={merge} disabled={busy}>{busy ? 'Merging…' : 'Merge stores'}</button>
          </div>
        </>
      )}
      {!keep && err && <div role="alert" className="banner-err">{err}</div>}
    </section>
  );
}

function Detail({ id, onChanged, onOpen, onMerged }) {
  const { user } = useAuth();
  const [d, setD] = useState(null);
  const [f, setF] = useState(BLANK);
  const [active, setActive] = useState(true);
  const [fe, setFe] = useState({});
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  const fetchStore = useCallback(() => api.get('/customers/' + id), [id]);
  useEffect(() => {
    let live = true;
    setD(null); setErr(''); setOk(''); setFe({});
    fetchStore()
      .then((r) => { if (live) { setD(r.data); setF(toForm(r.data.customer)); setActive(r.data.customer.active); } })
      .catch((e) => { if (live) setErr(apiError(e).message); });
    return () => { live = false; };
  }, [fetchStore]);

  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  async function save(e) {
    e.preventDefault();
    setErr(''); setOk(''); setFe({});
    if (!f.name.trim()) { setFe({ name: 'Enter the store name.' }); return; }
    setBusy(true);
    try {
      const { data } = await api.put('/customers/' + id, { ...f, name: f.name.trim(), active });
      setD((p) => ({ ...p, customer: data.customer }));
      setActive(data.customer.active);
      setOk('Store saved.');
      onChanged();
    } catch (e2) {
      const x = apiError(e2); setErr(x.message); setFe(x.fields);
    } finally { setBusy(false); }
  }

  async function notSame(other) {
    setErr('');
    try {
      await api.post(`/customers/${id}/distinct`, { otherId: other.id });
      setD((p) => ({ ...p, matches: p.matches.filter((m) => m.customer.id !== other.id) }));
      onChanged();
    } catch (e2) { setErr(apiError(e2).message); }
  }

  if (!d) return <div className="card">{err ? <div role="alert" className="banner-err">{err}</div> : <p className="empty">Loading store…</p>}</div>;
  const t = d.totals || {};
  const merged = d.mergedInto;
  const canMerge = can(user, 'storesMerge') && d.customer.active && !merged;
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h2 className="h2">{d.customer.name}</h2>
      {merged && (
        <div role="status" className="banner-ok">
          <span>
            Merged into <button type="button" className="btn btn-ghost btn-sm" style={linkBtn} onClick={() => onOpen(merged.id)}>{merged.name}</button>
            {merged.at && <> on {dFmt.format(new Date(merged.at))}</>}{merged.by && <> by {personName(merged.by)}</>}. Its orders and visits now belong to that store.
          </span>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <LocChip c={d.customer} />
        {!d.customer.active && <span className="badge badge-none">Inactive</span>}
        {d.customer.lat != null && <Link to={`/map?customerId=${d.customer.id}`}>View on map</Link>}
      </div>
      {d.matches?.length > 0 && (
        <section aria-labelledby="dup-h" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3 id="dup-h" className="h2" style={h3}>Possible duplicates</h3>
          {d.matches.map((m) => (
            <div key={m.customer.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
              <span>
                <button type="button" className="btn btn-ghost btn-sm" style={linkBtn} onClick={() => onOpen(m.customer.id)}>{m.customer.name}</button>
                <span className="muted" style={{ fontSize: 14 }}>{matchReasons(m)}</span>
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => notSame(m.customer)}>Not the same shop</button>
            </div>
          ))}
        </section>
      )}
      {can(user, 'orderBook') && d.customer.active && !merged && (
        <p style={{ margin: 0 }}><Link className="btn btn-secondary btn-sm" to={`/orders/new?store=${d.customer.id}`}>Book an order for this store</Link></p>
      )}
      {canMerge && <MergeBox d={d} suggestions={d.matches || []} onMerged={onMerged} />}
      <div className="grid-fit" style={{ '--min': '140px' }}>
        {[['Orders', num(t.orderCount)], ['Pending', num(t.pendingCount)], ['Total delivered', pesoWhole(t.totalDelivered)],
          ...(t.balanceDue !== undefined ? [['Balance due', pesoWhole(t.balanceDue)], ['Overdue', t.overdueCount ? `${pesoWhole(t.overdueAmount)} (${num(t.overdueCount)})` : 'None']] : []),
        ].map(([k, v]) => (
          <div key={k} className="margin-box"><span className="t">{k}</span><span className="v" style={k === 'Overdue' && t.overdueCount ? { color: 'var(--danger-strong)' } : undefined}>{v}</span></div>
        ))}
      </div>
      {t.balanceDue > 0 && can(user, 'receivables') && (
        <p style={{ margin: 0, fontSize: 14 }}><Link to={`/receivables?customerId=${d.customer.id}`}>See this store's unpaid invoices</Link></p>
      )}
      <form onSubmit={save} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <StoreFields f={f} set={set} fe={fe} prefix="e-" />
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, fontSize: 15, fontWeight: 500 }}>
          <input type="checkbox" checked={active} disabled={!!merged} onChange={(e) => setActive(e.target.checked)} style={{ width: 20, height: 20 }} />
          Active (inactive stores are hidden from agents' lists)
        </label>
        {err && <div role="alert" className="banner-err">{err}</div>}
        {ok && <div role="status" className="banner-ok"><span>{ok}</span></div>}
        <div className="actions"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button></div>
      </form>
      {can(user, 'visits') && <StoreVisits customerId={d.customer.id} />}
      <h3 className="h2" style={{ fontSize: 17 }}>Orders</h3>
      {d.orders.length === 0 ? <p className="empty" style={{ padding: 8 }}>No orders from this store yet.</p> : (
        <div className="table-wrap">
          <table className="tbl stores" style={{ minWidth: 420 }}>
            <thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Agent</th><th scope="col">Status</th><th scope="col" className="num">Total</th></tr></thead>
            <tbody>
              {d.orders.map((o) => (
                <tr key={o.id}>
                  <td className="ref">#{o.id}{isPhone(o) && <span className="badge badge-none" style={{ marginLeft: 6 }}>By phone</span>}</td>
                  <td>{dFmt.format(new Date(o.orderedAt))}</td>
                  <td>{personName(o.agent)}</td>
                  <td><span className={'badge ' + (BADGE[o.status] || 'badge-none')}>{o.status[0].toUpperCase() + o.status.slice(1)}</span></td>
                  <td className="num">{peso(orderTotal(o))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Office Review: possible duplicate pairs and the stores agents added lately.
function Review({ data, failure, onOpen, onDistinct }) {
  if (failure) return <div role="alert" className="banner-err">{failure}</div>;
  if (!data) return <div className="card"><p className="empty">Loading…</p></div>;
  const storeBtn = (c) => <button type="button" className="btn btn-ghost btn-sm" style={linkBtn} onClick={() => onOpen(c.id)}>{c.name}</button>;
  return (
    <section className="card" aria-labelledby="rv-h" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <h2 id="rv-h" className="h2">Review stores</h2>
        <p className="muted" style={{ margin: '4px 0 0' }}>Agents add stores from the tablet. Check the new ones, and merge duplicates so each shop has one record. Open a store to merge it.</p>
      </div>
      <h3 className="h2" style={h3}>Possible duplicates ({num(data.duplicateCount)})</h3>
      {data.duplicates.length === 0 ? <p className="empty" style={{ padding: 8 }}>No possible duplicates.</p> : (
        <div className="table-wrap">
          <table className="tbl stores" style={{ minWidth: 560 }}>
            <thead><tr><th scope="col">Stores</th><th scope="col">Why</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.duplicates.map((p) => (
                <tr key={p.a.id + ':' + p.b.id}>
                  <td>{storeBtn(p.a)}<span className="muted">and</span>{storeBtn(p.b)}</td>
                  <td>{matchReasons(p)}</td>
                  <td style={{ textAlign: 'right' }}><button type="button" className="btn btn-ghost btn-sm" onClick={() => onDistinct(p.a, p.b)}>Not the same shop</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h3 className="h2" style={h3}>Added by agents, last {data.days} days ({num(data.newStores.length)})</h3>
      {data.newStores.length === 0 ? <p className="empty" style={{ padding: 8 }}>No new stores from agents.</p> : (
        <div className="table-wrap">
          <table className="tbl stores" style={{ minWidth: 560 }}>
            <thead><tr><th scope="col">Store</th><th scope="col">Added by</th><th scope="col">Added</th></tr></thead>
            <tbody>
              {data.newStores.map((c) => (
                <tr key={c.id}>
                  <td>
                    {storeBtn(c)}
                    <span style={{ marginLeft: 6 }}><LocChip c={c} /></span>
                    {c.matchCount > 0 && <span className="badge badge-low" style={{ marginLeft: 6 }}>{c.matchCount === 1 ? 'Possible duplicate' : `${c.matchCount} possible duplicates`}</span>}
                    {subline(c) && <span style={{ display: 'block', padding: '0 8px', fontSize: 13, color: 'var(--muted)' }}>{subline(c)}</span>}
                  </td>
                  <td>{personName(c.createdBy)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{dFmt.format(new Date(c.createdAt))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function Stores() {
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [list, setList] = useState(null);
  const [failure, setFailure] = useState('');
  // ?id=12 opens that store (links from Receivables).
  const [sp] = useSearchParams();
  const [sel, setSel] = useState(() => Number(sp.get('id')) || null);
  const [detailKey, setDetailKey] = useState(0);
  const [adding, setAdding] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState(null);
  const [reviewFailure, setReviewFailure] = useState('');
  const [f, setF] = useState(BLANK);
  const [fe, setFe] = useState({});
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    return api.get('/customers', { params: { q: q.trim() || undefined, all: showInactive ? '1' : undefined } })
      .then((r) => { setList(Array.isArray(r.data) ? r.data : r.data.customers || []); setFailure(''); })
      .catch((e) => setFailure(apiError(e).message));
  }, [q, showInactive]);

  const loadReview = useCallback(() => api.get('/customers/review')
    .then((r) => { setReview(r.data); setReviewFailure(''); })
    .catch((e) => setReviewFailure(apiError(e).message)), []);

  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  useEffect(() => { loadReview(); }, [loadReview]);

  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const changed = () => { load(); loadReview(); };
  const open = (id) => { setSel(id); setDetailKey((k) => k + 1); };

  async function add(e) {
    e.preventDefault();
    setErr(''); setFe({}); setOk('');
    if (!f.name.trim()) { setFe({ name: 'Enter the store name.' }); return; }
    setBusy(true);
    try {
      const { data } = await api.post('/customers', { ...f, name: f.name.trim(), clientUuid: crypto.randomUUID() });
      setOk(`“${data.customer.name}” was added.`);
      setF(BLANK); setAdding(false); open(data.customer.id);
      changed();
    } catch (e2) {
      const x = apiError(e2); setErr(x.message); setFe(x.fields);
    } finally { setBusy(false); }
  }

  async function distinct(a, b) {
    try {
      await api.post(`/customers/${a.id}/distinct`, { otherId: b.id });
      setOk(`“${a.name}” and “${b.name}” are marked as different shops.`);
      changed();
      if (sel === a.id || sel === b.id) setDetailKey((k) => k + 1);
    } catch (e2) { setReviewFailure(apiError(e2).message); }
  }

  function merged(msg, keptId) {
    setOk(msg);
    open(keptId);
    changed();
  }

  const reviewCount = review ? review.duplicateCount : 0;
  return (
    <>
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 }}>
        <div className="page-head">
          <p className="eyebrow">Field sales</p>
          <h1 className="page-title">Stores</h1>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-ghost" aria-expanded={reviewing} onClick={() => setReviewing((v) => !v)}>
            {reviewing ? 'Close review' : 'Review stores'}
            {!reviewing && reviewCount > 0 && <span className="badge badge-low" style={{ marginLeft: 8 }}>{num(reviewCount)}</span>}
          </button>
          <button type="button" className="btn btn-primary" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>{adding ? 'Close form' : 'Add store'}</button>
        </div>
      </header>

      {ok && <div role="status" className="banner-ok"><span>{ok}</span><button type="button" className="btn btn-ghost" onClick={() => setOk('')}>Dismiss</button></div>}
      {failure && <div role="alert" className="banner-err">{failure}</div>}

      {reviewing && <Review data={review} failure={reviewFailure} onOpen={open} onDistinct={distinct} />}

      {adding && (
        <form className="card" onSubmit={add} noValidate>
          <h2 className="h2">Add store</h2>
          <StoreFields f={f} set={set} fe={fe} prefix="n-" />
          {err && <div role="alert" className="banner-err">{err}</div>}
          <div className="actions">
            <button type="button" className="btn btn-ghost" onClick={() => { setAdding(false); setErr(''); setFe({}); }}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save store'}</button>
          </div>
        </form>
      )}

      <div className="split">
        <div className="main-col">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
            <div className="field" style={{ flex: '1 1 260px' }}>
              <label htmlFor="st-q" className="sr-only">Search stores</label>
              <input id="st-q" type="search" className="input" placeholder="Search by name, owner, phone or address" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, fontSize: 15 }}>
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} style={{ width: 20, height: 20 }} />
              Show inactive
            </label>
          </div>
          <div className="card" style={{ padding: 16 }}>
            {list === null ? <p className="empty">Loading stores…</p> : list.length === 0 ? (
              <p className="empty">{q ? 'No stores match your search.' : 'No stores yet. Add the first one.'}</p>
            ) : (
              <div className="table-wrap">
                <table className="tbl stores" style={{ minWidth: 520 }}>
                  <thead><tr>
                    <th scope="col">Store</th><th scope="col">Phone</th>
                    <th scope="col" className="num">Orders</th><th scope="col" className="num">Delivered</th>
                  </tr></thead>
                  <tbody>
                    {list.map((c) => (
                      <tr key={c.id} style={{ background: sel === c.id ? 'var(--accent-tint)' : undefined }}>
                        <td>
                          <button type="button" className="btn btn-ghost btn-sm" aria-current={sel === c.id} onClick={() => open(c.id)} style={linkBtn}>{c.name}</button>
                          <span style={{ marginLeft: 6 }}><LocChip c={c} /></span>
                          {c.mergedIntoId ? <span className="badge badge-none" style={{ marginLeft: 6 }}>Merged</span>
                            : !c.active && <span className="badge badge-none" style={{ marginLeft: 6 }}>Inactive</span>}
                          {(c.ownerName || c.address) && (
                            <span style={{ display: 'block', padding: '0 8px', fontSize: 13, color: 'var(--muted)' }}>
                              {[c.ownerName, c.address].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </td>
                        <td className="mono" style={{ whiteSpace: 'nowrap' }}>{c.phone || '—'}</td>
                        <td className="num">{num(c.orderCount)}</td>
                        <td className="num" style={{ whiteSpace: 'nowrap' }}>{pesoWhole(c.totalDelivered)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
        {sel && (
          <div className="side-col" style={{ flex: '1 1 380px' }}>
            <Detail key={sel + ':' + detailKey} id={sel} onChanged={changed} onOpen={open} onMerged={merged} />
          </div>
        )}
      </div>
    </>
  );
}
