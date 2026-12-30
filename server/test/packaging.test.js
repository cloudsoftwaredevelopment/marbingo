const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { parsePackaging, packagingPacks } = require('../src/lib/packaging');

const good = (raw) => { const r = parsePackaging(raw); assert.deepEqual(r.fields, {}); return r; };
const bad = (raw) => Object.keys(parsePackaging(raw).fields);

test('piece only, a case of pieces, and a case with inner boxes', () => {
  for (const raw of [null, {}, { casePcs: '', innerPcs: '', casePrice: '5' }]) {
    const r = good(raw);
    assert.deepEqual([r.casePcs, r.innerPcs, r.prices], [null, null, { CS: null, IB: null }]);
  }
  assert.deepEqual([good({ casePcs: '4' }).casePcs, good({ casePcs: '4' }).innerPcs], [4, null]);
  const r = good({ casePcs: 72, innerPcs: 12, casePrice: '3,000'.replace(',', ''), innerPrice: ' 550.50 ' });
  assert.deepEqual([r.casePcs, r.innerPcs, r.prices, r.warnings], [72, 12, { CS: 300000, IB: 55050 }, []]);
});

test('refuses sizes and prices that make no sense', () => {
  assert.deepEqual(bad({ casePcs: 1 }), ['casePcs']);
  assert.deepEqual(bad({ casePcs: '4.5' }), ['casePcs']);
  assert.deepEqual(bad({ casePcs: 100000 }), ['casePcs']);
  assert.deepEqual(bad({ innerPcs: 12 }), ['casePcs']); // an inner box is inside a case
  assert.deepEqual(bad({ casePcs: 50, innerPcs: 12 }), ['innerPcs']); // not full boxes
  assert.deepEqual(bad({ casePcs: 12, innerPcs: 12 }), ['innerPcs']);
  assert.deepEqual(bad({ casePcs: 4, casePrice: '0' }), ['casePrice']);
  assert.deepEqual(bad({ casePcs: 24, innerPcs: 12, innerPrice: 'x' }), ['innerPrice']);
  assert.deepEqual(bad([]), ['packaging']);
  assert.deepEqual(bad(undefined), ['packaging']);
});

test('warns when the case costs as much as its inner boxes', () => {
  assert.equal(good({ casePcs: 72, innerPcs: 12, casePrice: 600, innerPrice: 100 }).warnings.length, 1);
  assert.equal(good({ casePcs: 72, innerPcs: 12, casePrice: 599, innerPrice: 100 }).warnings.length, 0);
});

test('only levels with a price become packs, sized from the packaging', () => {
  const types = [{ id: 1, code: null }, { id: 8, code: 'CS' }, { id: 9, code: 'IB' }];
  assert.deepEqual(packagingPacks(good({ casePcs: 72, innerPcs: 12, innerPrice: 550 }), types), [{ packTypeId: 9, size: 12, price: 550 }]);
  assert.deepEqual(packagingPacks(good(null), types), []);
});

