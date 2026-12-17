const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, idParam } = require('../lib/http');
const { parseIso, startOfDay } = require('../lib/periods');
const { packInclude, repriceLine } = require('../lib/packs');
const { text, upsertCustomers } = require('../lib/customerSync');
const { storeIdFor, resolveCustomer, resolveCustomerId } = require('../lib/customerMerge');
const { parseSource, validateBooking, nearestPoint, whereWasAgent, WINDOW_MS } = require('../lib/phoneOrders');
const {
  priceLine, mergeLines, deliveryQuantities, parseDate, orderInclude, shapeOrder,
} = require('../lib/orders');
const { parseRequest, initialTerms, decide, saleTerms } = require('../lib/orderTerms');
const { blockOutOfStock, trimToStock, ALL_OUT_REASON } = require('../lib/stockBlock');
const { customerBalance } = require('../lib/receivables');

router.param('id', idParam('Order not found.'));
router.use(authenticate);

const MAX_BATCH = 100;
const STATUSES = ['pending', 'delivered', 'cancelled'];
const staff = requireRole('MANAGER', 'INVENTORY');
const manager = requireRole('MANAGER');
const seeOrders = requireRole('MANAGER', 'INVENTORY', 'AGENT');

class OrderError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Creates a new order (the part shared by the tablet batch and the website booking). The caller has already
// resolved the store and checked replays. `lines` = mergeLines().lines, `asked` = parseRequest() result,
// `src` = { source, contactName?, contactVia? }, `user` = who is booking (decides discount/terms approval).
// → { order } (shaped; `replay: true` if the clientUuid was taken by a concurrent request) | { error, field? }
async function createOrder({
  clientUuid, customerId, agentId, orderedAt, notes, visitClientUuid, cancelReason, lines: askedLines, asked, src, bookedById, user,
}) {
  if (!customerId) return { error: 'Unknown store.' };
  const items = await prisma.item.findMany({ where: { id: { in: askedLines.map((l) => l.itemId) } }, include: packInclude });
  const byId = new Map(items.map((i) => [i.id, i]));
  const bad = askedLines.find((l) => !byId.has(l.itemId));
  if (bad) return { error: `Unknown item ${bad.itemId}.`, field: 'lines' };
  let lines = askedLines.map((l) => priceLine(byId.get(l.itemId), l.qty));
  // 0.17: with the switch on, a new order is trimmed to the stock on hand (replays are never trimmed).
  let stockCuts = null;
  let allOut = false;
  if (!cancelReason && await blockOutOfStock(prisma)) {
    const { kept, cuts } = trimToStock(askedLines, byId);
    if (cuts.length) stockCuts = cuts;
    if (kept.length) lines = kept.map((l) => priceLine(byId.get(l.itemId), l.qty));
    else allOut = true; // keep the lines as asked, but the order is cancelled
  }
  const subtotal = lines.reduce((n, l) => n + l.lineTotal, 0);
  const phone = src.source === 'phone';

  try {
    const created = await prisma.order.create({
      data: {
        clientUuid, customerId, agentId, orderedAt, notes,
        // Phone orders have no visit (no photos); visit orders keep the tablet's visit link.
        visitClientUuid: phone ? null : visitClientUuid,
        source: src.source,
        ...(phone ? { contactName: src.contactName, contactVia: src.contactVia } : {}),
        ...(bookedById ? { bookedById } : {}),
        // Cancelled on the device before it ever synced: record it so it can never be delivered.
        ...(cancelReason ? { status: 'cancelled', cancelledReason: cancelReason } : {}),
        ...(allOut ? { status: 'cancelled', cancelledReason: ALL_OUT_REASON } : {}),
        ...(stockCuts ? { stockCuts } : {}),
        ...initialTerms(subtotal, asked, user),
        lines: { create: lines },
      },
      include: orderInclude,
    });
    return { order: shapeOrder(created) };
  } catch (e) {
    if (e.code === 'P2002') {
      const dup = await prisma.order.findUnique({ where: { clientUuid }, include: orderInclude });
      if (dup) return { order: shapeOrder(dup), replay: true };
    }
    console.error(e);
    return { error: 'Could not save this order.' };
  }
}

