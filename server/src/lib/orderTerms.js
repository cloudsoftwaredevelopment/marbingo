// Order discounts (5/10/20 %) and payment terms (30/60 days) on field orders, 0.15. Pure helpers, no DB.
//
// The agent asks on the tablet (discountRequested / termsRequested); the order waits (approval = pending) until a
// MANAGER grants it, grants less, or declines. A manager's own booking is granted at once. The discount is a share
// of the order subtotal (after pack pricing); on delivery it is taken off the delivered subtotal. An invoice on
// terms is due `termsDays` after the Manila delivery date and is tracked with payments until its balance is 0.
const { dayOf, parseIso } = require('./periods');
const { discountAmount } = require('./pricing');

const DISCOUNTS = [5, 10, 20];
const TERMS = [30, 60];
const METHODS = ['cash', 'check', 'bank', 'ewallet', 'other'];
const DAY = 86400000;
const NOTE_MAX = 500;

const clean = (v, max = NOTE_MAX) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
// 0, null, undefined and '' all mean "nothing".
const opt = (v) => (v === undefined || v === null || v === '' || Number(v) === 0 ? null : Number(v));

/** The tablet's request. → { discountRequested, termsRequested } (null = not asked) | { error } */
function parseRequest(o) {
  const d = opt(o && o.discountRequested);
  const t = opt(o && o.termsRequested);
  if (d !== null && !DISCOUNTS.includes(d)) return { error: 'Discount must be 5, 10 or 20%.' };
  if (t !== null && !TERMS.includes(t)) return { error: 'Payment terms must be 30 or 60 days.' };
  return { discountRequested: d, termsRequested: t };
}

/** Money and terms columns for a granted discount % and terms (null/0 = none). */
function grant(subtotal, pct, days) {
  const discount = pct ? discountAmount(subtotal, pct) : 0;
  return { discountPct: pct || null, discount, total: subtotal - discount, termsDays: days || null };
}

/**
 * Columns for a new order with this subtotal. Nothing asked → approval none. Asked by a MANAGER → granted at once.
 * Asked by an agent → pending: the total stays the full subtotal until a manager decides.
 */
function initialTerms(subtotal, req, user, now = new Date()) {
  const base = { subtotal, discountRequested: req.discountRequested, termsRequested: req.termsRequested };
  if (req.discountRequested === null && req.termsRequested === null) {
    return { ...base, ...grant(subtotal, null, null), approval: 'none' };
  }
  if (user.role === 'MANAGER') {
    return {
      ...base, ...grant(subtotal, req.discountRequested, req.termsRequested),
      approval: 'approved', approvedById: user.id, approvedAt: now,
    };
  }
  return { ...base, ...grant(subtotal, null, null), approval: 'pending' };
}

/**
 * A manager's decision on an order that asked for something: body { discountPct: 0|5|10|20, termsDays: 0|30|60, note }.
 * Never more than was asked. All zero = declined. → { data } (order columns) | { error }
 */
function decide(order, body, user, now = new Date()) {
  if (order.approval === 'none') return { error: 'Nothing was asked on this order.' };
  if (order.status !== 'pending') return { error: 'Only a pending order can be decided.' };
  const b = body || {};
  const pct = opt(b.discountPct) || 0;
  const days = opt(b.termsDays) || 0;
  if (pct && !DISCOUNTS.includes(pct)) return { error: 'Discount must be none, 5, 10 or 20%.' };
  if (days && !TERMS.includes(days)) return { error: 'Payment terms must be on delivery, 30 or 60 days.' };
  const askedPct = order.discountRequested || 0;
  const askedDays = order.termsRequested || 0;
  if (pct > askedPct) {
    return { error: askedPct ? `The agent asked for ${askedPct}%. Give that or less.` : 'No discount was asked for this order.' };
  }
  if (days > askedDays) {
    return { error: askedDays ? `The agent asked for ${askedDays} days. Give that or less.` : 'No payment terms were asked for this order.' };
  }
  return {
    data: {
      ...grant(order.subtotal, pct, days),
      approval: pct || days ? 'approved' : 'declined',
      approvalNote: clean(b.note),
      approvedById: user.id,
      approvedAt: now,
    },
  };
}

/** Delivery: discount on the delivered subtotal, terms and due date carried to the Sale. */
function saleTerms(order, deliveredSubtotal, deliveredAt) {
  const g = grant(deliveredSubtotal, order.discountPct, order.termsDays);
  return {
    subtotal: deliveredSubtotal,
    discountPct: g.discountPct,
    discount: g.discount,
    total: g.total,
    termsDays: g.termsDays,
    dueOn: g.termsDays ? dueOn(deliveredAt, g.termsDays) : null,
  };
}

/** Manila delivery date + days, as a DATE column value (UTC midnight). */
const dueOn = (deliveredAt, days) => new Date((dayOf(deliveredAt) + days) * DAY);
/** Day number of a DATE column value. */
const dateDay = (d) => Math.floor(new Date(d).getTime() / DAY);
/** "2026-12-17" for a DATE column value. */
const isoDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/**
 * Where an invoice stands. sale: { total, termsDays, dueOn }; paid: sum of payments not voided; todayDn: Manila day.
 * → { status: cash|paid|partial|due|overdue, balance, paid, daysOverdue, daysLeft }
 */
function receivable(sale, paid, todayDn) {
  const balance = Math.max(0, sale.total - paid);
  if (!sale.termsDays || !sale.dueOn) return { status: 'cash', balance: 0, paid: sale.total, daysOverdue: 0, daysLeft: null };
  const due = dateDay(sale.dueOn);
  if (balance === 0) return { status: 'paid', balance, paid, daysOverdue: 0, daysLeft: null };
  if (todayDn > due) return { status: 'overdue', balance, paid, daysOverdue: todayDn - due, daysLeft: 0 };
  return { status: paid > 0 ? 'partial' : 'due', balance, paid, daysOverdue: 0, daysLeft: due - todayDn };
}

/**
 * A payment from the web form: { amount (centavos), paidOn 'YYYY-MM-DD', method, reference, note }.
 * → { data } | { error, fields }
 */
function parsePayment(b, balance, todayDn) {
  const fields = {};
  const amount = Number(b && b.amount);
  if (!Number.isInteger(amount) || amount < 1) fields.amount = 'Enter an amount above zero.';
  else if (amount > balance) fields.amount = `That is more than the balance of ₱${(balance / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`;
  const day = b && b.paidOn ? parseIso(String(b.paidOn)) : todayDn;
  if (day === null) fields.paidOn = 'Enter the date it was paid.';
  else if (day > todayDn) fields.paidOn = 'The payment date cannot be in the future.';
  const method = (b && b.method) || 'cash';
  if (!METHODS.includes(method)) fields.method = 'Choose how it was paid.';
  if (Object.keys(fields).length) return { error: 'Check the highlighted fields.', fields };
  return {
    data: {
      amount, paidOn: new Date(day * DAY), method,
      reference: clean(b.reference, 120), note: clean(b.note),
    },
  };
}

module.exports = {
  DISCOUNTS, TERMS, METHODS, parseRequest, grant, initialTerms, decide, saleTerms, dueOn, dateDay, isoDate,
  receivable, parsePayment,
};
