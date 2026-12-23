import { Link, useSearchParams } from 'react-router-dom';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import api, { apiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { num, peso, deliveredTotal, deliveredLineTotal, orderTotal, partsWithMoney, unitPlural } from '../lib/format';
import { priceQty, discountAmount } from '../lib/pricing';
import {
  addDays, askedLabel, approvalChip, dayLabel, discountChoices, grantedLabel, invoiceChip, manilaToday, termsChoices, termsLabel,
} from '../lib/terms';
import { isPhone, sourceLine, whereLabel } from '../lib/phoneOrders';
import { cutLabel, hasStockCuts } from '../lib/stock';
import '../styles/forms.css';
import '../styles/orders.css';

const STATUS = [['pending', 'Pending'], ['approval', 'Needs approval'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled'], ['all', 'All']];
const WAITING = 'Waiting for a manager to approve the discount or payment terms.';
const BADGE = { pending: 'badge-low', delivered: 'badge-in', cancelled: 'badge-out' };
const LABEL = { pending: 'Pending', delivered: 'Delivered', cancelled: 'Cancelled' };
const dtFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
const fmtDT = (iso) => (iso ? dtFmt.format(new Date(iso)) : '—');
const fullName = (u) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : '—');
const itemCount = (o) => o.lines.length;

export function useModal(onClose) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    const box = ref.current;
    const focusables = () => [...box.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])')];
    (box.querySelector('[data-autofocus]') || focusables()[0])?.focus();
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}

// Re-prices `qty` of an order line the way the server will on delivery: from the line's pricing
// snapshot { retail, packs }. The order JSON may not include the snapshot, so when line.pricing is
// absent we rebuild it from the line's breakdown (its pack parts give size/price) with unitPrice as retail.
// Limitation of the fallback: a pack that wasn't used at the ordered qty isn't known, so the dialog
// total is an estimate; the server's figure (shown after delivery) is authoritative.
function repriceLine(l, qty) {
  const snap = l.pricing;
  if (snap && Number.isInteger(snap.retail)) return priceQty(qty, snap.retail, snap.packs || []);
  const seen = new Map();
  (l.breakdown || []).filter((x) => x.name).forEach((x) => seen.set(`${x.size}:${x.price}`, { packTypeId: x.packTypeId, name: x.name, size: x.size, price: x.price }));
  return priceQty(qty, l.unitPrice, [...seen.values()]);
}
const hasPacks = (parts) => Array.isArray(parts) && parts.some((x) => x.name);

