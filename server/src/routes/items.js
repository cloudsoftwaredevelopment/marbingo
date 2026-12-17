const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, toCentavos, idParam } = require('../lib/http');
const { imageUpload, saveImage } = require('../lib/upload');
const { packInclude, shapeItem, validatePacks } = require('../lib/packs');
const { nextInternalEan } = require('../lib/barcode');
const { validateStockCount } = require('../lib/stockBlock');

router.param('id', idParam('Item not found.'));

const include = { category: { select: { id: true, name: true } }, ...packInclude };
const isInt = (v) => /^\d+$/.test(String(v).trim());
const has = (b, k) => b[k] !== undefined;

// Validates the form fields. With partial=true only supplied fields are checked.
function parse(b, partial) {
  const fields = {};
  const data = {};
  const need = (k) => !partial || has(b, k);

  if (need('name')) {
    const name = String(b.name || '').trim();
    if (!name) fields.name = 'Enter the item name.';
    else data.name = name;
  }
  if (need('qty')) {
    if (!isInt(b.qty === undefined ? '' : b.qty)) fields.qty = 'Enter how many are in stock.';
    else data.qty = Number(b.qty);
  }
  if (need('price')) {
    const p = toCentavos(b.price);
    if (p === null || Number.isNaN(p)) fields.price = 'Enter the selling price.';
    else data.sellingPrice = p;
  }
  if (has(b, 'reorder')) {
    const r = String(b.reorder).trim();
    if (r === '') data.reorderLevel = 0;
    else if (!isInt(r)) fields.reorder = 'Enter a whole number, 0 or more.';
    else data.reorderLevel = Number(r);
  }
  if (has(b, 'cost')) {
    const c = toCentavos(b.cost);
    if (Number.isNaN(c)) fields.cost = 'Enter a valid cost price.';
    else data.costPrice = c;
  }
  // Checked against the units table by checkUnit() (async).
  if (has(b, 'unit') && String(b.unit).trim() !== '') data.unit = String(b.unit).trim();
  if (has(b, 'description')) data.description = String(b.description).trim() || null;
  if (has(b, 'sku')) data.sku = String(b.sku).trim() || null;
  if (has(b, 'categoryId')) {
    const c = String(b.categoryId).trim();
    data.categoryId = c === '' || c === 'null' ? null : Number(c);
    if (data.categoryId !== null && !Number.isInteger(data.categoryId)) fields.categoryId = 'Choose a category.';
  }
  return { fields, data };
}

// The unit must be an active entry of the admin-managed units list. An item may keep its current unit
// after that unit is deactivated.
async function checkUnit(data, fields, current) {
  if (data.unit === undefined || data.unit === current) return;
  const u = await prisma.unit.findUnique({ where: { code: data.unit } });
  if (!u || !u.active) fields.unit = 'Choose a unit.';
}

// Parses and validates b.packs (JSON string or array). Returns { error, fields } | { packs, warnings } | {} when absent.
async function parsePacks(b, retail, itemId) {
  if (b.packs === undefined) return {};
  let raw = b.packs;
  if (typeof raw === 'string') {
    try { raw = raw.trim() === '' ? [] : JSON.parse(raw); } catch (e) { raw = null; }
  }
  if (!Array.isArray(raw)) {
    const m = 'Packs could not be read.';
    return { error: 'Check the highlighted fields.', fields: { packs: m, packErrors: [{ index: -1, message: m }] } };
  }
  const types = new Map((await prisma.packType.findMany()).map((t) => [t.id, t]));
  const kept = itemId ? await prisma.itemPack.findMany({ where: { itemId }, select: { packTypeId: true } }) : [];
  const v = validatePacks(raw, types, retail, new Set(kept.map((k) => k.packTypeId)));
  if (v.errors.length) {
    return { error: 'Check the highlighted fields.', fields: { packs: 'Fix the pack prices.', packErrors: v.errors } };
  }
  return { packs: v.packs, warnings: v.warnings };
}

const sendItem = (res, status, item, warnings) => res.status(status).json({ item: shapeItem(item), ...(warnings && warnings.length ? { warnings } : {}) });