async function processOrder(o, user, customerIds) {
  const clientUuid = typeof (o && o.clientUuid) === 'string' ? o.clientUuid.trim() : '';
  if (!clientUuid) return { clientUuid: '', ok: false, error: 'Missing order id.' };
  const fail_ = (error) => ({ clientUuid, ok: false, error });

  const cancelReason = text(o.cancelReason);
  const existing = await prisma.order.findUnique({ where: { clientUuid }, include: orderInclude });
  if (existing) {
    // Never reveal another agent's order through a replayed (or guessed) clientUuid.
    if (existing.agentId !== user.id) return fail_('That order id belongs to another agent.');
    // Offline cancel of an order whose first upload did reach the server.
    if (cancelReason && existing.status === 'pending') {
      const cancelled = await prisma.order.update({
        where: { id: existing.id }, data: { status: 'cancelled', cancelledReason: cancelReason }, include: orderInclude,
      });
      return { clientUuid, ok: true, order: shapeOrder(cancelled) };
    }
    return { clientUuid, ok: true, order: shapeOrder(existing) };
  }

  // Follows merges: an order queued for a duplicate store lands on the store that was kept.
  const customerId = await storeIdFor(o, customerIds);
  if (!customerId) return fail_('Unknown store.');

  const merged = mergeLines(o.lines);
  if (merged.error) return fail_(merged.error);
  // Discount / payment terms asked on the tablet (0.15); absent from older apps.
  const asked = parseRequest(o);
  if (asked.error) return fail_(asked.error);
  // 0.18: phone orders carry who ordered and how; apps <= 0.17 send nothing = visit.
  const src = parseSource(o);
  if (src.error) return fail_(src.error);

  const r = await createOrder({
    clientUuid, customerId, agentId: user.id,
    orderedAt: parseDate(o.orderedAt, new Date()),
    notes: text(o.notes),
    visitClientUuid: typeof o.visitClientUuid === 'string' && o.visitClientUuid.trim() ? o.visitClientUuid.trim().slice(0, 64) : null,
    cancelReason, lines: merged.lines, asked, src, user,
  });
  return r.error ? fail_(r.error) : { clientUuid, ok: true, order: r.order };
}

router.post('/batch', requireRole('MANAGER', 'AGENT'), wrap(async (req, res) => {
  const b = req.body || {};
  const orders = Array.isArray(b.orders) ? b.orders : [];
  const customers = Array.isArray(b.customers) ? b.customers : [];
  if (orders.length > MAX_BATCH) return fail(res, 400, `Send at most ${MAX_BATCH} orders at a time.`);

  const saved = await upsertCustomers(customers, req.user);
  const customerIds = new Map(saved.map((c) => [c.clientUuid, c.id]));
  const results = [];
  for (const o of orders) results.push(await processOrder(o, req.user, customerIds));
  res.json({ customers: saved, results });
}));

// Office staff book a phone order on the website for an agent (0.18).
router.post('/', staff, wrap(async (req, res) => {
  const v = validateBooking(req.body);
  if (v.error) return fail(res, 400, v.error, v.fields);
  const b = v.value;

  // A repeat of the same booking (double click, retry) returns the order made the first time.
  const existing = await prisma.order.findUnique({ where: { clientUuid: b.clientUuid }, include: orderInclude });
  if (existing) {
    if (existing.bookedById === req.user.id) return res.json({ order: shapeOrder(existing) });
    return fail(res, 400, 'That order id is already used.', { clientUuid: 'That order id is already used.' });
  }

  const store = await prisma.customer.findUnique({ where: { id: b.customerId } });
  if (!store) return fail(res, 400, 'Store not found.', { customerId: 'Store not found.' });
  if (store.mergedIntoId) {
    const kept = await resolveCustomer({ id: store.id });
    const msg = kept && kept.id !== store.id
      ? `“${store.name}” was merged into “${kept.name}”. Book the order on “${kept.name}”.`
      : `“${store.name}” was merged into another store. Book the order on the store that was kept.`;
    return fail(res, 400, msg, { customerId: msg });
  }
  if (!store.active) return fail(res, 400, `“${store.name}” is inactive.`, { customerId: `“${store.name}” is inactive.` });

  if (b.agentId !== req.user.id) {
    const agent = await prisma.user.findFirst({ where: { id: b.agentId, role: 'AGENT', active: true }, select: { id: true } });
    if (!agent) return fail(res, 400, 'Pick an active agent.', { agentId: 'Pick an active agent.' });
  }

  const r = await createOrder({
    clientUuid: b.clientUuid, customerId: store.id, agentId: b.agentId, orderedAt: new Date(), notes: b.notes,
    visitClientUuid: null, cancelReason: null, lines: b.lines, asked: b.asked,
    src: { source: 'phone', contactName: b.contactName, contactVia: b.contactVia },
    bookedById: req.user.id, user: req.user,
  });
  if (r.error) return fail(res, r.field ? 400 : 500, r.error, r.field ? { [r.field]: r.error } : undefined);
  if (r.replay) {
    // Lost a race with the same booking from this user → return it; anyone else's id is taken.
    if (r.order.bookedBy && r.order.bookedBy.id === req.user.id) return res.json({ order: r.order });
    return fail(res, 400, 'That order id is already used.', { clientUuid: 'That order id is already used.' });
  }
  res.status(201).json({ order: r.order });
}));

