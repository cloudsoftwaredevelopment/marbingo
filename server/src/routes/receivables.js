// Receivables (0.15): field-order invoices delivered on 30/60-day terms, and the payments staff record for them.
const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, idParam } = require('../lib/http');
const { parsePayment, receivable } = require('../lib/orderTerms');
const { invoiceInclude, shapeInvoice, today } = require('../lib/receivables');

router.param('id', idParam('Invoice not found.'));
router.param('paymentId', idParam('Payment not found.'));
router.use(authenticate);

const office = requireRole('MANAGER', 'INVENTORY');
const manager = requireRole('MANAGER');
const STATUSES = ['overdue', 'due', 'unpaid', 'paid'];
const DUE_SOON_DAYS = 7;
const MAX_ROWS = 2000;

class PayError extends Error {
  constructor(status, message, fields) { super(message); this.status = status; this.fields = fields; }
}

const filterFor = (status) => ({
  overdue: (r) => r.status === 'overdue',
  // Due within a week (not overdue yet), paid partly or not at all.
  due: (r) => (r.status === 'due' || r.status === 'partial') && r.daysLeft <= DUE_SOON_DAYS,
  unpaid: (r) => r.balance > 0,
  paid: (r) => r.status === 'paid',
}[status]);

const sorters = {
  overdue: (a, b) => b.daysOverdue - a.daysOverdue || b.balance - a.balance,
  due: (a, b) => a.dueOn.localeCompare(b.dueOn),
  unpaid: (a, b) => b.daysOverdue - a.daysOverdue || a.dueOn.localeCompare(b.dueOn),
  paid: (a, b) => new Date(b.deliveredAt) - new Date(a.deliveredAt),
};

// GET /api/receivables?status=overdue|due|unpaid|paid&customerId=&agentId=
router.get('/', office, wrap(async (req, res) => {
  const q = req.query;
  const status = STATUSES.includes(q.status) ? q.status : 'unpaid';
  const where = { termsDays: { not: null } };
  if (q.customerId !== undefined) where.customerId = Number(q.customerId) || -1;
  if (q.agentId !== undefined) where.cashierId = Number(q.agentId) || -1;
  const sales = await prisma.sale.findMany({ where, include: invoiceInclude, orderBy: { soldAt: 'desc' }, take: MAX_ROWS });
  const todayDn = today();
  const all = sales.map((s) => shapeInvoice(s, todayDn));
  const counts = { overdue: 0, due: 0, unpaid: 0, paid: 0 };
  const totals = { balanceDue: 0, overdueAmount: 0 };
  for (const r of all) {
    for (const k of STATUSES) if (filterFor(k)(r)) counts[k]++;
    totals.balanceDue += r.balance;
    if (r.status === 'overdue') totals.overdueAmount += r.balance;
  }
  const invoices = all.filter(filterFor(status)).sort(sorters[status]).slice(0, 300);
  res.json({ status, invoices, counts, totals });
}));

// Sidebar badge: how many invoices are overdue.
router.get('/summary', office, wrap(async (req, res) => {
  const sales = await prisma.sale.findMany({
    where: { termsDays: { not: null } },
    select: { total: true, termsDays: true, dueOn: true, payments: { where: { voidedAt: null }, select: { amount: true } } },
  });
  const todayDn = today();
  let overdueCount = 0;
  let overdueAmount = 0;
  for (const s of sales) {
    const r = receivable(s, s.payments.reduce((n, p) => n + p.amount, 0), todayDn);
    if (r.status === 'overdue') { overdueCount++; overdueAmount += r.balance; }
  }
  res.json({ overdueCount, overdueAmount });
}));

router.get('/:id', office, wrap(async (req, res) => {
  const sale = await prisma.sale.findUnique({ where: { id: req.id }, include: invoiceInclude });
  if (!sale || !sale.termsDays) return fail(res, 404, 'Invoice not found.');
  res.json({ invoice: shapeInvoice(sale) });
}));

// Locks the invoice row, so two payments can't both fit the same balance.
async function lockInvoice(tx, saleId) {
  const rows = await tx.$queryRaw`SELECT id FROM sales WHERE id = ${saleId} AND terms_days IS NOT NULL FOR UPDATE`;
  if (!rows.length) throw new PayError(404, 'Invoice not found.');
  return tx.sale.findUnique({ where: { id: saleId }, include: invoiceInclude });
}

// The order's updatedAt moves so the agent's tablet pulls the new balance.
const touchOrder = (tx, saleId) => tx.order.updateMany({ where: { saleId }, data: { updatedAt: new Date() } });

const send = (res, p) => p.then(
  (invoice) => res.json({ invoice }),
  (e) => { if (e instanceof PayError) return fail(res, e.status, e.message, e.fields); throw e; },
);

// POST /api/receivables/:id/payments { amount (centavos), paidOn 'YYYY-MM-DD', method, reference, note }
router.post('/:id/payments', office, wrap(async (req, res) => send(res, prisma.$transaction(async (tx) => {
  const sale = await lockInvoice(tx, req.id);
  const todayDn = today();
  const current = shapeInvoice(sale, todayDn);
  if (current.balance <= 0) throw new PayError(409, 'This invoice is already paid.');
  const p = parsePayment(req.body, current.balance, todayDn);
  if (p.error) throw new PayError(400, p.error, p.fields);
  await tx.payment.create({ data: { ...p.data, saleId: sale.id, receivedById: req.user.id } });
  await touchOrder(tx, sale.id);
  return shapeInvoice(await tx.sale.findUnique({ where: { id: sale.id }, include: invoiceInclude }), todayDn);
}))));

// POST /api/receivables/payments/:paymentId/void { reason } — MANAGER. Kept on record, no longer counted.
router.post('/payments/:paymentId/void', manager, wrap(async (req, res) => {
  const reason = String((req.body || {}).reason || '').trim().slice(0, 500);
  if (!reason) return fail(res, 400, 'Say why this payment is voided.', { reason: 'Say why this payment is voided.' });
  const payment = await prisma.payment.findUnique({ where: { id: req.id } });
  if (!payment) return fail(res, 404, 'Payment not found.');
  return send(res, prisma.$transaction(async (tx) => {
    await lockInvoice(tx, payment.saleId);
    const r = await tx.payment.updateMany({
      where: { id: payment.id, voidedAt: null },
      data: { voidedAt: new Date(), voidedById: req.user.id, voidReason: reason },
    });
    if (r.count !== 1) throw new PayError(409, 'This payment was already voided.');
    await touchOrder(tx, payment.saleId);
    return shapeInvoice(await tx.sale.findUnique({ where: { id: payment.saleId }, include: invoiceInclude }));
  }));
}));

module.exports = router;
