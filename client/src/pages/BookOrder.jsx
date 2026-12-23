import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { num, packLabel, partsWithMoney, peso, unitPlural } from '../lib/format';
import { discountAmount, suggestUpsell } from '../lib/pricing';
import { DISCOUNTS, TERMS, termsLabel } from '../lib/terms';
import { VIA, priceCart } from '../lib/phoneOrders';
import { cutLabel } from '../lib/stock';
import '../styles/forms.css';
import '../styles/orders.css';

const norm = (i) => ({
  id: i.id,
  name: i.name,
  sku: i.sku,
  unit: i.unit,
  price: i.price ?? i.sellingPrice ?? 0,
  packs: (i.packs || []).map((p) => ({ packTypeId: p.packTypeId, name: p.name, size: p.size, price: p.price })),
  qtyOnHand: i.qtyOnHand ?? i.qty ?? 0,
  category: typeof i.category === 'string' ? i.category : i.category?.name || i.categoryName || '',
});
const listOf = (d) => (Array.isArray(d) ? d : d.items || []);
const OFFICE = 'office';

// Office staff book a phone order for a store and assign it to an agent.
export default function BookOrder() {
  const { user, settings } = useAuth();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const block = !!settings?.blockOutOfStock;
  const isManager = can(user, 'orderApprove');

  const [store, setStore] = useState(null);
  const [storeQ, setStoreQ] = useState('');
  const [storeHits, setStoreHits] = useState([]);
  const [agents, setAgents] = useState([]);
  const [agentSel, setAgentSel] = useState('');
  const [contact, setContact] = useState('');
  const [via, setVia] = useState('');
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [cart, setCart] = useState([]);
  const [pct, setPct] = useState(0);
  const [days, setDays] = useState(0);
  const [notes, setNotes] = useState('');
  const [uuid] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fields, setFields] = useState({});
  const [done, setDone] = useState(null); // order that had stock cuts
  const seq = useRef(0);
  const storeSeq = useRef(0);
  const doneRef = useRef(false);

  function pickStore(c) {
    setStore(c); setStoreQ(''); setStoreHits([]); setErr(''); setFields({});
    setContact(c.ownerName || '');
    setAgents([]); setAgentSel('');
    api.get('/orders/book-options', { params: { customerId: c.id } }).then((r) => {
      setAgents(r.data.agents || []);
      setAgentSel(r.data.defaultAgentId ? String(r.data.defaultAgentId) : '');
    }).catch((e) => setErr(apiError(e).message));
  }

  // ?store=<id> pre-selects the store.
  useEffect(() => {
    const id = Number(sp.get('store'));
    if (!id) return;
    api.get('/customers/' + id).then((r) => {
      const c = r.data.customer;
      if (c && c.active && !r.data.mergedInto) pickStore(c);
      else setErr('That store is inactive or was merged. Search for the store to keep.');
    }).catch((e) => setErr(apiError(e).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const term = storeQ.trim();
    if (!term) { setStoreHits([]); return undefined; }
    const my = ++storeSeq.current;
    const t = setTimeout(() => {
      api.get('/customers', { params: { q: term } }).then((r) => {
        if (my === storeSeq.current) setStoreHits((Array.isArray(r.data) ? r.data : r.data.customers || []).filter((c) => c.active !== false && !c.mergedIntoId).slice(0, 8));
      }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [storeQ]);

  useEffect(() => {
    const term = q.trim();
    if (!term) { setResults([]); return undefined; }
    const my = ++seq.current;
    const t = setTimeout(() => {
      api.get('/items', { params: { q: term } }).then((r) => {
        if (my === seq.current) setResults(listOf(r.data).map(norm));
      }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const blocked = (i) => block && i.qtyOnHand <= 0;
  function add(item) {
    setErr('');
    if (blocked(item)) return;
    setCart((c) => {
      const ex = c.find((l) => l.id === item.id);
      if (ex) return c.map((l) => (l.id === item.id ? { ...l, qtyOnHand: item.qtyOnHand, qty: l.qty + 1 } : l));
      return [...c, { ...item, qty: 1 }];
    });
    setQ(''); setResults([]);
  }
  async function onEnter(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    if (/^\d+$/.test(term)) {
      try {
        const { data } = await api.get('/items/by-sku/' + encodeURIComponent(term));
        const it = norm(data.item || data);
        if (blocked(it)) setErr(`${it.name} is out of stock.`); else add(it);
      } catch (er) { setErr(er.response?.status === 404 ? `No item with SKU ${term}.` : apiError(er).message); }
      return;
    }
    const first = results.find((r) => !blocked(r));
    if (first) add(first);
  }
  const setQty = (id, v) => setCart((c) => c.map((l) => (l.id === id ? { ...l, qty: v, draft: undefined } : l)));
  const typeQty = (id, v) => setCart((c) => c.map((l) => {
    if (l.id !== id) return l;
    const n = Math.floor(Number(v));
    if (v === '' || !(n >= 1)) return { ...l, draft: v };
    return { ...l, qty: n, draft: undefined };
  }));
  const remove = (id) => setCart((c) => c.filter((l) => l.id !== id));

  const { lines: priced, subtotal } = priceCart(cart, block);
  const discount = discountAmount(subtotal, pct);
  const total = subtotal - discount;
  const agentName = (a) => a.name || [a.firstName, a.lastName].filter(Boolean).join(' ');

  const problems = [];
  if (!store) problems.push('Pick the store.');
  if (!agentSel) problems.push('Pick who the order is for.');
  if (!contact.trim()) problems.push('Say who ordered.');
  if (!via) problems.push('Pick how they ordered.');
  if (priced.filter((l) => l.qty > 0).length === 0) problems.push('Add at least one item.');

  async function book(e) {
    e.preventDefault();
    if (busy || doneRef.current) return;
    if (problems.length) { setErr(problems[0]); return; }
    setBusy(true); setErr(''); setFields({});
    try {
      const body = {
        clientUuid: uuid,
        customerId: store.id,
        agentId: agentSel === OFFICE ? user.id : Number(agentSel),
        contactName: contact.trim(),
        contactVia: via,
        lines: priced.filter((l) => l.qty > 0).map((l) => ({ itemId: l.id, qty: l.qty })),
        notes: notes.trim() || null,
      };
      if (pct) body.discountRequested = pct;
      if (days) body.termsRequested = days;
      const { data } = await api.post('/orders', body);
      const order = data.order;
      doneRef.current = true;
      if (order.stockCuts?.length) { setDone(order); setBusy(false); return; }
      nav(`/orders?open=${order.id}`);
    } catch (e2) {
      const x = apiError(e2);
      setErr(x.message); setFields(x.fields || {});
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="page-col">
        <header className="page-head"><p className="eyebrow">Field sales</p><h1 className="page-title">Order #{done.id} booked</h1></header>
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div role="status" className="banner-ok"><span>The order was saved, but some lines were changed because of stock:</span></div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {done.stockCuts.map((c) => <li key={c.itemId}>{cutLabel(c, unitPlural)}</li>)}
          </ul>
          <p className="page-sub" style={{ margin: 0 }}>Tell the store about the lines that were cut.</p>
          <div className="actions"><Link className="btn btn-primary" to={`/orders?open=${done.id}`}>Open the order</Link></div>
        </div>
      </div>
    );
  }

  const fe = (k) => fields[k] && <span className="err" role="alert">{fields[k]}</span>;
  return (
    <form className="page-col" onSubmit={book} noValidate>
      <header className="page-head">
        <p className="eyebrow">Field sales</p>
        <h1 className="page-title">Book a phone order</h1>
        <p className="page-sub">For a store that called, texted or messaged to order. The order is delivered like any other.</p>
      </header>
      {err && <div role="alert" className="banner-err">{err}</div>}

      <div className="split">
        <div style={{ flex: '2 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} aria-label="Who is ordering">
            <div className="field">
              <label htmlFor="bk-store">Store *</label>
              {store ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <strong>{store.name}</strong>
                  <span className="muted" style={{ fontSize: 14 }}>{[store.ownerName, store.address].filter(Boolean).join(' · ')}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setStore(null); setAgents([]); setAgentSel(''); }}>Change store</button>
                </div>
              ) : (
                <>
                  <input id="bk-store" type="search" className={'input' + (fields.customerId ? ' invalid' : '')} value={storeQ} onChange={(e) => setStoreQ(e.target.value)} autoComplete="off" placeholder="Search stores by name" />
                  {storeHits.length > 0 && (
                    <ul className="results" aria-label="Stores">
                      {storeHits.map((c) => (
                        <li key={c.id}>
                          <button type="button" className="result-btn" onClick={() => pickStore(c)}>
                            <span><strong>{c.name}</strong><br /><span className="meta">{[c.ownerName, c.address].filter(Boolean).join(' · ') || 'No details'}</span></span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {fe('customerId')}
                </>
              )}
            </div>

            <div className="field">
              <label htmlFor="bk-agent">For agent *</label>
              <select id="bk-agent" className={'select' + (fields.agentId ? ' invalid' : '')} value={agentSel} disabled={!store} onChange={(e) => setAgentSel(e.target.value)}>
                <option value="">{store ? 'Pick an agent' : 'Pick a store first'}</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{agentName(a)}</option>)}
                <option value={OFFICE}>Office (me)</option>
              </select>
              <span className="muted" style={{ fontSize: 13 }}>The agent sees this order on their tablet. Pick the agent who covers this store.</span>
              {fe('agentId')}
            </div>

            <div className="field">
              <label htmlFor="bk-contact">Ordered by *</label>
              <input id="bk-contact" className={'input' + (fields.contactName ? ' invalid' : '')} maxLength={80} value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Name of the person who ordered" />
              {fe('contactName')}
            </div>

            <div className="field">
              <span className="label" id="bk-via-l">How *</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} role="group" aria-labelledby="bk-via-l">
                {VIA.map(([id, label]) => (
                  <button key={id} type="button" className="pill" aria-pressed={via === id} onClick={() => setVia(id)}>{label}</button>
                ))}
              </div>
              {fe('contactVia')}
            </div>
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }} aria-label="Items">
            <div className="field">
              <label htmlFor="bk-scan">Items: scan a barcode or search</label>
              <input id="bk-scan" type="text" className="input mono" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onEnter} autoComplete="off" placeholder="Scan or type" />
            </div>
            {results.length > 0 && (
              <ul className="results" aria-label="Search results">
                {results.map((i) => (
                  <li key={i.id}>
                    <button type="button" className="result-btn" disabled={blocked(i)} onClick={() => add(i)}>
                      <span><strong>{i.name}</strong><br /><span className="meta">{i.category || 'No category'}</span></span>
                      <span style={{ textAlign: 'right' }}>
                        <span className="mono">{peso(i.price)}</span>{i.packs.length > 0 && <span className="meta mono"> / {i.unit}</span>}<br />
                        {i.packs.map((p) => <span key={p.packTypeId} className="meta mono" style={{ display: 'block' }}>{packLabel(p, i.unit).replace(' · ', ' ')}</span>)}
                        <span className="meta">{blocked(i) ? 'Out of stock' : `${num(i.qtyOnHand)} in stock`}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {cart.length === 0 ? <p className="page-sub" style={{ margin: 0 }}>No items yet.</p> : (
              <div className="table-wrap">
                <table className="tbl tbl-cards">
                  <thead><tr><th scope="col">Item</th><th scope="col" className="num">Retail price</th><th scope="col">Qty</th><th scope="col" className="num">Total</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
                  <tbody>
                    {priced.map((l) => {
                      const up = suggestUpsell(l.qty, l.price, l.packs);
                      const over = block && l.qty >= l.cap;
                      return (
                        <tr key={l.id}>
                          <td className="c-title" style={{ minWidth: 220 }}>
                            {l.name}
                            <span className="sub-note">{num(l.qtyOnHand)} in stock{block && l.qtyOnHand <= 0 ? ' · Out of stock' : ''}</span>
                            {l.packs.length > 0 && l.qty > 0 && <span className="sub-note">{partsWithMoney(l.r.parts, l.unit)}</span>}
                            {up && (!block || l.qty + up.addQty <= l.cap) && (
                              <span className="upsell">
                                <span>Add {up.addQty} {unitPlural(l.unit)} → pay {peso(up.saving)} less</span>
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQty(l.id, l.qty + up.addQty)}>Add</button>
                              </span>
                            )}
                          </td>
                          <td data-label="Retail price" className="num">{peso(l.price)}</td>
                          <td data-label="Qty" className="c-wide">
                            <div className="stepper">
                              <button type="button" className="btn btn-secondary btn-icon" aria-label={`Decrease ${l.name}`} disabled={l.qty <= 1} onClick={() => setQty(l.id, l.qty - 1)}>−</button>
                              <input type="number" className="input mono" aria-label={`Quantity of ${l.name}`} min="1" max={block ? l.cap : undefined} value={cart.find((c) => c.id === l.id)?.draft ?? l.qty}
                                onChange={(e) => typeQty(l.id, e.target.value)} onBlur={() => setCart((c) => c.map((x) => (x.id === l.id ? { ...x, qty: Math.max(1, l.qty), draft: undefined } : x)))} />
                              <button type="button" className="btn btn-secondary btn-icon" aria-label={`Increase ${l.name}`} disabled={over} onClick={() => setQty(l.id, l.qty + 1)}>+</button>
                            </div>
                          </td>
                          <td data-label="Total" className="num">{peso(l.r.total)}</td>
                          <td className="c-corner"><button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(l.id)} aria-label={`Remove ${l.name}`}>Remove</button></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {fe('lines')}
            {block && <p className="page-sub" style={{ margin: 0 }}>Out-of-stock items can't be added, and quantities can't go above what is in stock.</p>}
          </section>
        </div>

        <aside className="card" style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }} aria-label="Order summary">
          <span className="eyebrow">Summary</span>
          <div className="approval-box" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="pick-row" role="group" aria-label="Discount">
              <span className="lbl">Discount</span>
              {[0, ...DISCOUNTS].map((v) => <button key={v} type="button" className="pill" aria-pressed={pct === v} onClick={() => setPct(v)}>{v ? `${v}%` : 'None'}</button>)}
            </div>
            <div className="pick-row" role="group" aria-label="Payment">
              <span className="lbl">Payment</span>
              {[0, ...TERMS].map((v) => <button key={v} type="button" className="pill" aria-pressed={days === v} onClick={() => setDays(v)}>{termsLabel(v)}</button>)}
            </div>
            {(pct > 0 || days > 0) && (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                {isManager
                  ? 'As a manager, your choice is approved at once.'
                  : 'A manager has to approve this discount or payment term. The order waits until they do.'}
              </p>
            )}
            {fe('terms')}
          </div>
          <div className="field">
            <label htmlFor="bk-notes">Notes</label>
            <textarea id="bk-notes" className="textarea" rows="3" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </div>
          {pct > 0 && (
            <div className="sums"><span>Subtotal</span><span className="mono">{peso(subtotal)}</span><span>Discount {pct}% (if approved)</span><span className="mono">−{peso(discount)}</span></div>
          )}
          <div><span className="label">Total</span><div className="big-num">{peso(total)}</div></div>
          {problems.length > 0 && cart.length > 0 && <p className="muted" style={{ margin: 0, fontSize: 13 }}>{problems[0]}</p>}
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Book order'}</button>
          <Link className="btn btn-ghost" to="/orders">Cancel</Link>
        </aside>
      </div>
    </form>
  );
}
