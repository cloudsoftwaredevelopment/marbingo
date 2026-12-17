const test = require('node:test');
const assert = require('node:assert');
const { isOn, trimToStock, validateStockCount } = require('../src/lib/stockBlock');

const stock = (o) => new Map(Object.entries(o).map(([id, q]) => [Number(id), { name: `Item ${id}`, unit: 'pc', qtyOnHand: q }]));

test('flag parsing: only "1" is on', () => {
  assert.strictEqual(isOn('1'), true);
  for (const v of [undefined, null, '', '0', 'true', 1]) assert.strictEqual(isOn(v), false);
});

test('partial cut keeps what is in stock and records the cut', () => {
  const r = trimToStock([{ itemId: 1, qty: 10 }, { itemId: 2, qty: 3 }], stock({ 1: 4, 2: 50 }));
  assert.deepStrictEqual(r.kept, [{ itemId: 1, qty: 4 }, { itemId: 2, qty: 3 }]);
  assert.deepStrictEqual(r.cuts, [{ itemId: 1, name: 'Item 1', unit: 'pc', requested: 10, accepted: 4 }]);
});

test('zero stock removes the line', () => {
  const r = trimToStock([{ itemId: 1, qty: 2 }, { itemId: 2, qty: 1 }], stock({ 1: 0, 2: 5 }));
  assert.deepStrictEqual(r.kept, [{ itemId: 2, qty: 1 }]);
  assert.deepStrictEqual(r.cuts.map((c) => [c.itemId, c.requested, c.accepted]), [[1, 2, 0]]);
});

test('stock exactly equal is not a cut', () => {
  const r = trimToStock([{ itemId: 1, qty: 5 }], stock({ 1: 5 }));
  assert.deepStrictEqual(r, { kept: [{ itemId: 1, qty: 5 }], cuts: [] });
});

test('negative stock counts as 0', () => {
  const r = trimToStock([{ itemId: 1, qty: 3 }], stock({ 1: -4 }));
  assert.deepStrictEqual(r.kept, []);
  assert.strictEqual(r.cuts[0].accepted, 0);
});

test('everything out: nothing kept, every line cut', () => {
  const r = trimToStock([{ itemId: 1, qty: 3 }, { itemId: 2, qty: 1 }], stock({ 1: 0, 2: 0 }));
  assert.strictEqual(r.kept.length, 0);
  assert.strictEqual(r.cuts.length, 2);
});

test('validateStockCount accepts good input', () => {
  assert.deepStrictEqual(validateStockCount({ counts: [{ itemId: 1, qty: 0 }, { itemId: 2, qty: 7 }] }).counts.length, 2);
});

test('validateStockCount rejects bad input', () => {
  const bad = [
    undefined, {}, { counts: [] }, { counts: 'x' },
    { counts: Array.from({ length: 1001 }, (_, i) => ({ itemId: i + 1, qty: 1 })) },
    { counts: [{ itemId: 1.5, qty: 1 }] }, { counts: [{ itemId: '1', qty: 1 }] },
    { counts: [{ itemId: 1, qty: -1 }] }, { counts: [{ itemId: 1, qty: 1.2 }] }, { counts: [{ itemId: 1 }] },
    { counts: [{ itemId: 1, qty: 1 }, { itemId: 1, qty: 2 }] },
  ];
  for (const b of bad) assert.ok(validateStockCount(b).error, JSON.stringify(b)?.slice(0, 60));
});