const savePhoto = (file) => saveImage(file.buffer, 'items', `${Date.now()}-${Math.round(Math.random() * 1e6)}.webp`,
  { width: 800, height: 800, fit: 'inside', withoutEnlargement: true });

async function skuConflict(res, sku, exceptId) {
  const other = await prisma.item.findUnique({ where: { sku } });
  if (!other || other.id === exceptId) return false;
  const msg = `This SKU is already used by "${other.name}".`;
  fail(res, 409, msg, { sku: msg });
  return true;
}

router.get('/', authenticate, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const where = q
    ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { sku: { contains: q, mode: 'insensitive' } }] }
    : {};
  const items = await prisma.item.findMany({ where, include, orderBy: { name: 'asc' }, take: where.OR ? 50 : 2000 });
  // Units of each item currently on trucks (all trucks).
  const onTruck = new Map((await prisma.truckStock.groupBy({
    by: ['itemId'], where: { itemId: { in: items.map((i) => i.id) } }, _sum: { qty: true },
  })).map((g) => [g.itemId, g._sum.qty || 0]));
  res.json(items.map((i) => ({ ...shapeItem(i), onTruck: onTruck.get(i.id) || 0 })));
}));

// Next free in-store EAN-13 (see lib/barcode.js) for an item without a barcode. Not reserved: if two people
// save the same code at once, the second save gets the usual duplicate-SKU 409 and can generate again.
router.get('/next-barcode', authenticate, requireRole('MANAGER', 'INVENTORY'), wrap(async (req, res) => {
  // Fixed length, so the text order is the numeric order.
  const rows = await prisma.$queryRaw`SELECT sku FROM items WHERE sku ~ '^200[0-9]{10}$' ORDER BY sku DESC LIMIT 1`;
  let sku = nextInternalEan(rows[0]?.sku || null);
  while (await prisma.item.findUnique({ where: { sku }, select: { id: true } })) sku = nextInternalEan(sku);
  res.json({ sku });
}));

router.get('/by-sku/:sku', authenticate, wrap(async (req, res) => {
  const item = await prisma.item.findUnique({ where: { sku: req.params.sku.trim() }, include });
  if (!item) return fail(res, 404, 'No item has that SKU.');
  res.json(shapeItem(item));
}));

router.get('/:id', authenticate, wrap(async (req, res) => {
  const item = await prisma.item.findUnique({ where: { id: req.id }, include });
  if (!item) return fail(res, 404, 'Item not found.');
  res.json({ item: shapeItem(item) });
}));

const editors = [authenticate, requireRole('MANAGER', 'INVENTORY')];

router.post('/', ...editors, imageUpload.single('photo'), wrap(async (req, res) => {
  const { fields, data } = parse(req.body, false);
  await checkUnit(data, fields);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  const pk = await parsePacks(req.body, data.sellingPrice);
  if (pk.error) return fail(res, 400, pk.error, pk.fields);
  if (data.sku && (await skuConflict(res, data.sku))) return;

  const { qty, ...rest } = data;
  const imageUrl = req.file ? await savePhoto(req.file) : null;
  const item = await prisma.$transaction(async (tx) => {
    const created = await tx.item.create({
      data: { ...rest, qtyOnHand: qty, imageUrl, createdById: req.user.id }
    });
    if (qty > 0) await tx.stockMove.create({ data: { itemId: created.id, change: qty, reason: 'initial', byId: req.user.id } });
    if (pk.packs && pk.packs.length) await tx.itemPack.createMany({ data: pk.packs.map((p) => ({ ...p, itemId: created.id })) });
    return tx.item.findUnique({ where: { id: created.id }, include });
  });
  sendItem(res, 201, item, pk.warnings);
}));

