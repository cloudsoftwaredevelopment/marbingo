const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, idParam } = require('../lib/http');
const { orderInclude, shapeOrder, shapeCustomer, parseLocation } = require('../lib/orders');
const { customerBalance } = require('../lib/receivables');
const { duplicatePairs, findMatches } = require('../lib/storeMatch');
const { mergeCustomers, MergeError } = require('../lib/customerMerge');

router.param('id', idParam('Store not found.'));
router.use(authenticate, requireRole('MANAGER', 'INVENTORY', 'AGENT'));

const TEXT = ['ownerName', 'phone', 'address', 'notes'];
const office = requireRole('MANAGER', 'INVENTORY');
const REVIEW_DAYS = 14;
const MAX_MATCHES = 5;

const personRef = (u) => (u ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null);
const withCreator = { createdBy: { select: { id: true, firstName: true, lastName: true, role: true } } };
const reviewShape = (c) => ({ ...shapeCustomer(c), createdBy: personRef(c.createdBy) });
const pairKey = (x, y) => (x < y ? `${x}:${y}` : `${y}:${x}`);

// Pairs office staff marked as different shops, as "lowId:highId" keys.
async function distinctKeys() {
  const rows = await prisma.storeDistinct.findMany({ select: { aId: true, bId: true } });
  return new Set(rows.map((r) => pairKey(r.aId, r.bId)));
}

// Matches for one store among the other active stores, minus pairs marked as different shops.
async function matchesFor(customer) {
  const [others, skip] = await Promise.all([
    prisma.customer.findMany({ where: { active: true, id: { not: customer.id } } }),
    distinctKeys(),
  ]);
  return findMatches(customer, others.filter((o) => !skip.has(pairKey(customer.id, o.id))), MAX_MATCHES)
    .map((m) => ({ customer: shapeCustomer(m.store), name: m.name, phone: m.phone, distanceM: m.distanceM }));
}

// Validates store fields; with partial=true only supplied fields are checked.
function parse(b, partial, user) {
  const fields = {};
  const data = {};
  if (!partial || b.name !== undefined) {
    const name = String(b.name || '').trim();
    if (!name) fields.name = 'Enter the store name.';
    else data.name = name;
  }
  for (const k of TEXT) if (b[k] !== undefined) data[k] = String(b[k] === null ? '' : b[k]).trim() || null;
  if (partial && b.active !== undefined) data.active = Boolean(b.active);
  const loc = parseLocation(b, user);
  if (loc.error) Object.assign(fields, loc.fields);
  else if (loc.data) Object.assign(data, loc.data);
  return { fields, data };
}

// agentId (for AGENT callers) limits the figures to that agent's own orders.
const totalsFor = async (ids, agentId) => {
  const mine = agentId ? { agentId } : {};
  const [orders, delivered] = await Promise.all([
    prisma.order.groupBy({ by: ['customerId'], where: { customerId: { in: ids }, ...mine }, _count: true }),
    prisma.sale.groupBy({
      by: ['customerId'], where: { customerId: { in: ids }, order: { isNot: null }, ...(agentId ? { cashierId: agentId } : {}) }, _sum: { total: true },
    }),
  ]);
  return {
    count: new Map(orders.map((r) => [r.customerId, r._count])),
    sum: new Map(delivered.map((r) => [r.customerId, r._sum.total || 0])),
  };
};

router.get('/', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const where = {};
  if (req.query.all !== '1') where.active = true;
  if (q) {
    where.OR = ['name', 'ownerName', 'phone', 'address'].map((k) => ({ [k]: { contains: q, mode: 'insensitive' } }));
  }
  if (req.query.located === '1') where.lat = { not: null };
  else if (req.query.located === '0') where.lat = null;
  const customers = await prisma.customer.findMany({ where, orderBy: { name: 'asc' } });
  const t = await totalsFor(customers.map((c) => c.id), req.user.role === 'AGENT' ? req.user.id : null);
  res.json(customers.map((c) => ({
    ...shapeCustomer(c), orderCount: t.count.get(c.id) || 0, totalDelivered: t.sum.get(c.id) || 0,
  })));
}));

// Office Review list: stores agents added in the last `days` (default 14), and pairs of active stores that look
// like one shop (similar name or same phone), leaving out pairs marked as different shops.
router.get('/review', office, wrap(async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || REVIEW_DAYS, 1), 90);
  const since = new Date(Date.now() - days * 86400000);
  const [active, skip] = await Promise.all([
    prisma.customer.findMany({ where: { active: true }, include: withCreator, orderBy: { id: 'asc' } }),
    distinctKeys(),
  ]);
  const pairs = duplicatePairs(active, Infinity).filter((p) => !skip.has(pairKey(p.a.id, p.b.id)));
  const count = new Map();
  for (const p of pairs) for (const c of [p.a, p.b]) count.set(c.id, (count.get(c.id) || 0) + 1);
  const added = active
    .filter((c) => c.createdBy && c.createdBy.role === 'AGENT' && c.createdAt >= since)
    .sort((x, y) => y.createdAt - x.createdAt);
  res.json({
    days,
    newStores: added.map((c) => ({ ...reviewShape(c), matchCount: count.get(c.id) || 0 })),
    duplicates: pairs.slice(0, 100).map((p) => ({
      a: reviewShape(p.a), b: reviewShape(p.b), name: p.name, phone: p.phone, distanceM: p.distanceM,
    })),
    duplicateCount: pairs.length,
  });
}));

