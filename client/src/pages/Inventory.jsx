import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { useModal } from './Orders';
import { countDiff, outOfStockCount, restockPlan } from '../lib/stock';
import { num, packLabel, peso, unitPlural } from '../lib/format';
import '../styles/forms.css';
import '../styles/orders.css';

const listOf = (d) => (Array.isArray(d) ? d : d.items || []);

// One item: add stock received, or correct the count to what is on the shelf.
function StockDialog({ item, onClose, onDone }) {
  const ref = useModal(onClose);
  const [mode, setMode] = useState('add');
  const [text, setText] = useState('');
  const [fe, setFe] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const plan = restockPlan(mode, text, item.qtyOnHand);
  const unit = unitPlural(item.unit);

  async function submit(e) {
    e.preventDefault();
    if (plan.error) { setFe(plan.error); return; }
    if (plan.noChange) { onClose(); return; }
    setBusy(true); setErr(''); setFe('');
    try {
      const { data } = await api.post(`/items/${item.id}/restock`, { qty: plan.qty, reason: plan.reason });
      onDone(data.item);
    } catch (e2) {
      const a = apiError(e2);
      if (a.fields?.qty) setFe(a.fields.qty); else setErr(a.message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="stk-h" onSubmit={submit} noValidate>
        <h2 id="stk-h">Stock: {item.name}</h2>
        <p className="page-sub" style={{ margin: 0 }}>In the warehouse now: <strong className="mono">{num(item.qtyOnHand)} {unit}</strong></p>
        <div className="tabs" role="group" aria-label="What to do">
          <button type="button" className="pill" aria-pressed={mode === 'add'} onClick={() => { setMode('add'); setText(''); setFe(''); }}>Add stock</button>
          <button type="button" className="pill" aria-pressed={mode === 'count'} onClick={() => { setMode('count'); setText(''); setFe(''); }}>Correct the count</button>
        </div>
        <div className="field">
          <label htmlFor="stk-qty">{mode === 'add' ? `How many ${unit} were received? *` : `How many ${unit} are on the shelf now? *`}</label>
          <input id="stk-qty" data-autofocus className={'input mono' + (fe ? ' invalid' : '')} inputMode="numeric" autoComplete="off" value={text}
            onChange={(e) => { setText(e.target.value); setFe(''); }} aria-invalid={!!fe} aria-describedby="stk-qty-h" />
          <span id="stk-qty-h" className={fe ? 'err' : 'sub-note'} role={fe ? 'alert' : undefined}>
            {fe || (plan.error || plan.noChange ? (mode === 'add' ? 'Adds to what is there now.' : 'Replaces the quantity with what you counted.')
              : `After saving: ${num(plan.after)} ${unit}${mode === 'count' ? ` (${plan.qty > 0 ? '+' : ''}${num(plan.qty)})` : ''}`)}
          </span>
        </div>
        {err && <div role="alert" className="banner-err">{err}</div>}
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}

export default function Inventory() {
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null);
  const [failure, setFailure] = useState('');
  const seq = useRef(0);
  const { user } = useAuth();
  const canStock = can(user, 'stockEdit');
  const [dialog, setDialog] = useState(null);
  const [flash, setFlash] = useState('');
  // Bulk count mode: all items, typed counts keyed by item id.
  const [counting, setCounting] = useState(false);
  const [all, setAll] = useState(null);
  const [typed, setTyped] = useState({});
  const [saving, setSaving] = useState(false);
  const [countErr, setCountErr] = useState('');
  const inputs = useRef({});
  const [outCount, setOutCount] = useState(null);

  useEffect(() => {
    const my = ++seq.current;
    const t = setTimeout(() => {
      api.get('/items', { params: q.trim() ? { q: q.trim() } : {} })
        .then((r) => { if (my === seq.current) { setItems(listOf(r.data)); setFailure(''); } })
        .catch((e) => { if (my === seq.current) { setFailure(apiError(e).message); setItems((x) => x || []); } });
    }, items === null ? 0 : 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // Out-of-stock total across ALL items (the list above may be filtered).
  const loadOut = useCallback(() => {
    api.get('/items').then((r) => setOutCount(outOfStockCount(listOf(r.data)))).catch(() => {});
  }, []);
  useEffect(() => { loadOut(); }, [loadOut]);

  function reload() {
    seq.current++;
    return api.get('/items', { params: q.trim() ? { q: q.trim() } : {} })
      .then((r) => { setItems(listOf(r.data)); setFailure(''); })
      .catch((e) => setFailure(apiError(e).message));
  }

  function stockSaved(item) {
    setItems((list) => (list || []).map((x) => (x.id === item.id ? { ...x, ...item } : x)));
    setDialog(null);
    setFlash(`${item.name}: now ${num(item.qtyOnHand)} ${unitPlural(item.unit)} in the warehouse.`);
    loadOut();
  }

  function startCount() {
    setCountErr(''); setTyped({}); setAll(null); setCounting(true); setFlash('');
    api.get('/items')
      .then((r) => setAll(listOf(r.data)))
      .catch((e) => { setCountErr(apiError(e).message); setCounting(false); });
  }
  function leaveCount() { setCounting(false); setAll(null); setTyped({}); setCountErr(''); }

  const shown = useMemo(() => {
    if (!all) return [];
    const t = q.trim().toLowerCase();
    return t ? all.filter((i) => i.name.toLowerCase().includes(t) || (i.sku || '').toLowerCase().includes(t)) : all;
  }, [all, q]);
  const diff = useMemo(() => countDiff(all || [], typed), [all, typed]);

  async function saveCounts() {
    if (diff.bad.length) { setCountErr('Some counts are not whole numbers. Fix the rows marked in red.'); return; }
    if (!diff.rows.length) { setCountErr('Nothing changed yet. Type a count in at least one row.'); return; }
    setSaving(true); setCountErr('');
    try {
      const { data } = await api.post('/items/stock-count', { counts: diff.rows.map((r) => ({ itemId: r.itemId, qty: r.qty })) });
      leaveCount();
      setFlash(`Stock count saved: ${data.changed ?? diff.rows.length} item${(data.changed ?? diff.rows.length) === 1 ? '' : 's'} changed.`);
      await reload();
      loadOut();
    } catch (e) {
      const a = apiError(e);
      setCountErr(e?.response?.status === 409
        ? 'Stock changed while you were counting (a sale or delivery went through). Nothing was saved. Cancel, reload and count again.'
        : a.message);
    } finally { setSaving(false); }
  }

  const focusNext = (idx) => (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const next = shown[idx + 1];
    if (next) inputs.current[next.id]?.focus();
  };

  return (
    <div className="page-col">
      <header className="page-head" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <p className="eyebrow">Inventory</p>
          <h1 className="page-title">Items</h1>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canStock && !counting && <button type="button" className="btn btn-secondary" onClick={startCount}>Count stock</button>}
          {!counting && <Link to="/items/new" className="btn btn-primary">Add item</Link>}
        </div>
      </header>

      {flash && <div role="status" className="banner-ok">{flash}</div>}
      {outCount !== null && outCount > 0 && !counting && (
        <p className="page-sub" style={{ margin: 0 }}><span className="badge badge-out" style={{ fontFamily: 'var(--font-sans)' }}>{outCount} item{outCount === 1 ? '' : 's'} out of stock</span></p>
      )}

      {failure && <div role="alert" className="banner-err">{failure}</div>}

      <section className="card" aria-label="Items" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="field search-bar">
          <label htmlFor="inv-q">Search items</label>
          <input id="inv-q" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or SKU" autoComplete="off" />
        </div>
        {counting ? (
          all === null ? <p className="empty">Loading items…</p> : (
            <>
              <div className="banner-ok">
                <span>Type what is on the shelf in <strong>Counted</strong>. Leave a row blank to keep it as it is. Press Enter to go to the next row.</span>
                <span className="mono">{diff.rows.length} changed</span>
              </div>
              {countErr && <div role="alert" className="banner-err">{countErr}</div>}
              <div className="table-wrap">
                <table className="tbl tbl-cards" style={{ minWidth: 560 }}>
                  <thead><tr><th scope="col">Item</th><th scope="col" className="num">In system</th><th scope="col" className="num">Counted</th></tr></thead>
                  <tbody>
                    {shown.map((i, idx) => {
                      const bad = diff.bad.includes(i.id);
                      return (
                        <tr key={i.id}>
                          <td className="c-title"><strong style={{ fontWeight: 600 }}>{i.name}</strong>{i.sku && <span className="sub mono">{i.sku}</span>}</td>
                          <td data-label="In system" className="num" style={{ whiteSpace: 'nowrap' }}>{num(i.qtyOnHand)} {unitPlural(i.unit)}</td>
                          <td data-label="Counted" className="num">
                            <input ref={(el) => { inputs.current[i.id] = el; }} className={'input mono' + (bad ? ' invalid' : '')} style={{ maxWidth: 110, textAlign: 'right' }}
                              inputMode="numeric" autoComplete="off" aria-label={`Counted ${i.name}`} aria-invalid={bad}
                              value={typed[i.id] ?? ''} onChange={(e) => setTyped((t) => ({ ...t, [i.id]: e.target.value }))} onKeyDown={focusNext(idx)} />
                          </td>
                        </tr>
                      );
                    })}
                    {shown.length === 0 && <tr><td colSpan={3} className="empty">No items match your search.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div className="actions">
                <button type="button" className="btn btn-secondary" onClick={leaveCount} disabled={saving}>Cancel</button>
                <button type="button" className="btn btn-primary" onClick={saveCounts} disabled={saving}>{saving ? 'Saving…' : `Save counts (${diff.rows.length})`}</button>
              </div>
            </>
          )
        ) : items === null ? <p className="empty">Loading items…</p> : items.length === 0 ? (
          <p className="empty">{q.trim() ? 'No items match your search.' : 'No items yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="tbl tbl-cards" style={{ minWidth: 840 }}>
              <thead>
                <tr>
                  <th scope="col">Item</th><th scope="col" className="num">Warehouse</th><th scope="col" className="num">On trucks</th><th scope="col" className="num">Retail price</th>
                  <th scope="col">Packs</th><th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const low = i.qtyOnHand <= (i.reorderLevel || 0);
                  const cat = typeof i.category === 'string' ? i.category : i.category?.name;
                  return (
                    <tr key={i.id}>
                      <td className="c-title">
                        <strong style={{ fontWeight: 600 }}>{i.name}</strong>
                        <span className="sub">{cat || 'No category'}{i.sku && <> · <span className="mono">{i.sku}</span></>}</span>
                      </td>
                      <td data-label="Warehouse" className="num" style={{ whiteSpace: 'nowrap' }}>
                        {num(i.qtyOnHand)} {unitPlural(i.unit)}{' '}
                        {low && <span className={'badge ' + (i.qtyOnHand <= 0 ? 'badge-out' : 'badge-low')} style={{ fontFamily: 'var(--font-sans)', marginLeft: 6 }}>{i.qtyOnHand <= 0 ? 'Out' : 'Low'}</span>}
                      </td>
                      <td data-label="On trucks" className="num" style={{ whiteSpace: 'nowrap' }}>{num(i.onTruck)}</td>
                      <td data-label="Retail price" className="num" style={{ whiteSpace: 'nowrap' }}>{peso(i.sellingPrice)} / {i.unit}</td>
                      <td data-label="Packs" className="c-wide">
                        {i.packs?.length
                          ? i.packs.map((p) => <span key={p.id ?? p.packTypeId} className="mono" style={{ display: 'block', fontSize: 13, whiteSpace: 'nowrap' }}>{packLabel(p, i.unit)}</span>)
                          : <span className="muted">—</span>}
                      </td>
                      <td className="c-actions" style={{ textAlign: 'right' }}>
                        {canStock && <button type="button" className="btn btn-secondary btn-sm" style={{ marginRight: 6 }} aria-label={`Stock for ${i.name}`} onClick={() => setDialog({ item: i })}>Stock</button>}
                        <Link to={`/items/${i.id}/edit`} className="btn btn-secondary btn-sm" aria-label={`Edit ${i.name}`}>Edit</Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {dialog && <StockDialog item={dialog.item} onClose={() => setDialog(null)} onDone={stockSaved} />}
    </div>
  );
}
