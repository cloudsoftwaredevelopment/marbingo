import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { can } from '../lib/roles';
import { num, peso, pesoWhole } from '../lib/format';
import { dayLabel, invoiceChip, manilaToday, METHODS, methodLabel } from '../lib/terms';
import { useModal } from './Orders';
import '../styles/forms.css';
import '../styles/orders.css';

// Invoices from field orders delivered on 30/60-day terms (0.15). Cash orders are paid on delivery and never show here.
const TABS = [['overdue', 'Overdue'], ['due', 'Due within 7 days'], ['unpaid', 'All unpaid'], ['paid', 'Paid']];
const dtFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Manila' });
const fmtD = (iso) => (iso ? dtFmt.format(new Date(iso)) : '—');
const fullName = (u) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : '—');

/** "1,234.50" → 123450 centavos; null when not a positive amount with at most 2 decimals. */
export function pesoToCentavos(text) {
  const t = String(text ?? '').replace(/[₱,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const c = Math.round(Number(t) * 100);
  return c > 0 ? c : null;
}
const centavosToText = (c) => (c / 100).toFixed(2);

function PaymentDialog({ invoice, onClose, onDone }) {
  const ref = useModal(onClose);
  const today = manilaToday();
  const [f, setF] = useState({ amount: centavosToText(invoice.balance), paidOn: today, method: 'cash', reference: '', note: '' });
  const [fe, setFe] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF((p) => ({ ...p, [k]: e.target.value })); setFe((p) => ({ ...p, [k]: '' })); };

  async function submit(e) {
    e.preventDefault();
    const amount = pesoToCentavos(f.amount);
    const local = {};
    if (amount === null) local.amount = 'Enter the amount paid, e.g. 1500 or 1500.50.';
    else if (amount > invoice.balance) local.amount = `That is more than the balance of ${peso(invoice.balance)}.`;
    if (!f.paidOn) local.paidOn = 'Enter the date it was paid.';
    else if (f.paidOn > today) local.paidOn = 'The payment date cannot be in the future.';
    if (Object.keys(local).length) { setFe(local); return; }
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/receivables/${invoice.saleId}/payments`, {
        amount, paidOn: f.paidOn, method: f.method, reference: f.reference.trim() || null, note: f.note.trim() || null,
      });
      onDone(data.invoice, amount);
    } catch (e2) {
      const a = apiError(e2);
      setErr(a.message);
      if (a.fields) setFe(a.fields);
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="pay-h" onSubmit={submit} noValidate>
        <h2 id="pay-h">Record payment</h2>
        <p className="page-sub" style={{ margin: 0 }}>
          {invoice.customer?.name} · order #{invoice.orderId} · balance <strong className="mono">{peso(invoice.balance)}</strong> of {peso(invoice.total)}
        </p>
        <div className="field">
          <label htmlFor="pay-amt">Amount paid (₱) *</label>
          <input id="pay-amt" data-autofocus className={'input mono' + (fe.amount ? ' invalid' : '')} inputMode="decimal" value={f.amount} onChange={set('amount')} aria-invalid={!!fe.amount} aria-describedby="pay-amt-h" />
          <span id="pay-amt-h" className={fe.amount ? 'err' : 'sub-note'} role={fe.amount ? 'alert' : undefined}>{fe.amount || 'Less than the balance records a part payment.'}</span>
        </div>
        <div className="field">
          <label htmlFor="pay-date">Date paid *</label>
          <input id="pay-date" type="date" className={'input mono' + (fe.paidOn ? ' invalid' : '')} max={today} value={f.paidOn} onChange={set('paidOn')} aria-invalid={!!fe.paidOn} />
          {fe.paidOn && <span className="err" role="alert">{fe.paidOn}</span>}
        </div>
        <div className="field">
          <label htmlFor="pay-method">How it was paid</label>
          <select id="pay-method" className="select" value={f.method} onChange={set('method')}>
            {METHODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          {fe.method && <span className="err" role="alert">{fe.method}</span>}
        </div>
        <div className="field">
          <label htmlFor="pay-ref">Reference (optional)</label>
          <input id="pay-ref" className="input" maxLength={120} value={f.reference} onChange={set('reference')} placeholder="Check no., bank or GCash reference, receipt no." />
        </div>
        <div className="field">
          <label htmlFor="pay-note">Note (optional)</label>
          <input id="pay-note" className="input" maxLength={500} value={f.note} onChange={set('note')} />
        </div>
        {err && <div role="alert" className="banner-err">{err}</div>}
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Record payment'}</button>
        </div>
      </form>
    </div>
  );
}

function VoidDialog({ payment, onClose, onDone }) {
  const ref = useModal(onClose);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!reason.trim()) { setErr('Say why this payment is voided.'); return; }
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/receivables/payments/${payment.id}/void`, { reason: reason.trim() });
      onDone(data.invoice);
    } catch (e2) {
      setErr(apiError(e2).message);
      setBusy(false);
    }
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="void-h" onSubmit={submit} noValidate>
        <h2 id="void-h">Void payment</h2>
        <p className="page-sub" style={{ margin: 0 }}>
          {peso(payment.amount)} on {dayLabel(payment.paidOn)} ({methodLabel(payment.method)}). It stays on record but no longer counts, so the balance goes back up.
        </p>
        <div className="field">
          <label htmlFor="void-reason">Reason *</label>
          <textarea id="void-reason" data-autofocus rows="3" className={'textarea' + (err ? ' invalid' : '')} value={reason} onChange={(e) => { setReason(e.target.value); setErr(''); }} placeholder="e.g. Check bounced, entered twice" aria-invalid={!!err} />
          {err && <span className="err" role="alert">{err}</span>}
        </div>
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Keep payment</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Voiding…' : 'Void payment'}</button>
        </div>
      </form>
    </div>
  );
}

