import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { useModal } from './Orders';
import ItemCard from '../components/ItemCard';
import QtyInput from '../components/QtyInput';
import { countDiff, filterItems, itemSummary, restockPlan, stockStatus } from '../lib/stock';
import { joinQty, levelsOf, splitText } from '../lib/packaging';
import { num, packLabel, peso, unitPlural } from '../lib/format';
import '../styles/forms.css';
import '../styles/orders.css';
import '../styles/items.css';

const listOf = (d) => (Array.isArray(d) ? d : d.items || []);

// "190 pcs", and for an item packed by the case "190 pcs (47 CS + 2 PC)".
const stockText = (qty, item) => `${num(qty)} ${unitPlural(item.unit)}${item.casePcs ? ` (${splitText(qty, item)})` : ''}`;

// The Packs column: priced packs, and a case or inner box that has no price of its own.
const packLines = (i) => [
  ...levelsOf(i).filter((l) => l.key !== 'pc' && !(i.packs || []).some((p) => p.code === l.label))
    .map((l) => `${l.key === 'cs' ? 'Case' : 'Inner box'} ${num(l.size)} ${unitPlural(i.unit)}`),
  ...(i.packs || []).map((p) => packLabel(p, i.unit)),
];

// One item: add stock received, or correct the count to what is on the shelf.
function StockDialog({ item, onClose, onDone }) {
  const ref = useModal(onClose);
  const [mode, setMode] = useState('add');
  const [typed, setTyped] = useState({});
  const [fe, setFe] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const plan = restockPlan(mode, joinQty(typed, item), item.qtyOnHand);
  const unit = item.casePcs ? '' : unitPlural(item.unit) + ' '; // packed by the case: the boxes name their own unit
  const ask = mode === 'add' ? `How many ${unit}were received? *` : `How many ${unit}are on the shelf now? *`;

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
        <p className="page-sub" style={{ margin: 0 }}>In the warehouse now: <strong className="mono">{stockText(item.qtyOnHand, item)}</strong></p>
        <div className="tabs" role="group" aria-label="What to do">
          <button type="button" className="pill" aria-pressed={mode === 'add'} onClick={() => { setMode('add'); setTyped({}); setFe(''); }}>Add stock</button>
          <button type="button" className="pill" aria-pressed={mode === 'count'} onClick={() => { setMode('count'); setTyped({}); setFe(''); }}>Correct the count</button>
        </div>
        <div className="field">
          <label htmlFor="stk-qty">{ask}</label>
          <QtyInput id="stk-qty" autoFocus item={item} value={typed} onChange={(v) => { setTyped(v); setFe(''); }} label={ask.replace(/ \*$/, '')} invalid={!!fe} describedBy="stk-qty-h" />
          <span id="stk-qty-h" className={fe ? 'err' : 'sub-note'} role={fe ? 'alert' : undefined}>
            {fe || (plan.error || plan.noChange ? (mode === 'add' ? 'Adds to what is there now.' : 'Replaces the quantity with what you counted.')
              : `After saving: ${stockText(plan.after, item)}${mode === 'count' ? `, ${plan.qty > 0 ? '+' : ''}${num(plan.qty)}` : ''}`)}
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

const NO_FILTER = { status: null, categoryId: null };

export default function Inventory() {
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null); // every item; search and the boxes narrow it in the browser
  const [cats, setCats] = useState(null);
  const [filter, setFilter] = useState(NO_FILTER);
  const [catsOpen, setCatsOpen] = useState(false);
  const [failure, setFailure] = useState('');
  const seq = useRef(0);
  const { user } = useAuth();
  const canStock = can(user, 'stockEdit');
  const [card, setCard] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [flash, setFlash] = useState('');
  // Bulk count mode: typed counts ({ cs, ib, pc }) keyed by item id. It starts from freshly loaded quantities.
  const [counting, setCounting] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [typed, setTyped] = useState({});
  const [saving, setSaving] = useState(false);
  const [countErr, setCountErr] = useState('');

  // Resolves to true when the list on screen is up to date.
  const load = useCallback(() => {
    const my = ++seq.current;
    return api.get('/items')
      .then((r) => { if (my === seq.current) { setItems(listOf(r.data)); setFailure(''); } return true; })
      .catch((e) => { if (my === seq.current) { setFailure(apiError(e).message); setItems((x) => x || []); } return false; });
  }, []);
  useEffect(() => {
    load();
    api.get('/categories').then((r) => setCats(r.data)).catch(() => {}); // without it the box counts the categories in use
  }, [load]);

  function stockSaved(item) {
    setItems((list) => (list || []).map((x) => (x.id === item.id ? { ...x, ...item } : x)));
    setDialog(null);
    setFlash(`${item.name}: now ${stockText(item.qtyOnHand, item)} in the warehouse.`);
  }

  function startCount() {
    setCountErr(''); setTyped({}); setFresh(false); setCounting(true); setFlash('');
    load().then((ok) => (ok ? setFresh(true) : setCounting(false)));
  }
  function leaveCount() { setCounting(false); setTyped({}); setCountErr(''); }

  const all = useMemo(() => items || [], [items]);
  const summary = useMemo(() => itemSummary(all), [all]);
  const shown = useMemo(() => filterItems(all, { q, ...(counting ? NO_FILTER : filter) }), [all, q, counting, filter]);
  const catList = useMemo(() => {
    const used = new Map(all.map((i) => [i.category?.id ?? 'none', { id: i.category?.id ?? 'none', name: i.category?.name || 'No category' }]));
    const known = cats || [...used.values()].filter((c) => c.id !== 'none');
    return [...known, ...(used.has('none') ? [used.get('none')] : [])]
      .map((c) => ({ id: c.id, name: c.name, count: all.filter((i) => (i.category?.id ?? 'none') === c.id).length }));
  }, [all, cats]);
  const categoryTotal = catList.filter((c) => c.id !== 'none').length;
  const chosen = catList.find((c) => c.id === filter.categoryId);

  const pickStatus = (status) => setFilter((f) => ({ ...f, status: f.status === status ? null : status }));
  const pickCategory = (id) => setFilter((f) => ({ ...f, categoryId: f.categoryId === id ? null : id }));
  const catsShown = catsOpen || !!chosen;
  function toggleCats() { setCatsOpen(!catsShown); setFilter((f) => ({ ...f, categoryId: null })); }
  function showAll() { setFilter(NO_FILTER); setCatsOpen(false); setQ(''); }

  // The whole row opens the card; its own buttons and links keep their job, and so does selecting text to copy.
  function rowClick(e, item) {
    if (e.target.closest('a, button:not(.row-open)') || (!e.target.closest('button') && String(window.getSelection()))) return;
    e.currentTarget.querySelector('.row-open').focus(); // closing the card puts the focus back here
    setCard(item);
  }

  const counted = useMemo(() => Object.fromEntries(all.filter((i) => typed[i.id]).map((i) => [i.id, joinQty(typed[i.id], i)])), [all, typed]);
  const diff = useMemo(() => countDiff(all, counted), [all, counted]);

  async function saveCounts() {
    if (diff.bad.length) { setCountErr('Some counts are not whole numbers. Fix the rows marked in red.'); return; }
    if (!diff.rows.length) { setCountErr('Nothing changed yet. Type a count in at least one row.'); return; }
    setSaving(true); setCountErr('');
    try {
      const { data } = await api.post('/items/stock-count', { counts: diff.rows.map((r) => ({ itemId: r.itemId, qty: r.qty })) });
      leaveCount();
      setFlash(`Stock count saved: ${data.changed ?? diff.rows.length} item${(data.changed ?? diff.rows.length) === 1 ? '' : 's'} changed.`);
      await load();
    } catch (e) {
      const a = apiError(e);
      setCountErr(e?.response?.status === 409
        ? 'Stock changed while you were counting (a sale or delivery went through). Nothing was saved. Cancel, reload and count again.'
        : a.message);
    } finally { setSaving(false); }
  }

  function focusNext(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const boxes = [...e.currentTarget.closest('table').querySelectorAll('input')];
    boxes[boxes.indexOf(e.currentTarget) + 1]?.focus();
  }

  return (
    <div className="page-col">
      <header className="page-head" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <p className="eyebrow">Inventory</p>
          <h1 className="page-title">Items</h1>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!counting && <Link to="/items/summary" className="btn btn-secondary">Inventory Summary</Link>}
          {canStock && !counting && <button type="button" className="btn btn-secondary" onClick={startCount}>Count stock</button>}
          {!counting && <Link to="/items/new" className="btn btn-primary">Add item</Link>}
        </div>
      </header>

      {flash && <div role="status" className="banner-ok">{flash}</div>}
      {failure && <div role="alert" className="banner-err">{failure}</div>}

      <section className="card" aria-label="Items" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="field search-bar">
          <label htmlFor="inv-q">Search items</label>
          <input id="inv-q" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or SKU" autoComplete="off" />
        </div>
        {items !== null && !counting && (
          <>
            <div className="stat-row" role="group" aria-label="Totals. Press one to filter the list.">
              <button type="button" className="stat" aria-pressed={!filter.status && filter.categoryId === null} onClick={showAll}>
                <span className="t">Total products</span><span className="v">{num(summary.total)}</span>
              </button>
              <button type="button" className="stat" aria-pressed={filter.status === 'low'} onClick={() => pickStatus('low')}>
                <span className="t">Low stock</span><span className="v">{num(summary.low)}</span>
                {summary.noLevels && summary.total > 0 && <span className="s">No reorder levels set yet</span>}
              </button>
              <button type="button" className="stat" aria-pressed={filter.status === 'out'} onClick={() => pickStatus('out')}>
                <span className="t">Out of stock</span><span className="v">{num(summary.out)}</span>
              </button>
              <button type="button" className="stat" aria-expanded={catsShown} onClick={toggleCats}>
                <span className="t">Categories</span><span className="v">{num(categoryTotal)}</span>
                {chosen && <span className="s">{chosen.name}</span>}
              </button>
            </div>
            {catsShown && <div className="tabs" role="group" aria-label="Category">
              {catList.map((c) => (
                <button key={c.id} type="button" className="pill" aria-pressed={filter.categoryId === c.id} onClick={() => pickCategory(c.id)}>{c.name}<span className="cnt">{num(c.count)}</span></button>
              ))}
              {!catList.length && <span className="muted">No categories yet.</span>}
            </div>}
            <p className="page-sub" role="status" style={{ margin: 0 }}>{shown.length < all.length ? `Showing ${num(shown.length)} of ${num(all.length)} items` : `Showing all ${num(all.length)} items`}</p>
          </>
        )}
        {counting ? (
          !fresh ? <p className="empty">Loading items…</p> : (
            <>
              <div className="banner-ok">
                <span>Type what is on the shelf in <strong>Counted</strong>. Leave a row blank to keep it as it is. Press Enter to go to the next box.</span>
                <span className="mono">{diff.rows.length} changed</span>
              </div>
              {countErr && <div role="alert" className="banner-err">{countErr}</div>}
              <div className="table-wrap">
                <table className="tbl tbl-cards" style={{ minWidth: 560 }}>
                  <thead><tr><th scope="col">Item</th><th scope="col" className="num">In system</th><th scope="col" className="num">Counted</th></tr></thead>
                  <tbody>
                    {shown.map((i) => {
                      const bad = diff.bad.includes(i.id);
                      return (
                        <tr key={i.id}>
                          <td className="c-title"><strong style={{ fontWeight: 600 }}>{i.name}</strong>{i.sku && <span className="sub mono">{i.sku}</span>}</td>
                          <td data-label="In system" className="num" style={{ whiteSpace: 'nowrap' }}>{num(i.qtyOnHand)} {unitPlural(i.unit)}{i.casePcs && <span className="sub">{splitText(i.qtyOnHand, i)}</span>}</td>
                          <td data-label="Counted" className="num c-wide">
                            <QtyInput item={i} value={typed[i.id]} onChange={(v) => setTyped((t) => ({ ...t, [i.id]: v }))} label={`Counted ${i.name}`} invalid={bad} onKeyDown={focusNext} />
                            {i.casePcs && counted[i.id] > 0 && <span className="sub">= {num(counted[i.id])} {unitPlural(i.unit)}</span>}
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
        ) : items === null ? <p className="empty">Loading items…</p> : shown.length === 0 ? (
          <p className="empty">{!all.length ? 'No items yet.' : filter.status || chosen ? 'No items match. Press Total products to see everything.' : 'No items match your search.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="tbl tbl-cards items" style={{ minWidth: 840 }}>
              <thead>
                <tr>
                  <th scope="col">Item</th><th scope="col" className="num">Warehouse</th><th scope="col" className="num">On trucks</th><th scope="col" className="num">Retail price</th>
                  <th scope="col">Packs</th><th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((i) => {
                  const status = stockStatus(i);
                  const cat = typeof i.category === 'string' ? i.category : i.category?.name;
                  return (
                    <tr key={i.id} onClick={(e) => rowClick(e, i)}>
                      <td className="c-title">
                        <button type="button" className="row-open" aria-haspopup="dialog">{i.name}</button>
                        <span className="sub">{cat || 'No category'}{i.sku && <> · <span className="mono">{i.sku}</span></>}</span>
                      </td>
                      <td data-label="Warehouse" className="num" style={{ whiteSpace: 'nowrap' }}>
                        {num(i.qtyOnHand)} {unitPlural(i.unit)}{' '}
                        {status !== 'ok' && <span className={'badge ' + (status === 'out' ? 'badge-out' : 'badge-low')} style={{ fontFamily: 'var(--font-sans)', marginLeft: 6 }}>{status === 'out' ? 'Out' : 'Low'}</span>}
                      </td>
                      <td data-label="On trucks" className="num" style={{ whiteSpace: 'nowrap' }}>{num(i.onTruck)}</td>
                      <td data-label="Retail price" className="num" style={{ whiteSpace: 'nowrap' }}>{peso(i.sellingPrice)} / {i.unit}</td>
                      <td data-label="Packs" className="c-wide">
                        {packLines(i).map((t) => <span key={t} className="mono" style={{ display: 'block', fontSize: 13, whiteSpace: 'nowrap' }}>{t}</span>)}
                        {!packLines(i).length && <span className="muted">—</span>}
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
      {card && <ItemCard key={card.id} item={card} canStock={canStock} onClose={() => setCard(null)} onStock={() => { setDialog({ item: card }); setCard(null); }} />}
      {dialog && <StockDialog item={dialog.item} onClose={() => setDialog(null)} onDone={stockSaved} />}
    </div>
  );
}
