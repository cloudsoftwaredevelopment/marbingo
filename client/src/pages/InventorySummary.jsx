import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { summaryRows } from '../lib/packaging';
import { dateTime } from '../lib/itemHistory';
import { num, peso, unitPlural } from '../lib/format';
import '../styles/forms.css';
import '../styles/summary.css';

const count = (n) => (n === null ? '—' : num(n));

function Heading({ asOf }) {
  return (
    <div className="sum-brand">
      <img src="/logo.png" alt="" width="72" height="72" />
      <span className="nm">Mamarbz</span>
      <h1>Inventory Summary</h1>
      <p>{asOf ? `As of ${dateTime(asOf)}` : 'Loading…'}</p>
    </div>
  );
}

function SummaryTable({ rows, total }) {
  return (
    <table className="tbl tbl-cards sum-table">
      <thead>
        <tr>
          <th scope="col">SKU</th><th scope="col">Item name</th>
          <th scope="col" className="num"><abbr title="Cases">CS</abbr></th><th scope="col" className="num"><abbr title="Inner boxes">IB</abbr></th>
          <th scope="col" className="num"><abbr title="Pieces">PC</abbr></th><th scope="col" className="num">Total cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td data-label="SKU" className="mono sku">{r.sku || '—'}</td>
            <td className="c-title">{r.name}</td>
            <td data-label="CS" className="num">{count(r.cs)}</td>
            <td data-label="IB" className="num">{count(r.ib)}</td>
            <td data-label="PC" className="num">{num(r.pc)}{r.unit !== 'pc' && ` ${unitPlural(r.unit)}`}</td>
            <td data-label="Total cost" className="num cost">{r.cost === null ? 'No cost price' : peso(r.cost)}</td>
          </tr>
        ))}
        {/* A body row, not a tfoot: browsers repeat a tfoot on every printed page. */}
        <tr className="grand"><th scope="row" colSpan={5}>Grand total</th><td className="num">{peso(total)}</td></tr>
      </tbody>
    </table>
  );
}

// Warehouse stock of every item as cases, inner boxes and pieces, at cost price. Opened from the Items page.
export default function InventorySummary() {
  const [items, setItems] = useState(null);
  const [asOf, setAsOf] = useState(null);
  const [failure, setFailure] = useState('');
  const [inStockOnly, setInStockOnly] = useState(false);

  useEffect(() => {
    let live = true;
    api.get('/items')
      .then((r) => { if (live) { setItems(r.data); setAsOf(new Date()); } })
      .catch((e) => { if (live) setFailure(apiError(e).message); });
    return () => { live = false; };
  }, []);

  const { rows, total, noCost } = useMemo(() => summaryRows(items || [], { inStockOnly }), [items, inStockOnly]);
  const notes = (
    <p className="page-sub sum-note">
      {num(rows.length)} item{rows.length === 1 ? '' : 's'}{inStockOnly && ' in stock'}. Warehouse stock only, not what is on trucks. Total cost = pieces in stock × cost price.
      {noCost > 0 && <strong> {num(noCost)} item{noCost === 1 ? ' in stock has' : 's in stock have'} no cost price and {noCost === 1 ? 'is' : 'are'} not in the grand total.</strong>}
    </p>
  );

  return (
    <div className="page-col">
      <header className="sum-head">
        <Link to="/items" className="btn btn-secondary back">Back to items</Link>
        <Heading asOf={asOf} />
        <button type="button" className="btn btn-primary print" disabled={!rows.length} onClick={() => window.print()}>Print</button>
      </header>
      {failure && <div role="alert" className="banner-err">{failure}</div>}
      {items === null ? !failure && <p className="empty">Loading items…</p> : (
        <section className="card sum-card" aria-label="Inventory Summary">
          <label className="sum-check"><input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} /> Only items in stock</label>
          {notes}
          {rows.length ? <div className="table-wrap"><SummaryTable rows={rows} total={total} /></div> : <p className="empty">No items to show.</p>}
        </section>
      )}
      {/* The printed sheet: outside #root, which is hidden when printing (summary.css). */}
      {rows.length > 0 && createPortal(
        <div className="summary-print" aria-hidden="true"><Heading asOf={asOf} />{notes}<SummaryTable rows={rows} total={total} /></div>,
        document.body
      )}
    </div>
  );
}