function DeliverDialog({ order, onClose, onDone }) {
  const ref = useModal(onClose);
  const [qty, setQty] = useState(() => Object.fromEntries(order.lines.map((l) => [l.itemId, String(l.qty)])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const val = (l) => {
    const n = Math.floor(Number(qty[l.itemId]));
    return Number.isFinite(n) ? Math.min(l.qty, Math.max(0, n)) : l.qty;
  };
  const priced = order.lines.map((l) => repriceLine(l, val(l)));
  const subtotal = priced.reduce((a, r) => a + r.total, 0);
  // A manager-approved discount comes off what is actually delivered (the server does the same).
  const discount = discountAmount(subtotal, order.discountPct || 0);
  const total = subtotal - discount;
  const none = order.lines.every((l) => val(l) === 0);

  async function confirm() {
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/orders/${order.id}/deliver`, { lines: order.lines.map((l) => ({ itemId: l.itemId, qty: val(l) })) });
      onDone(data.order || order);
    } catch (e) {
      setErr(apiError(e).message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="dlv-h">
        <h2 id="dlv-h">Deliver order #{order.id}</h2>
        <p className="page-sub" style={{ margin: 0 }}>{order.customer?.name} · set the quantity actually delivered for each item.</p>
        <div className="lines">
          {order.lines.map((l, i) => (
            <div className="line" key={l.itemId}>
              <span className="nm" id={`dl-n-${l.itemId}`}>{l.name}</span>
              <span className="meta">Ordered {num(l.qty)} · {peso(l.unitPrice)} each loose</span>
              {(hasPacks(priced[i].parts) || hasPacks(l.breakdown)) && <span className="meta" aria-live="polite">Delivering: {partsWithMoney(priced[i].parts, l.unit) || 'nothing'} · {peso(priced[i].total)}</span>}
              <span className="stepper">
                <input type="number" min="0" max={l.qty} step="1" inputMode="numeric" className="input mono" aria-labelledby={`dl-n-${l.itemId}`}
                  data-autofocus={i === 0 ? '' : undefined} value={qty[l.itemId]}
                  onChange={(e) => setQty((p) => ({ ...p, [l.itemId]: e.target.value }))}
                  onBlur={() => setQty((p) => ({ ...p, [l.itemId]: String(val(l)) }))} />
              </span>
            </div>
          ))}
        </div>
        {discount > 0 && (
          <div className="sums" aria-live="polite">
            <span>Subtotal</span><span className="mono">{peso(subtotal)}</span>
            <span>Discount {order.discountPct}% (approved)</span><span className="mono">−{peso(discount)}</span>
          </div>
        )}
        <div className="total"><span>New total</span><span className="mono" aria-live="polite">{peso(total)}</span></div>
        <p className="page-sub" style={{ margin: 0 }}>
          {order.termsDays
            ? `Payment: ${order.termsDays} days. Due ${dayLabel(addDays(manilaToday(), order.termsDays))}; it will be listed under Receivables until paid.`
            : 'Payment: on delivery.'}
        </p>
        {err && <div role="alert" className="banner-err">{err}</div>}
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" disabled={busy || none} onClick={confirm}>{busy ? 'Delivering…' : 'Confirm delivery'}</button>
        </div>
      </div>
    </div>
  );
}

function CancelDialog({ order, onClose, onDone }) {
  const ref = useModal(onClose);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (!reason.trim()) { setErr('Enter a reason for cancelling.'); return; }
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/orders/${order.id}/cancel`, { reason: reason.trim() });
      onDone(data.order || order);
    } catch (e2) {
      setErr(apiError(e2).message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="cx-h" onSubmit={submit} noValidate>
        <h2 id="cx-h">Cancel order #{order.id}</h2>
        <div className="field">
          <label htmlFor="cx-reason">Reason *</label>
          <textarea id="cx-reason" data-autofocus className={'textarea' + (err ? ' invalid' : '')} rows="3" value={reason} onChange={(e) => { setReason(e.target.value); setErr(''); }} placeholder="e.g. Store asked to cancel" aria-invalid={!!err} />
          {err && <span className="err" role="alert">{err}</span>}
        </div>
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Keep order</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Cancelling…' : 'Cancel order'}</button>
        </div>
      </form>
    </div>
  );
}

function Slip({ order, shop }) {
  const c = order.customer || {};
  return createPortal(
    <div className="slip-print" aria-hidden="true">
      <h1>{shop}</h1>
      <div className="c">Delivery slip</div>
      <hr />
      <div>Order #{order.id}</div>
      <div>{fmtDT(order.orderedAt)}</div>
      <div>Agent: {fullName(order.agent)}</div>
      {isPhone(order) && <div>{sourceLine(order)}</div>}
      <hr />
      <div><strong>{c.name}</strong></div>
      {c.address && <div>{c.address}</div>}
      {c.phone && <div>{c.phone}</div>}
      <hr />
      {order.lines.map((l) => {
        const delivered = order.status === 'delivered' && l.deliveredQty != null;
        const q = delivered ? l.deliveredQty : l.qty;
        const parts = delivered ? l.deliveredBreakdown : l.breakdown;
        return (
          <div className="ln" key={l.itemId}>
            <div>{l.name}</div>
            {Array.isArray(parts) && parts.length > 0 ? parts.map((x, k) => (
              <div className="r" key={k}>
                <span>{x.name ? `${x.count} × ${x.name} (${x.size}${l.unit ? ' ' + l.unit : ''})` : `${x.count}${l.unit ? ' ' + l.unit : ''} × ${peso(x.price)}`}</span>
                <span>{peso(x.amount)}</span>
              </div>
            )) : <div className="r"><span>{num(q)} × {peso(l.unitPrice)}</span><span>{peso(q * l.unitPrice)}</span></div>}
          </div>
        );
      })}
      <hr />
      <SlipSums order={order} />
      <div className="sig">Received by: ____________</div>
    </div>,
    document.body
  );
}

// Subtotal / discount / total / payment terms on the 58 mm slip.
function SlipSums({ order }) {
  const inv = order.status === 'delivered' ? order.invoice : null;
  const subtotal = inv ? inv.subtotal : order.subtotal ?? order.total;
  const discount = inv ? inv.discount : order.discount || 0;
  const pct = inv ? inv.discountPct : order.discountPct;
  const terms = inv ? inv.termsDays : order.termsDays;
  const waiting = order.status === 'pending' && order.approval === 'pending';
  return (
    <>
      {discount > 0 && (
        <>
          <div className="r"><span>Subtotal</span><span>{peso(subtotal)}</span></div>
          <div className="r"><span>Discount {pct}%</span><span>-{peso(discount)}</span></div>
        </>
      )}
      <div className="tot"><span>TOTAL</span><span>{peso(orderTotal(order))}</span></div>
      <div className="r"><span>Payment</span><span>{terms ? `${terms} days` : 'On delivery'}</span></div>
      {inv?.dueOn && <div className="r"><span>Due</span><span>{dayLabel(inv.dueOn)}</span></div>}
      {waiting && <div>Asked: {askedLabel(order)} (waiting for approval)</div>}
    </>
  );
}

// Money summary in an order's detail: subtotal, discount, total, terms, and the invoice once delivered.
function MoneyBox({ o }) {
  const inv = o.status === 'delivered' ? o.invoice : null;
  const show = (o.approval && o.approval !== 'none') || (inv && inv.status !== 'cash');
  if (!show) return null;
  const sub = inv ? inv.subtotal : o.subtotal;
  const disc = inv ? inv.discount : o.discount;
  const pct = inv ? inv.discountPct : o.discountPct;
  const terms = inv ? inv.termsDays : o.termsDays;
  return (
    <dl className="money-box">
      <div><dt>Subtotal</dt><dd className="mono">{peso(sub)}</dd></div>
      <div><dt>Discount</dt><dd className="mono">{disc ? `${pct}% · −${peso(disc)}` : 'None'}</dd></div>
      <div><dt>Total</dt><dd className="mono">{peso(orderTotal(o))}</dd></div>
      <div><dt>Payment</dt><dd>{termsLabel(terms)}</dd></div>
      {inv?.dueOn && (
        <>
          <div><dt>Due</dt><dd>{dayLabel(inv.dueOn)}</dd></div>
          <div><dt>Paid</dt><dd className="mono">{peso(inv.paid)}</dd></div>
          <div><dt>Balance</dt><dd className="mono">{peso(inv.balance)}</dd></div>
        </>
      )}
    </dl>
  );
}

// A manager decides an agent's discount / payment-terms request: as asked, less, or declined.
function ApprovalPanel({ order, canDecide, onDone }) {
  const [ctx, setCtx] = useState(null);
  const pendingNow = order.approval === 'pending';
  const [pct, setPct] = useState(pendingNow ? order.discountRequested || 0 : order.discountPct || 0);
  const [days, setDays] = useState(pendingNow ? order.termsRequested || 0 : order.termsDays || 0);
  const [note, setNote] = useState(order.approvalNote || '');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!canDecide) return undefined;
    let live = true;
    Promise.all([
      api.get(`/orders/${order.id}`),
      api.get('/orders', { params: { customerId: order.customer?.id, status: 'delivered' } }),
    ]).then(([d, l]) => {
      if (live) setCtx({ balance: d.data.storeBalance, recent: (l.data.orders || []).slice(0, 3) });
    }).catch(() => { if (live) setCtx({ failed: true }); });
    return () => { live = false; };
  }, [order.id, order.customer?.id, canDecide]);

  async function send(kind, body) {
    setBusy(kind); setErr('');
    try {
      const { data } = await api.post(`/orders/${order.id}/approval`, { ...body, note: note.trim() || null });
      const o = data.order;
      onDone(o.approval === 'declined'
        ? `Order #${o.id}: request declined. The store pays the full price on delivery.`
        : `Order #${o.id} approved: ${grantedLabel(o)}.`);
    } catch (e) {
      setErr(apiError(e).message);
      setBusy('');
    }
  }

  const preview = order.subtotal - discountAmount(order.subtotal, pct);
  const state = order.approval === 'pending'
    ? `Waiting for a manager. ${order.agent ? fullName(order.agent) : 'The agent'} asked for ${askedLabel(order)}.`
    : order.approval === 'declined'
      ? `Declined by ${fullName(order.approvedBy)}${order.approvedAt ? ' · ' + fmtDT(order.approvedAt) : ''}. Asked: ${askedLabel(order)}.`
      : `Approved by ${fullName(order.approvedBy)}${order.approvedAt ? ' · ' + fmtDT(order.approvedAt) : ''}: ${grantedLabel(order)}. Asked: ${askedLabel(order)}.`;

  return (
    <section className="approval-box" aria-label="Discount and payment terms">
      <h3>Discount and payment terms</h3>
      <p className="state">{state}</p>
      {order.approvalNote && !canDecide && <p className="state">Note: {order.approvalNote}</p>}
      {canDecide && (
        <>
          {ctx?.balance && (
            <p className={'store-owes' + (ctx.balance.overdueCount ? ' late' : '')}>
              {order.customer?.name} owes {peso(ctx.balance.balanceDue)} on {num(ctx.balance.openCount)} invoice{ctx.balance.openCount === 1 ? '' : 's'}
              {ctx.balance.overdueCount ? ` · ${peso(ctx.balance.overdueAmount)} overdue (${num(ctx.balance.overdueCount)})` : ' · nothing overdue'}.
            </p>
          )}
          {ctx?.recent?.length > 0 && (
            <p className="state">Last deliveries: {ctx.recent.map((r) => `#${r.id} ${peso(orderTotal(r))}${r.invoice?.termsDays ? ` (${r.invoice.termsDays} d, ${invoiceChip(r.invoice)?.text.toLowerCase()})` : ''}`).join(' · ')}</p>
          )}
          {ctx?.failed && <p className="state">Couldn't load the store's balance.</p>}
          <div className="pick-row" role="group" aria-label="Discount to give">
            <span className="lbl">Discount</span>
            {order.discountRequested ? discountChoices(order.discountRequested).map((v) => (
              <button key={v} type="button" className="pill" aria-pressed={pct === v} onClick={() => setPct(v)}>{v ? `${v}%` : 'None'}</button>
            )) : <span className="muted">Not asked</span>}
          </div>
          <div className="pick-row" role="group" aria-label="Payment terms to give">
            <span className="lbl">Payment</span>
            {order.termsRequested ? termsChoices(order.termsRequested).map((v) => (
              <button key={v} type="button" className="pill" aria-pressed={days === v} onClick={() => setDays(v)}>{termsLabel(v)}</button>
            )) : <span className="muted">Not asked</span>}
          </div>
          <p className="state">
            Store pays <strong className="mono">{peso(preview)}</strong>{pct ? ` (${peso(order.subtotal)} less ${pct}%)` : ''}
            {days ? `, due ${days} days after delivery` : ', on delivery'}. Final amount follows what is delivered.
          </p>
          <div className="field">
            <label htmlFor={`ap-note-${order.id}`}>Note for the agent (optional)</label>
            <input id={`ap-note-${order.id}`} className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 10% max for this store" />
          </div>
          {err && <div role="alert" className="banner-err">{err}</div>}
          <div className="row-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={!!busy}
              onClick={() => send('asked', { discountPct: order.discountRequested || 0, termsDays: order.termsRequested || 0 })}>
              {busy === 'asked' ? 'Saving…' : 'Approve as asked'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy || (!pct && !days)}
              onClick={() => send('save', { discountPct: pct, termsDays: days })}>
              {busy === 'save' ? 'Saving…' : 'Save decision'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!!busy}
              onClick={() => send('decline', { discountPct: 0, termsDays: 0 })}>
              {busy === 'decline' ? 'Saving…' : 'Decline'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// Office only: where the agent was when a phone order was booked on the tablet (from GET /orders/:id).
// Only for phone orders taken on the tablet (office-booked ones have no agent location to show).
function WhereChip({ id, agent, enabled }) {
  const [where, setWhere] = useState(undefined); // undefined = not loaded yet
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    api.get(`/orders/${id}`).then((r) => { if (live) setWhere(r.data.where ?? null); }).catch(() => {});
    return () => { live = false; };
  }, [id, enabled]);
  if (where === undefined) return null;
  // null = no tracked point within 10 min of the booking, or the store has no pin.
  const text = where === null ? 'No location for that time' : whereLabel(where, agent?.firstName);
  if (!text) return null;
  const atStore = !!(where && where.atStore);
  return <span className={'badge ' + (atStore ? 'badge-low' : 'badge-none')}>{atStore ? `Agent was at the store · ${text}` : text}</span>;
}

const shownTotal = orderTotal;

export default function Orders() {
  const { user, settings } = useAuth();
  const actions = can(user, 'orderActions');
  const approver = can(user, 'orderApprove');
  const isAgent = user?.role === 'AGENT';
  const [sp] = useSearchParams();
  const openParam = Number(sp.get('open')) || null;
  const [status, setStatus] = useState(openParam ? 'all' : 'pending');
  const [source, setSource] = useState('');
  const [agentId, setAgentId] = useState('');
  const [store, setStore] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState(null);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const [ok, setOk] = useState('');
  const [open, setOpen] = useState(openParam);
  const [dialog, setDialog] = useState(null); // { kind, order }
  const [slip, setSlip] = useState(null);

  const load = useCallback(() => {
    const params = {};
    if (status === 'approval') params.approval = 'pending';
    else if (status !== 'all') params.status = status;
    if (agentId) params.agentId = agentId;
    if (source) params.source = source;
    if (from) params.from = from;
    if (to) params.to = to;
    return api.get('/orders', { params })
      .then((r) => { setData(r.data); setFailure(''); })
      .catch((e) => setFailure(apiError(e).message))
      .finally(() => setLoading(false));
  }, [status, agentId, source, from, to]);

  useEffect(() => { setLoading(true); load(); }, [load]);

  // Build the agent dropdown from every agent seen so far, so it doesn't shrink once filtered.
  useEffect(() => {
    if (!data?.orders) return;
    setAgents((prev) => {
      const m = new Map(prev.map((a) => [a.id, a]));
      data.orders.forEach((o) => o.agent && m.set(o.agent.id, o.agent));
      return [...m.values()].sort((a, b) => fullName(a).localeCompare(fullName(b)));
    });
  }, [data]);

  useEffect(() => {
    if (!slip) return undefined;
    const t = setTimeout(() => window.print(), 50);
    const done = () => setSlip(null);
    window.addEventListener('afterprint', done);
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); };
  }, [slip]);

  const orders = useMemo(() => {
    const q = store.trim().toLowerCase();
    const list = data?.orders || [];
    return q ? list.filter((o) => (o.customer?.name || '').toLowerCase().includes(q)) : list;
  }, [data, store]);
  const counts = data?.counts || { pending: 0, delivered: 0, cancelled: 0, approvals: 0 };
  const countFor = (id) => (id === 'all' ? counts.pending + counts.delivered + counts.cancelled : id === 'approval' ? counts.approvals || 0 : counts[id]);

  function done(msg) {
    setDialog(null);
    setOk(msg);
    load();
  }
  const toggle = (id) => setOpen((p) => (p === id ? null : id));
  const rowKey = (e, id) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(id); }
  };

  return (
    <>
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 }}>
        <div className="page-head">
          <p className="eyebrow">Field sales</p>
          <h1 className="page-title">{isAgent ? 'My orders' : 'Orders'}</h1>
        </div>
        {can(user, 'orderBook') && <Link className="btn btn-primary" to="/orders/new">Book an order</Link>}
      </header>

      {ok && (
        <div role="status" className="banner-ok">
          <span>{ok}</span>
          <button type="button" className="btn btn-ghost" onClick={() => setOk('')}>Dismiss</button>
        </div>
      )}
      {failure && <div role="alert" className="banner-err">{failure}</div>}

      <section className="card filter-bar" aria-label="Filters">
        <div className="group" role="group" aria-label="Status">
          {STATUS.map(([id, label]) => (
            <button key={id} type="button" className="pill" aria-pressed={status === id} onClick={() => setStatus(id)}>
              {label}{data && <span className="cnt">{num(countFor(id))}</span>}
            </button>
          ))}
        </div>
        <div className="group" style={{ marginLeft: 'auto', alignItems: 'flex-end' }}>
          {!isAgent && (
            <div className="fld">
              <label htmlFor="f-agent">Agent</label>
              <select id="f-agent" className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">All agents</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{fullName(a)}</option>)}
              </select>
            </div>
          )}
          <div className="fld">
            <label htmlFor="f-source">How taken</label>
            <select id="f-source" className="select" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">All</option>
              <option value="visit">At the store</option>
              <option value="phone">By phone</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="f-store">Store</label>
            <input id="f-store" type="search" className="input" placeholder="Search stores" value={store} onChange={(e) => setStore(e.target.value)} />
          </div>
          <div className="fld">
            <label htmlFor="f-from">From</label>
            <input id="f-from" type="date" className="input mono" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="fld">
            <label htmlFor="f-to">To</label>
            <input id="f-to" type="date" className="input mono" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
      </section>

      <section className="card" aria-label="Orders" style={{ padding: 16, opacity: loading && data ? 0.55 : 1 }}>
        {!data && loading ? (
          <p className="empty">Loading orders…</p>
        ) : orders.length === 0 ? (
          <p className="empty">{!store && !agentId && !source && !from && !to && status === 'pending' ? 'No pending orders.'
            : !store && !agentId && !source && !from && !to && status === 'approval' ? 'No discounts or payment terms waiting for approval.'
              : 'No orders match these filters.'}</p>
        ) : (
          <div className="table-wrap">
            <table className="tbl orders tbl-cards" style={{ minWidth: 760 }}>
              <thead>
                <tr>
                  <th scope="col"><span className="sr-only">Expand</span></th>
                  <th scope="col">Order</th><th scope="col">Store</th><th scope="col">Agent</th><th scope="col">Ordered</th>
                  <th scope="col" className="num">Items</th><th scope="col" className="num">Total</th><th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const isOpen = open === o.id;
                  return (
                    <Fragment key={o.id}>
                      <tr className="row-main" tabIndex={0} aria-expanded={isOpen} aria-controls={`ord-${o.id}`} onClick={() => toggle(o.id)} onKeyDown={(e) => rowKey(e, o.id)}>
                        <td className="c-chev"><span className={'chev' + (isOpen ? ' open' : '')} aria-hidden="true">›</span></td>
                        <td className="ref c-wide">#{o.id}</td>
                        <td className="c-title">{o.customer?.name}</td>
                        <td data-label="Agent">{fullName(o.agent)}</td>
                        <td data-label="Ordered" style={{ whiteSpace: 'nowrap' }}>{fmtDT(o.orderedAt)}</td>
                        <td data-label="Items" className="num">{itemCount(o)}</td>
                        <td data-label="Total" className="num">{peso(shownTotal(o))}</td>
                        <td className="c-wide">
                          <span className="chips">
                            <span className={'badge ' + (BADGE[o.status] || 'badge-none')}>{LABEL[o.status] || o.status}</span>
                            {isPhone(o) && <span className="badge badge-none">By phone</span>}
                            {hasStockCuts(o) && <span className="badge badge-low">Stock cut</span>}
                            {o.status === 'pending' && approvalChip(o) && <span className={'badge ' + approvalChip(o).tone}>{approvalChip(o).text}</span>}
                            {o.status === 'delivered' && invoiceChip(o.invoice) && <span className={'badge ' + invoiceChip(o.invoice).tone}>{invoiceChip(o.invoice).text}</span>}
                          </span>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="row-detail" id={`ord-${o.id}`}>
                          <td colSpan={8}>
                            <div className="detail-box">
                              <div className="detail-meta">
                                {isPhone(o) && <span>{sourceLine(o)}</span>}
                                {isPhone(o) && !isAgent && !o.bookedBy && <WhereChip id={o.id} agent={o.agent} enabled />}
                                {o.notes && <span>Notes: {o.notes}</span>}
                                {o.status === 'delivered' && <span>Delivered {fmtDT(o.deliveredAt)}{o.deliveredBy ? ` by ${fullName(o.deliveredBy)}` : ''}</span>}
                                {o.status === 'cancelled' && <span>Cancelled{o.cancelledReason ? `: ${o.cancelledReason}` : ''}</span>}
                                {o.status !== 'pending' && o.approval && o.approval !== 'none' && (
                                  <span>
                                    {o.approval === 'declined' ? 'Discount/terms declined' : o.approval === 'approved' ? `Approved: ${grantedLabel(o)}` : 'Was waiting for approval'}
                                    {o.approvedBy ? ` by ${fullName(o.approvedBy)}` : ''} (asked {askedLabel(o)}){o.approvalNote ? ` · “${o.approvalNote}”` : ''}
                                  </span>
                                )}
                              </div>
                              {hasStockCuts(o) && (
                                <div className="money-box" style={{ display: 'block' }}>
                                  <strong>Changed for stock when it arrived</strong>
                                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                                    {o.stockCuts.map((c) => <li key={c.itemId}>{cutLabel(c, unitPlural)}</li>)}
                                  </ul>
                                </div>
                              )}
                              {o.status === 'pending' && o.approval && o.approval !== 'none' && (
                                <ApprovalPanel key={`${o.id}-${o.approval}-${o.updatedAt || ''}`} order={o} canDecide={approver} onDone={done} />
                              )}
                              <div className="table-wrap">
                                <table className="tbl tbl-cards" style={{ minWidth: 420 }}>
                                  <thead><tr>
                                    <th scope="col">Item</th><th scope="col" className="num">Qty</th><th scope="col" className="num">Retail price</th>
                                    {o.status === 'delivered' && <th scope="col" className="num">Delivered</th>}
                                    <th scope="col" className="num">Line total</th>
                                  </tr></thead>
                                  <tbody>
                                    {o.lines.map((l) => (
                                      <tr key={l.itemId}>
                                        <td className="c-title">
                                          {l.name}
                                          {hasPacks(l.breakdown) && <span className="sub-note">Ordered: {partsWithMoney(l.breakdown, l.unit)}</span>}
                                          {o.status === 'delivered' && hasPacks(l.deliveredBreakdown) && <span className="sub-note">Delivered: {partsWithMoney(l.deliveredBreakdown, l.unit)}</span>}
                                        </td>
                                        <td data-label="Qty" className="num">{num(l.qty)}</td>
                                        <td data-label="Retail price" className="num">{peso(l.unitPrice)}</td>
                                        {o.status === 'delivered' && <td data-label="Delivered" className="num">{num(l.deliveredQty ?? l.qty)}</td>}
                                        <td data-label="Line total" className="num">{peso(o.status === 'delivered' ? deliveredLineTotal(l) : l.lineTotal)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <MoneyBox o={o} />
                              <div className="row-actions">
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSlip(o)}>Print delivery slip</button>
                                {actions && o.status === 'pending' && (
                                  <>
                                    <button type="button" className="btn btn-primary btn-sm" disabled={o.approval === 'pending'}
                                      aria-describedby={o.approval === 'pending' ? `wait-${o.id}` : undefined}
                                      onClick={() => setDialog({ kind: 'deliver', order: o })}>Deliver</button>
                                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDialog({ kind: 'cancel', order: o })}>Cancel order</button>
                                    {o.approval === 'pending' && <span id={`wait-${o.id}`} className="sub-note">{WAITING}</span>}
                                  </>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dialog?.kind === 'deliver' && (
        <DeliverDialog order={dialog.order} onClose={() => setDialog(null)}
          onDone={(o) => done(`Order #${o.id} delivered · ${peso(deliveredTotal(o))}`)} />
      )}
      {dialog?.kind === 'cancel' && (
        <CancelDialog order={dialog.order} onClose={() => setDialog(null)} onDone={(o) => done(`Order #${o.id} cancelled.`)} />
      )}
      {slip && <Slip order={slip} shop={settings?.shopName || 'Marbingo'} />}
    </>
  );
}