// Help for the booking form: active agents A–Z, and the agent who last dealt with the store.
router.get('/book-options', staff, wrap(async (req, res) => {
  const users = await prisma.user.findMany({
    where: { role: 'AGENT', active: true }, select: { id: true, firstName: true, lastName: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }],
  });
  const agents = users.map((u) => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }));
  let defaultAgentId = null;
  const raw = Number(req.query.customerId);
  const customerId = Number.isInteger(raw) && raw > 0 ? await resolveCustomerId(raw) : null;
  if (customerId) {
    // Only active agents count: an order an office user booked for themselves ("Office (me)") doesn't reset it.
    const agentId = { in: agents.map((a) => a.id) };
    const [o, v] = await Promise.all([
      prisma.order.findFirst({ where: { customerId, agentId }, orderBy: [{ orderedAt: 'desc' }, { id: 'desc' }], select: { agentId: true, orderedAt: true } }),
      prisma.visit.findFirst({ where: { customerId, agentId }, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], select: { agentId: true, startedAt: true } }),
    ]);
    const latest = o && v ? (v.startedAt > o.orderedAt ? v : o) : (o || v);
    if (latest) defaultAgentId = latest.agentId;
  }
  res.json({ agents, defaultAgentId });
}));

router.get('/pending-count', staff, wrap(async (req, res) => {
  const [pending, approvals] = await Promise.all([
    prisma.order.count({ where: { status: 'pending' } }),
    prisma.order.count({ where: { status: 'pending', approval: 'pending' } }),
  ]);
  res.json({ pending, approvals });
}));

router.get('/', seeOrders, wrap(async (req, res) => {
  const where = {};
  const q = req.query;
  if (req.user.role === 'AGENT') where.agentId = req.user.id;
  else if (q.agentId !== undefined) where.agentId = Number(q.agentId) || -1;
  if (q.customerId !== undefined) where.customerId = Number(q.customerId) || -1;
  if (q.source === 'phone' || q.source === 'visit') where.source = q.source;
  if (q.from || q.to) {
    const a = q.from ? parseIso(q.from) : null;
    const z = q.to ? parseIso(q.to) : null;
    if ((q.from && a === null) || (q.to && z === null) || (a !== null && z !== null && z < a)) {
      return fail(res, 400, 'Choose a start date before the end date');
    }
    where.orderedAt = {};
    if (a !== null) where.orderedAt.gte = startOfDay(a);
    if (z !== null) where.orderedAt.lt = startOfDay(z + 1);
  }
  // "Needs approval": pending orders whose discount / terms a manager hasn't decided yet.
  const needsApproval = { status: 'pending', approval: 'pending' };
  const listWhere = q.approval === 'pending'
    ? { ...where, ...needsApproval }
    : { ...where, ...(STATUSES.includes(q.status) ? { status: q.status } : {}) };
  const [list, grouped, approvals] = await Promise.all([
    prisma.order.findMany({
      where: listWhere,
      include: orderInclude,
      orderBy: [{ orderedAt: 'desc' }, { id: 'desc' }],
      take: 200,
    }),
    prisma.order.groupBy({ by: ['status'], where, _count: true }),
    prisma.order.count({ where: { ...where, ...needsApproval } }),
  ]);
  const counts = { pending: 0, delivered: 0, cancelled: 0, approvals };
  for (const g of grouped) counts[g.status] = g._count;
  res.json({ orders: list.map(shapeOrder), counts });
}));

// Loads an order the caller may see (agents: own only), else answers 404.
async function loadOrder(req, res) {
  const order = await prisma.order.findUnique({ where: { id: req.id }, include: orderInclude });
  if (!order || (req.user.role === 'AGENT' && order.agentId !== req.user.id)) {
    fail(res, 404, 'Order not found.');
    return null;
  }
  return order;
}



router.get('/:id', seeOrders, wrap(async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  // Office staff deciding a discount / terms see what the store already owes.
  const office = req.user.role !== 'AGENT';
  const store = office ? await customerBalance(order.customerId) : undefined;
  // 0.18: for a phone order taken on the tablet, where the agent was when it was booked (office only).
  let where;
  if (office) {
    where = null;
    if (order.source === 'phone' && !order.bookedById) {
      const t = order.orderedAt.getTime();
      const [points, pin] = await Promise.all([
        prisma.locationPoint.findMany({
          where: { agentId: order.agentId, recordedAt: { gte: new Date(t - WINDOW_MS), lte: new Date(t + WINDOW_MS) } },
          select: { recordedAt: true, lat: true, lng: true },
        }),
        prisma.customer.findUnique({ where: { id: order.customerId }, select: { lat: true, lng: true } }),
      ]);
      where = whereWasAgent(nearestPoint(points, order.orderedAt), pin);
    }
  }
  res.json({ order: shapeOrder(order), ...(store ? { storeBalance: store } : {}), ...(office ? { where } : {}) });
}));

