const router = require('express').Router();
const { blockOutOfStock } = require('../lib/stockBlock');
const { Prisma } = require('@prisma/client');
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap } = require('../lib/http');
const { ALWAYS_SCHEDULE } = require('../lib/tracking');
const { packInclude, shapeItem } = require('../lib/packs');
const { orderInclude, shapeOrder, shapeCustomer, shapeStoreOrder, storeOrderInclude } = require('../lib/orders');

router.use(authenticate);

// Rows are stamped with their write time, not commit time, so a transaction still open during the
// previous pull can commit with updatedAt < since. Re-send a window before `since`; device upserts are idempotent.
const OVERLAP_MS = 5 * 60 * 1000;

// Store history for an agent's tablet: other agents' orders, the newest HISTORY_PER_STORE per store from the
// last HISTORY_DAYS, so a store's Orders tab shows them offline. The tablet keeps them read-only and prunes
// to the same limits. `after` (or null for everything) is the incremental cut-off.
const HISTORY_DAYS = 180;
const HISTORY_PER_STORE = 10;
async function storeOrdersFor(agentId, after, now) {
  const from = new Date(now.getTime() - HISTORY_DAYS * 86400000);
  const rows = await prisma.$queryRaw`
    SELECT id FROM (
      SELECT o.id, o.updated_at,
             row_number() OVER (PARTITION BY o.customer_id ORDER BY o.ordered_at DESC, o.id DESC) AS rn
      FROM orders o
      WHERE o.agent_id <> ${agentId} AND o.ordered_at >= ${from}
    ) t
    WHERE rn <= ${HISTORY_PER_STORE} ${after ? Prisma.sql`AND updated_at > ${after}` : Prisma.empty}`;
  if (!rows.length) return [];
  return prisma.order.findMany({ where: { id: { in: rows.map((r) => r.id) } }, include: storeOrderInclude, orderBy: { id: 'asc' } });
}

router.get('/pull', requireRole('MANAGER', 'AGENT'), wrap(async (req, res) => {
  // Captured before the queries so rows changed mid-pull are picked up next time.
  const serverTime = new Date();
  let since = null;
  if (req.query.since) {
    since = new Date(String(req.query.since));
    if (Number.isNaN(since.getTime())) return fail(res, 400, 'since must be an ISO date.');
  }
  const changed = since ? { updatedAt: { gt: new Date(since.getTime() - OVERLAP_MS) } } : {};

  const isAgent = req.user.role === 'AGENT';
  const [items, categories, customers, orders, packTypes, storeOrders] = await Promise.all([
    prisma.item.findMany({ where: changed, include: { category: { select: { name: true } }, ...packInclude }, orderBy: { id: 'asc' } }),
    prisma.category.findMany({ orderBy: { name: 'asc' } }),
    prisma.customer.findMany({ where: changed, orderBy: { id: 'asc' } }),
    prisma.order.findMany({ where: { ...changed, ...(isAgent ? { agentId: req.user.id } : {}) }, include: orderInclude, orderBy: { id: 'asc' } }),
    prisma.packType.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
    // Managers already get every order above.
    isAgent ? storeOrdersFor(req.user.id, changed.updatedAt ? changed.updatedAt.gt : null, serverTime) : [],
  ]);

  // Truck agents (an AGENT assigned to an active truck) also get the truck's stock; everyone else null.
  // Always the full stock list (nonzero rows), never incremental: the tablet replaces its copy.
  let truck = null;
  if (isAgent) {
    const t = await prisma.truck.findUnique({ where: { agentId: req.user.id } });
    if (t && t.active) {
      const [period, stock] = await Promise.all([
        prisma.truckPeriod.findFirst({ where: { truckId: t.id, status: { not: 'closed' } } }),
        prisma.truckStock.findMany({ where: { truckId: t.id, qty: { not: 0 } }, orderBy: { itemId: 'asc' } }),
      ]);
      truck = {
        id: t.id, name: t.name, plate: t.plate, driverName: t.driverName,
        period: period ? { id: period.id, month: period.month, status: period.status } : null,
        stock: stock.map((s) => ({ itemId: s.itemId, qty: s.qty })),
      };
    }
  }

  res.json({
    serverTime,
    trackingSchedule: ALWAYS_SCHEDULE, // old apps (< 0.13) only: they track all day, every day
    trackingConsentAt: req.user.trackingConsentAt,
    blockOutOfStock: await blockOutOfStock(prisma),
    truck,
    items: items.map(shapeItem).map((i) => ({
      id: i.id, name: i.name, sku: i.sku, unit: i.unit,
      categoryId: i.categoryId, category: i.category ? i.category.name : null,
      sellingPrice: i.sellingPrice, packs: i.packs,
      qtyOnHand: i.qtyOnHand, imageUrl: i.imageUrl, updatedAt: i.updatedAt,
    })),
    packTypes: packTypes.map((t) => ({ id: t.id, name: t.name, defaultSize: t.defaultSize, sort: t.sort, active: t.active })),
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    customers: customers.map(shapeCustomer),
    orders: orders.map(shapeOrder),
    storeOrders: storeOrders.map(shapeStoreOrder), // 0.14+: other agents' orders for store history (read-only)
  });
}));

module.exports = router;
