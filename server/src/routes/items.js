const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, toCentavos, idParam } = require('../lib/http');
const { imageUpload, saveImage } = require('../lib/upload');
const { packInclude, shapeItem, validatePacks } = require('../lib/packs');
const { parsePackaging, packagingPacks } = require('../lib/packaging');
const { nextInternalEan } = require('../lib/barcode');
const { validateStockCount } = require('../lib/stockBlock');
const { trendBuckets } = require('../lib/periods');
const { HISTORY_PAGE, diffItem, historyRow, lastTouch, salesSeries } = require('../lib/itemHistory');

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

// JSON sent as a form field (the item form is multipart). undefined = cannot be read.
function readJson(v, blank) {
  if (typeof v !== 'string') return v;
  try { return v.trim() === '' ? blank : JSON.parse(v); } catch (e) { return undefined; }
}

// Works out the item's packaging and all its pack rows after a save, from b.packs (Dozen, Sack...) and b.packaging
// (case and inner box with their prices, see lib/packaging.js). Whichever is missing stays as it is, and case / inner
// box rows inside b.packs are ignored: only b.packaging changes them.
// Returns { error, fields } | { data, packs, warnings } | { data: {} } when neither is sent.
async function parsePacks(b, retail, itemId) {
  if (b.packs === undefined && b.packaging === undefined) return { data: {} };
  const bad = (fields) => ({ error: 'Check the highlighted fields.', fields });
  const raw = readJson(b.packs, []);
  if (b.packs !== undefined && !Array.isArray(raw)) {
    const m = 'Packs could not be read.';
    return bad({ packs: m, packErrors: [{ index: -1, message: m }] });
  }
  const pg = b.packaging === undefined ? null : parsePackaging(readJson(b.packaging, null));
  if (pg && Object.keys(pg.fields).length) return bad(pg.fields);

  const types = new Map((await prisma.packType.findMany()).map((t) => [t.id, t]));
  const codeOf = (typeId) => types.get(Number(typeId))?.code || null;
  const saved = itemId ? await prisma.itemPack.findMany({ where: { itemId }, orderBy: { id: 'asc' } }) : [];
  const asSent = (p) => ({ packTypeId: p.packTypeId, size: p.size, price: p.price / 100 });

  const others = b.packs === undefined
    ? saved.filter((p) => !codeOf(p.packTypeId)).map((p) => ({ row: asSent(p), index: -1 }))
    : raw.map((row, index) => ({ row, index })).filter((x) => !codeOf(x.row && x.row.packTypeId));
  const levels = pg ? packagingPacks(pg, types.values()) : saved.filter((p) => codeOf(p.packTypeId)).map(asSent);

  const v = validatePacks([...others.map((x) => x.row), ...levels], types, retail, new Set([...saved, ...levels].map((p) => p.packTypeId)));
  if (v.errors.length) {
    const fields = {};
    for (const e of v.errors) {
      const level = levels[e.index - others.length];
      if (level) fields[codeOf(level.packTypeId) === 'CS' ? 'casePcs' : 'innerPcs'] = e.message;
      else (fields.packErrors ||= []).push({ index: others[e.index].index, message: e.message });
    }
    if (fields.packErrors) fields.packs = 'Fix the pack prices.';
    return bad(fields);
  }
  return { data: pg ? { casePcs: pg.casePcs, innerPcs: pg.innerPcs } : {}, packs: v.packs, warnings: [...v.warnings, ...(pg ? pg.warnings : [])] };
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
      data: { ...rest, ...pk.data, qtyOnHand: qty, imageUrl, createdById: req.user.id }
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
  Object.assign(data, pk.data);
  if (req.file) data.imageUrl = await savePhoto(req.file);
  const item = await prisma.$transaction(async (tx) => {
    const before = await tx.item.findUnique({ where: { id }, include });
    // Bump updatedAt explicitly: a packs-only change must still reach tablets doing incremental sync pulls.
    await tx.item.update({ where: { id }, data: pk.packs ? { ...data, updatedAt: new Date() } : data });
    if (pk.packs) {
      await tx.itemPack.deleteMany({ where: { itemId: id } });
      if (pk.packs.length) await tx.itemPack.createMany({ data: pk.packs.map((p) => ({ ...p, itemId: id })) });
    }
    const after = await tx.item.findUnique({ where: { id }, include });
    const changes = diffItem(before, after); // the edit form sends every field, so only log real differences
    if (changes.length) await tx.itemEvent.create({ data: { itemId: id, byId: req.user.id, changes } });
    return after;
  });
  sendItem(res, 200, item, pk.warnings);
}));

