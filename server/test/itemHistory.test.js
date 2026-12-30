// The item card: edit log, who touched the item last, and sales split by how it was sold.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const jwt = require('jsonwebtoken');
const { diffItem, lastTouch, salesSeries } = require('../src/lib/itemHistory');
const { trendBuckets } = require('../src/lib/periods');

const item = (o) => ({
  name: 'Bigas', description: null, sku: 'B1', unit: 'kg', reorderLevel: 0, costPrice: null, sellingPrice: 6000, imageUrl: null,
  categoryId: 1, category: { id: 1, name: 'Grains' }, packs: [{ packTypeId: 1, size: 50, price: 290000, packType: { name: 'Sack' } }], ...o,
});

test('diffItem lists only what changed', () => {
  assert.deepEqual(diffItem(item(), item()), []);
  assert.deepEqual(diffItem(item(), item({ sellingPrice: 6200, costPrice: 0 })), [
    { field: 'costPrice', from: null, to: 0 }, { field: 'sellingPrice', from: 6000, to: 6200 },
  ]);
  assert.deepEqual(diffItem(item(), item({ categoryId: null, category: null })), [{ field: 'category', from: 'Grains', to: null }]);
  assert.deepEqual(diffItem(item({ imageUrl: '/a' }), item({ imageUrl: '/b' })), [{ field: 'photo', from: true, to: true }]);
  assert.deepEqual(diffItem(item(), item({ packs: [] })), [{ field: 'packs', from: [{ name: 'Sack', size: 50, price: 290000 }], to: [] }]);
});

test('lastTouch is the newest of added, edited and stock changed', () => {
  const at = (d) => new Date(`2026-12-${d}T00:00:00Z`);
  const by = (id) => ({ id, firstName: 'A', lastName: 'B', passwordHash: 'x' });
  const added = { createdAt: at('01'), createdBy: by(1) };
  assert.deepEqual(lastTouch(added, null, null), { kind: 'created', at: at('01'), by: { id: 1, firstName: 'A', lastName: 'B' } });
  assert.equal(lastTouch(added, { at: at('05'), by: by(2) }, { at: at('04'), reason: 'restock', change: 3, by: by(3) }).kind, 'edited');
  assert.deepEqual(lastTouch(added, { at: at('05'), by: by(2) }, { at: at('06'), reason: 'restock', change: 3, by: null }), { kind: 'restock', change: 3, at: at('06'), by: null });
});

test('trendBuckets: Manila days, Monday weeks and calendar months, ending now', () => {
  const now = new Date('2026-12-31T16:30:00Z'); // Fri Jan 1 2027, 00:30 in Manila
  const d = trendBuckets('30d', now);
  assert.equal(d.length, 30); assert.equal(d.at(-1).label, 'Fri, Jan 1'); assert.equal(d[0].tick, 'Dec 3');
  const w = trendBuckets('12w', now);
  assert.equal(w.length, 12); assert.equal(w.at(-1).label, 'Dec 28, 2026 – Jan 3, 2027'); assert.equal(w[0].tick, 'Oct 12');
  const m = trendBuckets('12m', now);
  assert.deepEqual([m.length, m[0].label, m.at(-1).label], [12, 'Feb 2026', 'Jan 2027']);
  for (const b of [d, w, m]) {
    assert.deepEqual(b.filter((x) => x.current), [b.at(-1)]);
    for (let i = 1; i < b.length; i++) assert.equal(+b[i].start, +b[i - 1].end); // no gaps
  }
  assert.equal(trendBuckets('year', now), null);
});

test('salesSeries: a field sale is a phone order only when its order says so', () => {
  const buckets = trendBuckets('30d', new Date('2026-12-30T04:00:00Z'));
  const sold = (channel, source, qty, day = '29') => ({ soldAt: new Date(`2026-12-${day}T04:00:00Z`), channel, source, qty, lineTotal: qty * 100 });
  const s = salesSeries([sold('counter', null, 1), sold('field', 'visit', 2), sold('field', null, 3), sold('field', 'phone', 4), sold('truck', null, 5), sold('counter', null, 6, '30')], buckets);
  assert.deepEqual(s.map((x) => [x.key, x.qty.at(-2), x.value.at(-2)]), [['counter', 1, 100], ['visit', 5, 500], ['phone', 4, 400], ['truck', 5, 500]]);
  assert.equal(s[0].qty.at(-1), 6);
});

test('routes: Managers and Inventory staff only, and only real edits are logged', async (t) => {
  process.env.JWT_SECRET = 'test';
  const roles = { 1: 'MANAGER', 2: 'INVENTORY', 3: 'CASHIER', 4: 'AGENT' };
  let row = { id: 7, qtyOnHand: 3, ...item() };
  const events = [];
  const db = path.join(__dirname, '..', 'src', 'db.js');
  const prisma = {
    user: { findUnique: async ({ where }) => ({ id: where.id, role: roles[where.id], active: true, tokenVersion: 0 }) },
    item: {
      findUnique: async ({ where }) => (where.id === 7 ? { ...row } : null),
      update: async ({ data }) => { row = { ...row, ...data }; },
    },
    itemEvent: { create: async ({ data }) => events.push(data) },
    $transaction: (fn) => fn(prisma),
    $queryRaw: async () => [],
  };
  require.cache[require.resolve(db)] = { id: db, filename: db, loaded: true, exports: prisma };
  const app = require('express')();
  app.use('/items', require('../src/routes/items'));
  const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r)); t.after(() => srv.close());
  const call = async (method, url, id, form) => {
    const body = form && new FormData();
    for (const [k, v] of Object.entries(form || {})) body.append(k, v);
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, body, headers: { authorization: `Bearer ${jwt.sign({ sub: id, tv: 0 }, 'test')}` } });
    return { status: r.status, body: await r.json() };
  };

  for (const id of [3, 4]) {
    assert.equal((await call('GET', '/items/7/sales', id)).status, 403);
    assert.equal((await call('GET', '/items/7/activity', id)).status, 403);
  }
  for (const id of [1, 2]) assert.equal((await call('GET', '/items/7/sales', id)).status, 200);
  assert.equal((await call('GET', '/items/8/sales', 1)).status, 404);
  assert.equal((await call('GET', '/items/7/sales?range=9y', 1)).status, 400);

  const form = { name: 'Bigas', description: '', unit: 'kg', price: '60', reorder: '0' };
  assert.equal((await call('PUT', '/items/7', 2, form)).status, 200);
  assert.equal(events.length, 0); // the form sends every field; nothing really changed
  assert.equal((await call('PUT', '/items/7', 2, { ...form, price: '62' })).status, 200);
  assert.deepEqual(events, [{ itemId: 7, byId: 2, changes: [{ field: 'sellingPrice', from: 6000, to: 6200 }] }]);
});
