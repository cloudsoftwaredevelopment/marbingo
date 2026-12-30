import test from 'node:test';
import assert from 'node:assert/strict';
import { formSizes, joinQty, levelsOf, packagingForm, packagingPayload, splitQty, splitText, summaryRows } from '../src/lib/packaging.js';
import { countDiff, restockPlan } from '../src/lib/stock.js';

const piece = { casePcs: null, innerPcs: null };
const caseOf4 = { casePcs: 4, innerPcs: null };
const inners = { casePcs: 72, innerPcs: 12 };

test('splitQty: full cases first, then inner boxes, then pieces', () => {
  assert.deepEqual(splitQty(190, caseOf4), { cs: 47, ib: null, pc: 2 });
  assert.deepEqual(splitQty(100, inners), { cs: 1, ib: 2, pc: 4 });
  assert.deepEqual(splitQty(0, inners), { cs: 0, ib: 0, pc: 0 });
  assert.deepEqual(splitQty(190, piece), { cs: null, ib: null, pc: 190 });
  assert.deepEqual(splitQty(-3, caseOf4), { cs: 0, ib: null, pc: -3 });
});

test('the split always adds up to the stock, and typing it back gives the same number', () => {
  for (const item of [piece, caseOf4, inners]) {
    for (let q = 0; q < 300; q++) {
      const s = splitQty(q, item);
      assert.equal(levelsOf(item).reduce((a, l) => a + s[l.key] * l.size, 0), q);
      assert.equal(joinQty({ cs: String(s.cs ?? ''), ib: String(s.ib ?? ''), pc: String(s.pc) }, item), q);
    }
  }
});

test('splitText leaves out empty levels', () => {
  assert.equal(splitText(188, caseOf4), '47 CS');
  assert.equal(splitText(100, inners), '1 CS + 2 IB + 4 PC');
  assert.equal(splitText(0, caseOf4), '0 PC');
  assert.equal(splitText(5, piece), '');
});

test('joinQty: blank, zero, bad input, and levels the item does not have', () => {
  assert.equal(joinQty(undefined, inners), '');
  assert.equal(joinQty({ cs: ' ', pc: '' }, inners), '');
  assert.equal(joinQty({ cs: '0' }, inners), 0);
  assert.equal(joinQty({ cs: '2', ib: '1' }, inners), 156);
  assert.equal(joinQty({ cs: '2', pc: '1.5' }, inners), null);
  assert.equal(joinQty({ pc: '-1' }, piece), null);
  assert.equal(joinQty({ cs: '9', pc: '3' }, piece), 3); // typed before switching to piece only
});

test('counting and restocking by the case send pieces', () => {
  const items = [{ id: 1, qtyOnHand: 188, ...caseOf4 }, { id: 2, qtyOnHand: 100, ...inners }, { id: 3, qtyOnHand: 5, ...piece }];
  const typed = { 1: { cs: '47', pc: '2' }, 2: { cs: '1', ib: '2', pc: '4' }, 3: { pc: 'x' } };
  const d = countDiff(items, Object.fromEntries(items.map((i) => [i.id, joinQty(typed[i.id], i)])));
  assert.deepEqual(d, { rows: [{ itemId: 1, qty: 190, current: 188 }], bad: [3], same: 1 });
  assert.deepEqual(countDiff(items, { 1: joinQty({ cs: '' }, caseOf4) }), { rows: [], bad: [], same: 0 });
  assert.deepEqual(restockPlan('add', joinQty({ cs: '10' }, caseOf4), 2), { qty: 40, reason: 'restock', after: 42 });
  assert.ok(restockPlan('add', joinQty({}, caseOf4), 2).error);
  assert.ok(restockPlan('count', joinQty({ cs: 'x' }, caseOf4), 2).error);
});

test('summaryRows: cost of the pieces in stock and one grand total', () => {
  const items = [
    { id: 1, sku: '715369', name: 'Primer', unit: 'pc', qtyOnHand: 188, costPrice: 71300, ...caseOf4 },
    { id: 2, sku: null, name: 'Sealant', unit: 'pc', qtyOnHand: 3, costPrice: null, ...piece },
    { id: 3, sku: 'X', name: 'Empty', unit: 'pc', qtyOnHand: 0, costPrice: null, ...inners },
    { id: 4, sku: 'Y', name: 'Free', unit: 'pc', qtyOnHand: 2, costPrice: 0, ...piece },
  ];
  const all = summaryRows(items);
  assert.deepEqual(all.rows[0], { id: 1, sku: '715369', name: 'Primer', unit: 'pc', cs: 47, ib: null, pc: 0, cost: 13404400 });
  assert.deepEqual(all.rows.map((r) => r.cost), [13404400, null, null, 0]);
  assert.deepEqual([all.total, all.noCost], [13404400, 1]); // only items in stock count as missing a cost
  const stocked = summaryRows(items, { inStockOnly: true });
  assert.deepEqual(stocked.rows.map((r) => r.id), [1, 2, 4]);
  assert.equal(stocked.total, all.total);
  assert.deepEqual(summaryRows([]), { rows: [], total: 0, noCost: 0 });
});

test('the item form: from a saved item, and what it sends back', () => {
  const packs = [{ code: 'CS', price: 270000 }, { code: null, price: 5 }];
  assert.equal(packagingForm({ ...piece, packs: [] }).kind, 'pc');
  const f = packagingForm({ ...inners, packs });
  assert.deepEqual([f.kind, f.inners, f.innerPcs, f.casePrice, f.innerPrice], ['ib', '6', '12', '2700.00', '']);
  assert.deepEqual(packagingPayload(f), { errors: {}, payload: { casePcs: 72, innerPcs: 12, casePrice: '2700.00', innerPrice: '' } });
  // Switched to a plain case: what was typed for inner boxes is not sent.
  assert.deepEqual(packagingPayload({ ...f, kind: 'cs', innerPrice: '9' }).payload, { casePcs: 72, innerPcs: null, casePrice: '2700.00', innerPrice: '' });
  assert.deepEqual(packagingPayload({ ...f, kind: 'pc' }), { errors: {}, payload: null });
  assert.deepEqual(Object.keys(packagingPayload({ ...f, inners: '1', innerPcs: '' }).errors), ['inners', 'innerPcs']);
  assert.deepEqual(Object.keys(packagingPayload({ ...f, kind: 'cs', casePcs: '0' }).errors), ['casePcs']);
  assert.deepEqual(formSizes({ ...f, inners: 'x' }), { casePcs: null, innerPcs: null });
});