// "Not the same shop": keeps a pair off the possible duplicates. Body { otherId }.
router.post('/:id/distinct', office, wrap(async (req, res) => {
  const otherId = Number((req.body || {}).otherId);
  if (!Number.isInteger(otherId) || otherId === req.id) return fail(res, 400, 'Pick the other store.');
  const found = await prisma.customer.count({ where: { id: { in: [req.id, otherId] } } });
  if (found !== 2) return fail(res, 404, 'Store not found.');
  const [aId, bId] = req.id < otherId ? [req.id, otherId] : [otherId, req.id];
  await prisma.storeDistinct.upsert({ where: { aId_bId: { aId, bId } }, create: { aId, bId, byId: req.user.id }, update: {} });
  res.json({ ok: true });
}));

// Merge this (duplicate) store into the store to keep: MANAGER only, lib/customerMerge.js. Body { intoId }.
router.post('/:id/merge', requireRole('MANAGER'), wrap(async (req, res) => {
  const intoId = Number((req.body || {}).intoId);
  if (!Number.isInteger(intoId) || intoId < 1) return fail(res, 400, 'Pick the store to keep.', { intoId: 'Pick the store to keep.' });
  try {
    const { target, moved } = await mergeCustomers(req.id, intoId, req.user.id);
    res.json({ customer: shapeCustomer(target), moved });
  } catch (e) {
    if (e instanceof MergeError) return fail(res, e.status, e.message);
    throw e;
  }
}));

router.get('/:id', wrap(async (req, res) => {
  const customer = await prisma.customer.findUnique({
    where: { id: req.id },
    include: { mergedInto: { select: { id: true, name: true } }, mergedBy: { select: { id: true, firstName: true, lastName: true } } },
  });
  if (!customer) return fail(res, 404, 'Store not found.');
  const where = { customerId: customer.id };
  if (req.user.role === 'AGENT') where.agentId = req.user.id;
  const orders = await prisma.order.findMany({
    where, include: orderInclude, orderBy: [{ orderedAt: 'desc' }, { id: 'desc' }], take: 200,
  });
  const t = await totalsFor([customer.id], req.user.role === 'AGENT' ? req.user.id : null);
  const isOffice = req.user.role === 'MANAGER' || req.user.role === 'INVENTORY';
  res.json({
    customer: shapeCustomer(customer),
    mergedInto: customer.mergedInto ? { ...customer.mergedInto, at: customer.mergedAt, by: personRef(customer.mergedBy) } : null,
    // Possible duplicates of this store (office only; none once it was merged away).
    matches: isOffice && customer.active && !customer.mergedIntoId ? await matchesFor(customer) : [],
    orders: orders.map(shapeOrder),
    totals: {
      orderCount: t.count.get(customer.id) || 0,
      pendingCount: await prisma.order.count({ where: { ...where, status: 'pending' } }),
      totalDelivered: t.sum.get(customer.id) || 0,
      // Invoices on payment terms still owed (0.15): balanceDue, overdueAmount, overdueCount, openCount.
      ...(isOffice ? await customerBalance(customer.id) : {}),
    },
  });
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body || {};
  const clientUuid = typeof b.clientUuid === 'string' && b.clientUuid.trim() ? b.clientUuid.trim() : undefined;
  if (clientUuid) {
    const existing = await prisma.customer.findUnique({ where: { clientUuid } });
    if (existing) return res.json({ customer: shapeCustomer(existing) });
  }
  const { fields, data } = parse(b, false, req.user);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  try {
    const customer = await prisma.customer.create({ data: { ...data, clientUuid, createdById: req.user.id } });
    res.status(201).json({ customer: shapeCustomer(customer) });
  } catch (e) {
    // A concurrent request with the same clientUuid won the race.
    if (e.code === 'P2002' && clientUuid) {
      return res.json({ customer: shapeCustomer(await prisma.customer.findUnique({ where: { clientUuid } })) });
    }
    throw e;
  }
}));

router.put('/:id', wrap(async (req, res) => {
  const existing = await prisma.customer.findUnique({ where: { id: req.id } });
  if (!existing) return fail(res, 404, 'Store not found.');
  if (req.user.role === 'AGENT' && existing.createdById !== req.user.id) {
    return fail(res, 403, 'You do not have access to this.');
  }
  const { fields, data } = parse(req.body || {}, true, req.user);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  if (existing.mergedIntoId && data.active === true) {
    return fail(res, 400, 'This store was merged into another store, so it cannot be made active again.');
  }
  const customer = await prisma.customer.update({ where: { id: req.id }, data });
  res.json({ customer: shapeCustomer(customer) });
}));

router.put('/:id/location', requireRole('MANAGER', 'INVENTORY'), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.lat === undefined || b.lng === undefined || b.lat === null || b.lng === null) {
    return fail(res, 400, 'Check the highlighted fields.', { lat: 'Enter the latitude.', lng: 'Enter the longitude.' });
  }
  const loc = parseLocation({ lat: b.lat, lng: b.lng }, req.user);
  if (loc.error) return fail(res, 400, loc.error, loc.fields);
  if (!(await prisma.customer.findUnique({ where: { id: req.id }, select: { id: true } }))) return fail(res, 404, 'Store not found.');
  const customer = await prisma.customer.update({ where: { id: req.id }, data: loc.data });
  res.json({ customer: shapeCustomer(customer) });
}));

module.exports = router;
