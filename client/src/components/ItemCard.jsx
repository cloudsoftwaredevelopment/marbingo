import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { useModal } from '../pages/Orders';
import StackedAreaChart from './StackedAreaChart';
import { stockStatus } from '../lib/stock';
import { changeText, dateTime, historyLabel, lastOrderNote, personName, signed } from '../lib/itemHistory';
import { num, peso, pesoCompact, pesoWhole, unitPlural } from '../lib/format';
import '../styles/items.css';

const RANGES = [['30d', '30 days'], ['12w', '12 weeks'], ['12m', '12 months']];
// Colours checked for colour-blind safety side by side, in this order. Keep the order.
const LAYERS = { counter: ['Counter', '#1F7A56'], visit: ['Store visits', '#C77F12'], phone: ['Phone orders', '#3A6FC4'], truck: ['Truck', '#A8456E'] };

function Sales({ item }) {
  const [range, setRange] = useState('12w');
  const [money, setMoney] = useState(true);
  const [table, setTable] = useState(false);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const unit = unitPlural(item.unit);

  useEffect(() => {
    let live = true;
    setErr('');
    api.get(`/items/${item.id}/sales`, { params: { range } })
      .then((r) => { if (live) setData(r.data); })
      .catch((e) => { if (live) setErr(apiError(e).message); });
    return () => { live = false; };
  }, [item.id, range]);

  const series = useMemo(() => (data ? data.series.map((s) => ({
    key: s.key, label: LAYERS[s.key][0], color: LAYERS[s.key][1], values: money ? s.value : s.qty,
  })) : []), [data, money]);
  const sum = (a) => a.reduce((n, v) => n + v, 0);
  const total = sum(series.map((s) => sum(s.values)));
  const fmt = money ? pesoWhole : (n) => `${num(n)} ${unit}`;
  const rangeName = RANGES.find(([id]) => id === range)[1];

  return (
    <section aria-labelledby="ic-sales" className="ic-block">
      <div className="ic-head">
        <h3 id="ic-sales">Sales</h3>
        <div className="tabs" role="group" aria-label="Period">
          {RANGES.map(([id, label]) => <button key={id} type="button" className="pill" aria-pressed={range === id} onClick={() => setRange(id)}>{label}</button>)}
        </div>
        <div className="tabs" role="group" aria-label="Show sales in">
          <button type="button" className="pill" aria-pressed={money} onClick={() => setMoney(true)}>Pesos</button>
          <button type="button" className="pill" aria-pressed={!money} onClick={() => setMoney(false)}>Quantity</button>
        </div>
      </div>
      {err ? <div role="alert" className="banner-err">{err}</div> : !data ? <p className="empty">Loading sales…</p> : (
        <div style={{ opacity: data.range === range ? 1 : 0.5 }}>
          {total === 0 ? <p className="empty">No sales in the last {rangeName}.</p> : (
            <>
              <p className="ic-total"><strong>{fmt(total)}</strong> in the last {rangeName}</p>
              <ul className="legend">
                {series.map((s) => <li key={s.key}><i style={{ background: s.color }} />{s.label} <b>{fmt(sum(s.values))}</b></li>)}
              </ul>
              {table ? (
                <div className="table-wrap ic-scroll" tabIndex={0} role="group" aria-label="Sales table">
                  <table className="tbl" style={{ minWidth: 520 }}>
                    <thead><tr><th scope="col">Period</th>{series.map((s) => <th key={s.key} scope="col" className="num">{s.label}</th>)}<th scope="col" className="num">Total</th></tr></thead>
                    <tbody>
                      {data.buckets.map((b, i) => (
                        <tr key={b.label}>
                          <td>{b.label}{b.current && ' (so far)'}</td>
                          {series.map((s) => <td key={s.key} className="num">{money ? pesoWhole(s.values[i]) : num(s.values[i])}</td>)}
                          <td className="num"><strong>{money ? pesoWhole(sum(series.map((s) => s.values[i]))) : num(sum(series.map((s) => s.values[i])))}</strong></td>
                        </tr>
                      )).reverse()}
                    </tbody>
                  </table>
                </div>
              ) : (
                <StackedAreaChart title={`Sales of ${item.name}, last ${rangeName}`} points={data.buckets} series={series} fmt={fmt} fmtAxis={money ? pesoCompact : num} minStep={money ? 100 : 1} />
              )}
              <div className="ic-foot">
                <span className="sub-note">The last point is still in progress.{money && ' Pesos are before order discounts, as in Sales by item.'}</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setTable((t) => !t)}>{table ? 'Show as graph' : 'Show as table'}</button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}

// Everything about one item: stock, who touched it last, the last store that ordered it, its sales and its history.
export default function ItemCard({ item, canStock, onStock, onClose }) {
  const ref = useModal(onClose);
  const [info, setInfo] = useState(null);
  const [rows, setRows] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const unit = unitPlural(item.unit);
  const status = stockStatus(item);

  function load(offset) {
    setBusy(true); setErr('');
    api.get(`/items/${item.id}/activity`, { params: { offset } })
      .then(({ data }) => {
        if (!live.current) return;
        setInfo(data);
        // Something new may have been logged since the first page, which shifts the pages: never list a row twice.
        setRows((old) => (offset ? [...old, ...data.history.filter((h) => !old.some((o) => o.key === h.key))] : data.history));
      })
      .catch((e) => { if (live.current) setErr(apiError(e).message); })
      .finally(() => { if (live.current) setBusy(false); });
  }
  // The card is remounted for each item (key in Inventory.jsx), so this runs once.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { live.current = true; load(0); return () => { live.current = false; }; }, []);

  const touch = info?.lastTouch;
  const order = info?.lastOrder;
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="modal item-card" role="dialog" aria-modal="true" aria-labelledby="ic-h">
        <header className="ic-top">
          {item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span className="ph" aria-hidden="true">{item.name.trim()[0]?.toUpperCase()}</span>}
          <div className="ic-name">
            <h2 id="ic-h">{item.name}</h2>
            <span className="muted">{item.category?.name || 'No category'}{item.sku && <> · <span className="mono">{item.sku}</span></>}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" data-autofocus onClick={onClose}>×</button>
        </header>

        <dl className="ic-facts">
          <div>
            <dt>Warehouse</dt>
            <dd className="mono">{num(item.qtyOnHand)} {unit} {status !== 'ok' && <span className={'badge ' + (status === 'out' ? 'badge-out' : 'badge-low')}>{status === 'out' ? 'Out' : 'Low'}</span>}</dd>
          </div>
          <div><dt>On trucks</dt><dd className="mono">{num(item.onTruck)} {unit}</dd></div>
          <div><dt>Retail price</dt><dd className="mono">{peso(item.sellingPrice)} / {item.unit}</dd></div>
        </dl>
        <div className="row-actions">
          {canStock && <button type="button" className="btn btn-secondary btn-sm" onClick={onStock}>Stock</button>}
          <Link to={`/items/${item.id}/edit`} className="btn btn-secondary btn-sm">Edit</Link>
        </div>

        {err && <div role="alert" className="banner-err">{err}</div>}
        {info && (
          <div className="grid-fit" style={{ '--min': '240px', gap: 12 }}>
            <div className="margin-box">
              <span className="t">Last touched by</span>
              <strong>{personName(touch.by)}</strong>
              <span className="muted">{historyLabel(touch)} · {dateTime(touch.at)}</span>
            </div>
            <div className="margin-box">
              <span className="t">Last store that ordered</span>
              {order ? (
                <>
                  <strong>{order.store}</strong>
                  <span className="muted">{num(order.qty)} {unit} · {lastOrderNote(order)} · {dateTime(order.at)}</span>
                </>
              ) : <span className="muted">No orders yet.</span>}
            </div>
          </div>
        )}

        <Sales item={item} />

        <section aria-labelledby="ic-hist" className="ic-block">
          <h3 id="ic-hist">Stock history</h3>
          {!info ? !err && <p className="empty">Loading history…</p> : (
            <>
              <ol className="ic-hist">
                {rows.map((h) => (
                  <li key={h.key}>
                    <div className="what">
                      <strong>{historyLabel(h)}</strong>
                      {(h.changes || []).map((c) => <span key={c.field}>{changeText(c)}</span>)}
                      <span className="muted">{personName(h.by)} · {dateTime(h.at)}</span>
                    </div>
                    {h.change !== null && (
                      <div className="qty mono">
                        <strong>{signed(h.change)}</strong>
                        <span className="muted">{num(h.after)} {unit} after</span>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              {info.more
                ? <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => load(rows.length)}>{busy ? 'Loading…' : 'Show older'}</button>
                : <p className="sub-note">Warehouse stock only: truck sales are in the graph above. Edits are listed from the day this history was added.</p>}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