// A manager grants the discount / payment terms the agent asked for, grants less, or declines (all zero).
router.post('/:id/approval', manager, wrap(async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  const d = decide(order, req.body, req.user);
  if (d.error) return fail(res, order.status !== 'pending' ? 409 : 400, d.error);
  // Conditional: a delivery or cancel that landed meanwhile wins.
  const r = await prisma.order.updateMany({ where: { id: order.id, status: 'pending' }, data: d.data });
  if (r.count !== 1) return fail(res, 409, 'This order is no longer pending.');
  res.json({ order: shapeOrder(await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude })) });
}));

router.post('/:id/deliver', staff, wrap(async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  if (order.status === 'delivered') return res.json({ order: shapeOrder(order) });
  if (order.status === 'cancelled') return fail(res, 409, 'This order was cancelled.');
  if (order.approval === 'pending') {
    return fail(res, 409, 'Waiting for a manager to approve the discount or payment terms.');
  }

  const q = deliveryQuantities(order.lines, (req.body || {}).lines);
  if (q.error) return fail(res, 400, q.error);
  const qtyBy = new Map(q.lines.map((l) => [l.itemId, l.qty]));

  const result = await prisma.$transaction(async (tx) => {
    // Claim the order first so a concurrent delivery or cancel can't also run.
    const now = new Date();
    const claim = await tx.order.updateMany({
      // approval: not pending — a request that arrived after the check above still blocks.
      where: { id: order.id, status: 'pending', approval: { not: 'pending' } },
      data: { status: 'delivered', deliveredAt: now, deliveredById: req.user.id },
    });
    if (claim.count !== 1) {
      const fresh = await tx.order.findUnique({ where: { id: order.id }, include: orderInclude });
      if (fresh.status === 'pending') throw new OrderError(409, 'Waiting for a manager to approve the discount or payment terms.');
      return { order: fresh };
    }
    const saleLines = [];
    for (const l of order.lines) {
      const qty = qtyBy.get(l.itemId);
      if (qty > 0) {
        const r = await tx.item.updateMany({
          where: { id: l.itemId, qtyOnHand: { gte: qty } },
          data: { qtyOnHand: { decrement: qty } },
        });
        if (r.count !== 1) {
          const fresh = await tx.item.findUnique({ where: { id: l.itemId } });
          throw new OrderError(409, `Not enough stock for "${l.item.name}" (${fresh.qtyOnHand} left).`);
        }
        const priced = repriceLine(l, qty);
        saleLines.push({ itemId: l.itemId, qty, unitPrice: l.unitPrice, lineTotal: priced.total, breakdown: priced.parts });
      }
      await tx.orderLine.update({ where: { id: l.id }, data: { deliveredQty: qty } });
    }
    // Granted discount on what was actually delivered; terms give the invoice a due date. Re-read after the claim:
    // a decision changed after loadOrder is seen here, and none can land now (approval needs status pending).
    const granted = await tx.order.findUnique({ where: { id: order.id }, select: { discountPct: true, termsDays: true } });
    const terms = saleTerms(granted, saleLines.reduce((n, l) => n + l.lineTotal, 0), now);
    const sale = await tx.sale.create({
      data: {
        soldAt: now, cashierId: order.agentId, channel: 'field', customerId: order.customerId,
        ...terms,
        lines: { create: saleLines },
      },
    });
    await tx.stockMove.createMany({
      data: saleLines.map((l) => ({ itemId: l.itemId, change: -l.qty, reason: 'sale', byId: req.user.id, at: now })),
    });
    await tx.order.update({ where: { id: order.id }, data: { saleId: sale.id } });
    return { order: await tx.order.findUnique({ where: { id: order.id }, include: orderInclude }) };
  }).catch((e) => (e instanceof OrderError ? e : Promise.reject(e)));

  if (result instanceof OrderError) return fail(res, result.status, result.message);
  if (result.order.status === 'cancelled') return fail(res, 409, 'This order was cancelled.');
  res.json({ order: shapeOrder(result.order) });
}));

router.post('/:id/cancel', seeOrders, wrap(async (req, res) => {
  const order = await loadOrder(req, res);
  if (!order) return;
  if (order.status === 'delivered') return fail(res, 409, 'A delivered order cannot be cancelled.');
  if (order.status === 'cancelled') return res.json({ order: shapeOrder(order) });
  const reason = text((req.body || {}).reason);
  const r = await prisma.order.updateMany({
    where: { id: order.id, status: 'pending' },
    data: { status: 'cancelled', cancelledReason: reason },
  });
  if (r.count !== 1) return fail(res, 409, 'This order is no longer pending.');
  res.json({ order: shapeOrder(await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude })) });
}));

module.exports = router;