test('routes: saving packaging keeps the other packs, and saving packs keeps the packaging', async (t) => {
  process.env.JWT_SECRET = 'test';
  const types = [{ id: 1, name: 'Dozen', code: null, active: true }, { id: 8, name: 'Case', code: 'CS', active: true }, { id: 9, name: 'Inner box', code: 'IB', active: true }];
  let row = { id: 7, name: 'Kape', unit: 'pc', sellingPrice: 1000, costPrice: 800, qtyOnHand: 190, casePcs: null, innerPcs: null, category: null };
  let packs = [{ itemId: 7, packTypeId: 1, size: 10, price: 9500 }];
  const events = [];
  const prisma = {
    user: { findUnique: async ({ where }) => ({ id: where.id, role: 'MANAGER', active: true, tokenVersion: 0 }) },
    item: {
      findUnique: async () => ({ ...row, packs: packs.map((p) => ({ ...p, packType: types.find((x) => x.id === p.packTypeId) })) }),
      update: async ({ data }) => { row = { ...row, ...data }; },
      updateMany: async () => {},
    },
    itemPack: { findMany: async () => packs, deleteMany: async () => { packs = []; }, createMany: async ({ data }) => { packs = data; }, count: async () => 0 },
    itemEvent: { create: async ({ data }) => events.push(data.changes.map((c) => c.field)) },
    packType: {
      findMany: async () => types,
      findUnique: async ({ where }) => types.find((x) => x.id === where.id) || null,
      findFirst: async () => null,
      update: async ({ where, data }) => ({ ...types.find((x) => x.id === where.id), ...data }),
    },
    $transaction: (fn) => fn(prisma),
  };
  const db = path.join(__dirname, '..', 'src', 'db.js');
  require.cache[require.resolve(db)] = { id: db, filename: db, loaded: true, exports: prisma };
  const express = require('express');
  const app = express();
  app.use('/items', require('../src/routes/items'));
  app.use('/pack-types', express.json(), require('../src/routes/pack-types'));
  const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r)); t.after(() => srv.close());
  const headers = { authorization: `Bearer ${jwt.sign({ sub: 1, tv: 0 }, 'test')}` };
  const send = async (method, url, init) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, ...init });
    return { status: r.status, body: await r.json() };
  };
  const save = (form) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(form)) body.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    return send('PUT', '/items/7', { body, headers });
  };
  const have = () => packs.map((p) => `${types.find((x) => x.id === p.packTypeId).name} ${p.size} @${p.price}`);

  // Packaging alone: the Dozen-type pack stays, and both the sizes and the prices land in the history.
  let r = await save({ packaging: { casePcs: 72, innerPcs: 12, casePrice: '600', innerPrice: '110' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.item.casePcs, r.body.item.innerPcs], [72, 12]);
  assert.deepEqual(r.body.item.packs.map((p) => p.code), [null, 'CS', 'IB']);
  assert.deepEqual(have(), ['Dozen 10 @9500', 'Case 72 @60000', 'Inner box 12 @11000']);
  assert.deepEqual(events.pop(), ['casePcs', 'innerPcs', 'packs']);

  // An old browser tab: it sends every pack it knew, without packaging. It can't change or remove the case price.
  r = await save({ packs: [{ packTypeId: 8, size: 6, price: '1' }] });
  assert.equal(r.status, 200);
  assert.deepEqual(have(), ['Case 72 @60000', 'Inner box 12 @11000']);
  assert.equal(row.casePcs, 72);

  // Neither field sent: nothing about packs changes.
  assert.equal((await save({ name: 'Kape' })).status, 200);
  assert.equal(packs.length, 2);

  // The same size twice is refused, on the field that caused it.
  r = await save({ packs: [{ packTypeId: 1, size: 12, price: '100' }], packaging: { casePcs: 72, innerPcs: 12, innerPrice: '110' } });
  assert.equal(r.status, 400);
  assert.deepEqual(Object.keys(r.body.fields), ['innerPcs']);
  r = await save({ packs: [{ packTypeId: 8 }, { packTypeId: 1, size: 1, price: '5' }] });
  assert.deepEqual(r.body.fields.packErrors.map((e) => e.index), [1]); // counted in the rows as they were sent
  assert.equal((await save({ packaging: '{oops' })).body.fields.packaging, 'Packaging could not be read.');

  // A price can go, and back to piece only removes both levels.
  await save({ packaging: { casePcs: 72, innerPcs: 12, casePrice: '600' } });
  assert.deepEqual(have(), ['Case 72 @60000']);
  await save({ packaging: null });
  assert.deepEqual([row.casePcs, row.innerPcs, have()], [null, null, []]);

  // The two built-in types can be renamed only.
  const json = { ...headers, 'content-type': 'application/json' };
  assert.equal((await send('DELETE', '/pack-types/8', { headers })).status, 409);
  assert.equal((await send('PUT', '/pack-types/9', { headers: json, body: '{"active":false}' })).status, 409);
  assert.equal((await send('PUT', '/pack-types/9', { headers: json, body: '{"name":"Inner"}' })).status, 200);
  assert.equal((await send('PUT', '/pack-types/1', { headers: json, body: '{"active":false}' })).status, 200);
});