// The item card (docs/items-api.md): who last touched the item, the last store that ordered it, and its history.
router.get('/:id/activity', ...editors, wrap(async (req, res) => {
  const id = req.id;
  const offset = /^\d{1,6}$/.test(String(req.query.offset ?? '')) ? Number(req.query.offset) : 0;
  const who = { select: { id: true, firstName: true, lastName: true } };
  const item = await prisma.item.findUnique({ where: { id }, select: { id: true, createdAt: true, createdBy: who } });
  if (!item) return fail(res, 404, 'Item not found.');
  const newest = [{ at: 'desc' }, { id: 'desc' }];
  const [move, event, lastOrder, rows] = await Promise.all([
    prisma.stockMove.findFirst({ where: { itemId: id, reason: { notIn: ['initial', 'sale'] } }, orderBy: newest, include: { by: who } }),
    prisma.itemEvent.findFirst({ where: { itemId: id }, orderBy: newest, include: { by: who } }),
    // Orders count from the moment they are placed; truck sales have no order, so a named store on one counts too.
    prisma.$queryRaw`
      (SELECT o.ordered_at AS "at", c.name AS store, ol.qty, o.status::text AS status, o.source::text AS source
         FROM order_lines ol JOIN orders o ON o.id = ol.order_id JOIN customers c ON c.id = o.customer_id
        WHERE ol.item_id = ${id} AND o.status <> 'cancelled' ORDER BY o.ordered_at DESC, o.id DESC LIMIT 1)
      UNION ALL
      (SELECT s.sold_at, c.name, sl.qty, 'delivered', 'truck'
         FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id JOIN customers c ON c.id = s.customer_id
        WHERE sl.item_id = ${id} AND s.channel = 'truck' ORDER BY s.sold_at DESC, s.id DESC LIMIT 1)
      ORDER BY "at" DESC LIMIT 1`,
    // "after" = warehouse quantity once that movement was made. stock_moves has no link to its sale, so the channel and
    // store are matched on item, quantity and exact time (both are written together), and left out unless exactly one fits.
    prisma.$queryRaw`
      WITH moves AS (
        SELECT 'move' AS src, id, "at", reason::text AS kind, change, (SUM(change) OVER (ORDER BY "at", id))::int AS "after", NULL::jsonb AS changes, "by"
          FROM stock_moves WHERE item_id = ${id}
      ), page AS (
        SELECT * FROM moves
        UNION ALL
        SELECT 'edit', id, "at", 'edited', NULL, NULL, changes, "by" FROM item_events WHERE item_id = ${id}
        UNION ALL
        SELECT 'created', id, created_at, 'created', NULL, NULL, NULL, created_by FROM items
         WHERE id = ${id} AND NOT EXISTS (SELECT 1 FROM moves WHERE kind = 'initial')
        ORDER BY "at" DESC, src DESC, id DESC LIMIT ${HISTORY_PAGE + 1} OFFSET ${offset}
      )
      SELECT p.src, p.id, p."at", p.kind, p.change, p."after", p.changes, u.id AS "byId", u.first_name AS "firstName", u.last_name AS "lastName", sold.channel, sold.store
        FROM page p LEFT JOIN users u ON u.id = p."by"
        LEFT JOIN LATERAL (
          SELECT MIN(s.channel::text) AS channel, MIN(c.name) AS store
            FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id LEFT JOIN customers c ON c.id = s.customer_id
           WHERE p.kind = 'sale' AND sl.item_id = ${id} AND sl.qty = -p.change AND s.sold_at = p."at" AND s.channel <> 'truck'
          HAVING COUNT(*) = 1
        ) sold ON TRUE
       ORDER BY p."at" DESC, p.src DESC, p.id DESC`,
  ]);
  res.json({
    lastTouch: lastTouch(item, event, move),
    lastOrder: lastOrder[0] || null,
    history: rows.slice(0, HISTORY_PAGE).map(historyRow),
    more: rows.length > HISTORY_PAGE,
  });
}));

// Sales of one item over time, split by how it was sold.
router.get('/:id/sales', ...editors, wrap(async (req, res) => {
  const range = String(req.query.range || '12w');
  const buckets = trendBuckets(range);
  if (!buckets) return fail(res, 400, 'Choose 30 days, 12 weeks or 12 months.');
  if (!(await prisma.item.findUnique({ where: { id: req.id }, select: { id: true } }))) return fail(res, 404, 'Item not found.');
  const rows = await prisma.$queryRaw`
    SELECT s.sold_at AS "soldAt", s.channel::text AS channel, o.source::text AS source, sl.qty, sl.line_total AS "lineTotal"
      FROM sale_lines sl JOIN sales s ON s.id = sl.sale_id LEFT JOIN orders o ON o.sale_id = s.id
     WHERE sl.item_id = ${req.id} AND s.sold_at >= ${buckets[0].start} AND s.sold_at < ${buckets.at(-1).end}`;
  res.json({ range, buckets: buckets.map(({ tick, label, current }) => ({ tick, label, current })), series: salesSeries(rows, buckets) });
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
