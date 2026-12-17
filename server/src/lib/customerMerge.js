// Merging a duplicate store into the one to keep, and following merges when a tablet refers to the old one.
const prisma = require('../db');

const MAX_HOPS = 5;

// The store a request means: looks it up by { id } or { clientUuid } and follows merges, so orders, visits
// and truck sales queued on a tablet for a merged duplicate land on the store that was kept. null if none.
async function resolveCustomer(where, db = prisma) {
  let c = await db.customer.findUnique({ where });
  for (let hops = 0; c && c.mergedIntoId && hops < MAX_HOPS; hops++) {
    c = await db.customer.findUnique({ where: { id: c.mergedIntoId } });
  }
  return c;
}

// Same for an id that may be null; returns the id of the store that was kept.
async function resolveCustomerId(id, db = prisma) {
  if (id == null) return null;
  const c = await resolveCustomer({ id }, db);
  return c ? c.id : null;
}

// The kept store's id for a tablet record naming its store by `customerClientUuid` and/or server `customerId`
// (tried in that order). `known` maps clientUuids of stores saved in the same batch to their ids. null if none.
async function storeIdFor(rec, known = new Map(), db = prisma) {
  let c = null;
  if (rec.customerClientUuid) {
    const id = known.get(rec.customerClientUuid);
    c = await resolveCustomer(id ? { id } : { clientUuid: String(rec.customerClientUuid) }, db);
  }
  if (!c && rec.customerId !== undefined && rec.customerId !== null) {
    const id = Number(rec.customerId);
    if (Number.isInteger(id)) c = await resolveCustomer({ id }, db);
  }
  return c ? c.id : null;
}

const LOCATION = ['lat', 'lng', 'locationSource', 'locationAccuracy', 'locatedAt', 'locatedById'];
const blank = (v) => v == null || String(v).trim() === '';

// Details the kept store is missing, copied from the duplicate (pure). The map pin moves as a whole.
function mergeFill(source, target) {
  const data = {};
  for (const k of ['ownerName', 'phone', 'address', 'notes']) {
    if (blank(target[k]) && !blank(source[k])) data[k] = source[k];
  }
  if (target.lat == null && source.lat != null) for (const k of LOCATION) data[k] = source[k];
  return data;
}

class MergeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Moves everything of store `sourceId` to `targetId` in one transaction and retires the source:
// orders (updatedAt bumped so tablets re-pull them under the kept store), visits, sales and GPS stops;
// stores merged into the source earlier now point at the target; the target gets the source's missing details;
// the source becomes inactive with mergedIntoId. Running it again for the same pair moves anything that
// arrived since (a tablet upload racing the merge). Returns { target, moved }.
async function mergeCustomers(sourceId, targetId, userId) {
  if (sourceId === targetId) throw new MergeError(400, 'Pick a different store to keep.');
  return prisma.$transaction(async (tx) => {
    // Row locks: new orders/visits for these stores wait (their foreign keys conflict) until the merge is done.
    await tx.$queryRaw`SELECT id FROM customers WHERE id IN (${sourceId}, ${targetId}) ORDER BY id FOR UPDATE`;
    const [source, target] = await Promise.all([
      tx.customer.findUnique({ where: { id: sourceId } }),
      tx.customer.findUnique({ where: { id: targetId } }),
    ]);
    if (!source) throw new MergeError(404, 'Store not found.');
    if (!target) throw new MergeError(400, 'The store to keep was not found.');
    if (target.mergedIntoId) throw new MergeError(400, `“${target.name}” was itself merged into another store. Keep that one instead.`);
    if (!target.active) throw new MergeError(400, `“${target.name}” is inactive. Make it active first, or keep a different store.`);
    if (source.mergedIntoId && source.mergedIntoId !== target.id) throw new MergeError(400, 'This store was already merged into another store.');

    const now = new Date();
    const to = { customerId: target.id };
    const from = { customerId: source.id };
    const [orders, visits, sales, stops] = await Promise.all([
      tx.order.updateMany({ where: from, data: { ...to, updatedAt: now } }),
      tx.visit.updateMany({ where: from, data: to }),
      tx.sale.updateMany({ where: from, data: to }),
      tx.agentStop.updateMany({ where: from, data: to }),
    ]);
    await tx.customer.updateMany({ where: { mergedIntoId: source.id }, data: { mergedIntoId: target.id } });
    // Always written, even with nothing to fill, so updatedAt moves and tablets re-pull the kept store.
    const kept = await tx.customer.update({ where: { id: target.id }, data: { ...mergeFill(source, target), updatedAt: now } });
    if (!source.mergedIntoId) {
      await tx.customer.update({
        where: { id: source.id },
        data: { active: false, mergedIntoId: target.id, mergedAt: now, mergedById: userId },
      });
    }
    return { target: kept, moved: { orders: orders.count, visits: visits.count, sales: sales.count, stops: stops.count } };
  });
}

module.exports = { resolveCustomer, resolveCustomerId, storeIdFor, mergeFill, mergeCustomers, MergeError };