router.put('/:id', ...editors, imageUpload.single('photo'), wrap(async (req, res) => {
  const id = req.id;
  const existing = await prisma.item.findUnique({ where: { id } });
  if (!existing) return fail(res, 404, 'Item not found.');
  const { fields, data } = parse(req.body, true);
  await checkUnit(data, fields, existing.unit);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  const pk = await parsePacks(req.body, data.sellingPrice !== undefined ? data.sellingPrice : existing.sellingPrice, id);
  if (pk.error) return fail(res, 400, pk.error, pk.fields);
  if (data.sku && (await skuConflict(res, data.sku, id))) return;

  delete data.qty;
  if (req.file) data.imageUrl = await savePhoto(req.file);
  const item = await prisma.$transaction(async (tx) => {
    // Bump updatedAt explicitly: a packs-only change must still reach tablets doing incremental sync pulls.
    await tx.item.update({ where: { id }, data: pk.packs ? { ...data, updatedAt: new Date() } : data });
    if (pk.packs) {
      await tx.itemPack.deleteMany({ where: { itemId: id } });
      if (pk.packs.length) await tx.itemPack.createMany({ data: pk.packs.map((p) => ({ ...p, itemId: id })) });
    }
    return tx.item.findUnique({ where: { id }, include });
  });
  sendItem(res, 200, item, pk.warnings);
}));

// Bulk count: each qty is the counted on-hand quantity. Unchanged items are skipped (no move).
router.post('/stock-count', ...editors, wrap(async (req, res) => {
  const v = validateStockCount(req.body);
  if (v.error) return fail(res, 400, v.error);
  const out = await prisma.$transaction(async (tx) => {
    const current = await tx.item.findMany({ where: { id: { in: v.counts.map((c) => c.itemId) } }, select: { id: true, qtyOnHand: true } });
    const have = new Map(current.map((i) => [i.id, i.qtyOnHand]));
    const missing = v.counts.find((c) => !have.has(c.itemId));
    if (missing) return { status: 400, error: `Item ${missing.itemId} does not exist.` };
    const changedIds = [];
    for (const c of v.counts) {
      const before = have.get(c.itemId);
      if (before === c.qty) continue;
      const r = await tx.item.updateMany({ where: { id: c.itemId, qtyOnHand: before }, data: { qtyOnHand: c.qty } });
      if (r.count !== 1) throw Object.assign(new Error('Stock changed while saving the count. Reload and try again.'), { conflict: true }); // rolls back the whole count
      await tx.stockMove.create({ data: { itemId: c.itemId, change: c.qty - before, reason: 'adjustment', byId: req.user.id } });
      changedIds.push(c.itemId);
    }
    const items = await tx.item.findMany({ where: { id: { in: changedIds } }, include, orderBy: { id: 'asc' } });
    return { items };
  }, { timeout: 30000 }) // a full count is up to 1000 updates + moves in one transaction
    .catch((e) => (e.conflict ? { status: 409, error: e.message } : Promise.reject(e)));
  if (out.status) return fail(res, out.status, out.error);
  res.json({ changed: out.items.length, items: out.items.map(shapeItem) });
}));

router.post('/:id/restock', ...editors, wrap(async (req, res) => {
  const id = req.id;
  const qty = Number(req.body.qty);
  const reason = req.body.reason || 'restock';
  if (!Number.isInteger(qty) || qty === 0) return fail(res, 400, 'Enter a quantity other than 0.', { qty: 'Enter a quantity other than 0.' });
  if (!['restock', 'adjustment'].includes(reason)) return fail(res, 400, 'Choose restock or adjustment.', { reason: 'Choose restock or adjustment.' });

  const item = await prisma.$transaction(async (tx) => {
    // Conditional update so concurrent negative adjustments can't take stock below 0.
    const where = qty < 0 ? { id, qtyOnHand: { gte: -qty } } : { id };
    const r = await tx.item.updateMany({ where, data: { qtyOnHand: { increment: qty } } });
    if (r.count !== 1) return { status: (await tx.item.findUnique({ where: { id } })) ? 400 : 404 };
    await tx.stockMove.create({ data: { itemId: id, change: qty, reason, byId: req.user.id } });
    return { item: await tx.item.findUnique({ where: { id }, include }) };
  });
  if (item.status === 404) return fail(res, 404, 'Item not found.');
  if (item.status === 400) return fail(res, 400, 'Stock cannot go below 0.', { qty: 'Stock cannot go below 0.' });
  res.json({ item: shapeItem(item.item) });
}));

module.exports = router;