function Payments({ inv, canVoid, onVoid }) {
  if (!inv.payments.length) return <p className="muted" style={{ margin: 0, fontSize: 14 }}>No payments yet.</p>;
  return (
    <div className="table-wrap">
      <table className="tbl tbl-cards" style={{ minWidth: 560 }}>
        <thead><tr>
          <th scope="col">Paid on</th><th scope="col" className="num">Amount</th><th scope="col">How</th><th scope="col">Reference</th>
          <th scope="col">Recorded by</th>{canVoid && <th scope="col"><span className="sr-only">Actions</span></th>}
        </tr></thead>
        <tbody>
          {inv.payments.map((p) => (
            <tr key={p.id} style={p.voidedAt ? { color: 'var(--muted)' } : undefined}>
              <td data-label="Paid on">{dayLabel(p.paidOn)}</td>
              <td data-label="Amount" className="num" style={p.voidedAt ? { textDecoration: 'line-through' } : undefined}>{peso(p.amount)}</td>
              <td data-label="How">{methodLabel(p.method)}</td>
              <td data-label="Reference">
                {p.reference || '—'}
                {p.note && <span className="sub-note">{p.note}</span>}
                {p.voidedAt && <span className="sub-note">Voided {fmtD(p.voidedAt)} by {fullName(p.voidedBy)}: {p.voidReason}</span>}
              </td>
              <td data-label="Recorded by">{fullName(p.receivedBy)}</td>
              {canVoid && <td className="c-actions">{!p.voidedAt && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onVoid(p)}>Void</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Receivables() {
  const { user } = useAuth();
  const canVoid = can(user, 'paymentVoid');
  const [sp, setSp] = useSearchParams();
  const customerId = sp.get('customerId') || '';
  const [status, setStatus] = useState('unpaid');
  const [agentId, setAgentId] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const [ok, setOk] = useState('');
  const [open, setOpen] = useState(null);
  const [dialog, setDialog] = useState(null); // { kind: 'pay', invoice } | { kind: 'void', payment }

  const load = useCallback(() => {
    const params = { status };
    if (customerId) params.customerId = customerId;
    if (agentId) params.agentId = agentId;
    return api.get('/receivables', { params })
      .then((r) => { setData(r.data); setFailure(''); })
      .catch((e) => setFailure(apiError(e).message))
      .finally(() => setLoading(false));
  }, [status, customerId, agentId]);
  useEffect(() => { setLoading(true); load(); }, [load]);

  useEffect(() => {
    if (!data?.invoices) return;
    setAgents((prev) => {
      const m = new Map(prev.map((a) => [a.id, a]));
      data.invoices.forEach((i) => i.agent && m.set(i.agent.id, i.agent));
      return [...m.values()].sort((a, b) => fullName(a).localeCompare(fullName(b)));
    });
  }, [data]);

  const invoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = data?.invoices || [];
    return q ? list.filter((i) => (i.customer?.name || '').toLowerCase().includes(q) || String(i.orderId) === q.replace('#', '')) : list;
  }, [data, search]);
  const counts = data?.counts || { overdue: 0, due: 0, unpaid: 0, paid: 0 };
  const totals = data?.totals || { balanceDue: 0, overdueAmount: 0 };
  const storeName = customerId && data?.invoices?.[0]?.customer?.name;

  function paid(inv, amount) {
    setDialog(null);
    setOk(inv.status === 'paid'
      ? `${inv.customer?.name}: order #${inv.orderId} is now paid in full.`
      : `${peso(amount)} recorded for ${inv.customer?.name}. Balance ${peso(inv.balance)}.`);
    load();
  }
  function voided(inv) {
    setDialog(null);
    setOk(`Payment voided. ${inv.customer?.name} order #${inv.orderId} balance is ${peso(inv.balance)}.`);
    load();
  }
  const toggle = (id) => setOpen((p) => (p === id ? null : id));

  return (
    <>
      <header className="page-head">
        <p className="eyebrow">Payments</p>
        <h1 className="page-title">Receivables</h1>
        <p className="page-sub">Orders delivered on 30 or 60-day terms, until the store pays. Cash orders are paid on delivery and don't show here.</p>
      </header>

      {ok && (
        <div role="status" className="banner-ok">
          <span>{ok}</span>
          <button type="button" className="btn btn-ghost" onClick={() => setOk('')}>Dismiss</button>
        </div>
      )}
      {failure && <div role="alert" className="banner-err">{failure}</div>}

      <div className="grid-fit" style={{ '--min': '180px' }}>
        <div className="margin-box"><span className="t">Balance due{customerId ? '' : ' (all stores)'}</span><span className="v">{pesoWhole(totals.balanceDue)}</span></div>
        <div className="margin-box"><span className="t">Overdue</span><span className="v" style={totals.overdueAmount ? { color: 'var(--danger-strong)' } : undefined}>{pesoWhole(totals.overdueAmount)}</span></div>
      </div>

      <section className="card filter-bar" aria-label="Filters">
        <div className="group" role="group" aria-label="Show">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" className="pill" aria-pressed={status === id} onClick={() => setStatus(id)}>
              {label}{data && <span className="cnt">{num(counts[id])}</span>}
            </button>
          ))}
        </div>
        <div className="group" style={{ marginLeft: 'auto', alignItems: 'flex-end' }}>
          {customerId && (
            <div className="fld">
              <span className="label" style={{ fontSize: 12, color: 'var(--muted)' }}>Store</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSp({})}>{storeName || `Store #${customerId}`} ✕</button>
            </div>
          )}
          <div className="fld">
            <label htmlFor="r-agent">Agent</label>
            <select id="r-agent" className="select" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">All agents</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{fullName(a)}</option>)}
            </select>
          </div>
          <div className="fld">
            <label htmlFor="r-search">Store or order #</label>
            <input id="r-search" type="search" className="input" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </section>

      <section className="card" aria-label="Invoices" style={{ padding: 16, opacity: loading && data ? 0.55 : 1 }}>
        {!data && loading ? (
          <p className="empty">Loading invoices…</p>
        ) : invoices.length === 0 ? (
          <p className="empty">{search || agentId ? 'No invoices match these filters.'
            : { overdue: 'Nothing overdue.', due: 'Nothing due in the next 7 days.', unpaid: 'No unpaid invoices.', paid: 'No paid invoices yet.' }[status]}</p>
        ) : (
          <div className="table-wrap">
            <table className="tbl orders tbl-cards" style={{ minWidth: 900 }}>
              <thead>
                <tr>
                  <th scope="col"><span className="sr-only">Expand</span></th>
                  <th scope="col">Order</th><th scope="col">Store</th><th scope="col">Agent</th><th scope="col">Delivered</th><th scope="col">Due</th>
                  <th scope="col" className="num">Total</th><th scope="col" className="num">Paid</th><th scope="col" className="num">Balance</th><th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => {
                  const isOpen = open === inv.saleId;
                  const chip = invoiceChip(inv);
                  return (
                    <Fragment key={inv.saleId}>
                      <tr className="row-main" tabIndex={0} aria-expanded={isOpen} aria-controls={`inv-${inv.saleId}`} onClick={() => toggle(inv.saleId)}
                        onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(inv.saleId); } }}>
                        <td className="c-chev"><span className={'chev' + (isOpen ? ' open' : '')} aria-hidden="true">›</span></td>
                        <td className="ref c-wide">#{inv.orderId}</td>
                        <td className="c-title">{inv.customer?.name}</td>
                        <td data-label="Agent">{fullName(inv.agent)}</td>
                        <td data-label="Delivered" style={{ whiteSpace: 'nowrap' }}>{fmtD(inv.deliveredAt)}</td>
                        <td data-label="Due" style={{ whiteSpace: 'nowrap' }}>{dayLabel(inv.dueOn)}<span className="sub">{inv.termsDays} days</span></td>
                        <td data-label="Total" className="num">{peso(inv.total)}{inv.discount > 0 && <span className="sub">{inv.discountPct}% off</span>}</td>
                        <td data-label="Paid" className="num">{peso(inv.paid)}</td>
                        <td data-label="Balance" className="num"><strong>{peso(inv.balance)}</strong></td>
                        <td className="c-wide">{chip && <span className={'badge ' + chip.tone}>{chip.text}</span>}</td>
                      </tr>
                      {isOpen && (
                        <tr className="row-detail" id={`inv-${inv.saleId}`}>
                          <td colSpan={10}>
                            <div className="detail-box">
                              <div className="detail-meta">
                                <span>Subtotal {peso(inv.subtotal)}{inv.discount > 0 ? ` · discount ${inv.discountPct}% −${peso(inv.discount)}` : ''} · total {peso(inv.total)}</span>
                                <span><Link to={`/stores?id=${inv.customer?.id}`}>Open store</Link></span>
                              </div>
                              <Payments inv={inv} canVoid={canVoid} onVoid={(p) => setDialog({ kind: 'void', payment: p })} />
                              {inv.balance > 0 && (
                                <div className="row-actions">
                                  <button type="button" className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'pay', invoice: inv })}>Record payment</button>
                                </div>
                              )}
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

      {dialog?.kind === 'pay' && <PaymentDialog invoice={dialog.invoice} onClose={() => setDialog(null)} onDone={paid} />}
      {dialog?.kind === 'void' && <VoidDialog payment={dialog.payment} onClose={() => setDialog(null)} onDone={voided} />}
    </>
  );
}
