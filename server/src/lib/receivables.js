// Invoices on payment terms (field orders delivered with termsDays) and their payments, 0.15.
// Cash orders count as paid on delivery and never appear here.
const prisma = require('../db');
const { dayOf } = require('./periods');
const { receivable, isoDate } = require('./orderTerms');

const livePayments = { where: { voidedAt: null }, select: { amount: true } };
const paidOf = (sale) => (sale.payments || []).reduce((n, p) => n + p.amount, 0);
const today = () => dayOf(new Date());

const invoiceInclude = {
  customer: { select: { id: true, clientUuid: true, name: true } },
  cashier: { select: { id: true, firstName: true, lastName: true } },
  order: { select: { id: true, clientUuid: true } },
  payments: {
    orderBy: [{ paidOn: 'asc' }, { id: 'asc' }],
    include: {
      receivedBy: { select: { id: true, firstName: true, lastName: true } },
      voidedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  },
};

const person = (u) => (u ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null);

/** An invoice on terms with its payments and where it stands today. */
function shapeInvoice(s, todayDn = today()) {
  const live = s.payments.filter((p) => !p.voidedAt);
  const r = receivable(s, live.reduce((n, p) => n + p.amount, 0), todayDn);
  return {
    saleId: s.id,
    orderId: s.order ? s.order.id : null,
    orderClientUuid: s.order ? s.order.clientUuid : null,
    customer: s.customer,
    agent: person(s.cashier),
    deliveredAt: s.soldAt,
    subtotal: s.subtotal,
    discountPct: s.discountPct,
    discount: s.discount,
    total: s.total,
    termsDays: s.termsDays,
    dueOn: isoDate(s.dueOn),
    ...r,
    payments: s.payments.map((p) => ({
      id: p.id, amount: p.amount, paidOn: isoDate(p.paidOn), method: p.method, reference: p.reference, note: p.note,
      receivedBy: person(p.receivedBy), createdAt: p.createdAt,
      voidedAt: p.voidedAt, voidedBy: person(p.voidedBy), voidReason: p.voidReason,
    })),
  };
}

/** What a store owes on invoices on terms: { balanceDue, overdueAmount, overdueCount, openCount }. */
async function customerBalance(customerId, todayDn = today()) {
  const sales = await prisma.sale.findMany({
    where: { customerId, termsDays: { not: null } },
    select: { total: true, termsDays: true, dueOn: true, payments: livePayments },
  });
  const out = { balanceDue: 0, overdueAmount: 0, overdueCount: 0, openCount: 0 };
  for (const s of sales) {
    const r = receivable(s, paidOf(s), todayDn);
    if (r.balance <= 0) continue;
    out.balanceDue += r.balance;
    out.openCount++;
    if (r.status === 'overdue') { out.overdueAmount += r.balance; out.overdueCount++; }
  }
  return out;
}

/** The invoice part of an order shape (delivered orders only). sale needs payments (not voided). */
function orderInvoice(sale, todayDn = today()) {
  if (!sale) return null;
  const r = receivable(sale, paidOf(sale), todayDn);
  return {
    subtotal: sale.subtotal, discountPct: sale.discountPct, discount: sale.discount, total: sale.total,
    termsDays: sale.termsDays, dueOn: isoDate(sale.dueOn),
    status: r.status, paid: r.paid, balance: r.balance, daysOverdue: r.daysOverdue,
  };
}

module.exports = { invoiceInclude, shapeInvoice, customerBalance, orderInvoice, livePayments, paidOf, today };
