import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQty, countDiff, restockPlan, filterItems, itemSummary, stockStatus, cutLabel, hasStockCuts } from '../src/lib/stock.js';

test('parseQty', () => {
  assert.equal(parseQty('12'), 12);
  assert.equal(parseQty(' 0 '), 0);
  assert.equal(parseQty(''), null);
  assert.equal(parseQty('-3'), null);
  assert.equal(parseQty('-3', { allowNegative: true }), -3);
  assert.equal(parseQty('1.5'), null);
  assert.equal(parseQty('abc'), null);
});

test('countDiff keeps only changed rows', () => {
  const items = [{ id: 1, qtyOnHand: 0 }, { id: 2, qtyOnHand: 5 }, { id: 3, qtyOnHand: 7 }, { id: 4, qtyOnHand: 1 }];
  const d = countDiff(items, { 1: '10', 2: '5', 3: '', 4: 'x' });
  assert.deepEqual(d.rows, [{ itemId: 1, qty: 10, current: 0 }]);
  assert.deepEqual(d.bad, [4]);
  assert.equal(d.same, 1);
});

test('restockPlan', () => {
  assert.deepEqual(restockPlan('add', '5', 3), { qty: 5, reason: 'restock', after: 8 });
  assert.ok(restockPlan('add', '0', 3).error);
  assert.ok(restockPlan('add', '', 3).error);
  assert.deepEqual(restockPlan('count', '2', 10), { qty: -8, reason: 'adjustment', after: 2 });
  assert.deepEqual(restockPlan('count', '12', 10), { qty: 2, reason: 'adjustment', after: 12 });
  assert.equal(restockPlan('count', '10', 10).noChange, true);
  assert.ok(restockPlan('count', 'x', 10).error);
});

const stock = [
  { name: 'Bigas', sku: 'B1', qtyOnHand: 0, reorderLevel: 5, category: { id: 1 } },
  { name: 'Kape', sku: null, qtyOnHand: -2, reorderLevel: 0, category: null },
  { name: 'Asukal', sku: '4800', qtyOnHand: 5, reorderLevel: 5, category: { id: 2 } },
  { name: 'Asin', sku: '4801', qtyOnHand: 1, reorderLevel: 0, category: { id: 2 } },
];
const names = (f) => filterItems(stock, f).map((i) => i.name);

test('stockStatus: out beats low, and a reorder level of 0 is never low', () => {
  assert.deepEqual(stock.map(stockStatus), ['out', 'out', 'low', 'ok']);
});

test('itemSummary counts each item once', () => {
  assert.deepEqual(itemSummary(stock), { total: 4, low: 1, out: 2, noLevels: false });
  assert.deepEqual(itemSummary([{ qtyOnHand: 1, reorderLevel: 0 }]), { total: 1, low: 0, out: 0, noLevels: true });
});

test('filterItems: search, box and category work together', () => {
  assert.equal(names({}).length, 4);
  assert.deepEqual(names({ q: ' as ' }), ['Bigas', 'Asukal', 'Asin']);
  assert.deepEqual(names({ q: '480' }), ['Asukal', 'Asin']);
  assert.deepEqual(names({ status: 'out' }), ['Bigas', 'Kape']);
  assert.deepEqual(names({ q: 'as', status: 'low', categoryId: 2 }), ['Asukal']);
  assert.deepEqual(names({ categoryId: 'none' }), ['Kape']);
});

test('cutLabel and hasStockCuts', () => {
  const plural = (u) => u + 's';
  assert.equal(cutLabel({ name: 'Rice', unit: 'kg', requested: 10, accepted: 4 }, plural), 'Rice: 10 → 4 kgs');
  assert.equal(cutLabel({ name: 'Rice', unit: 'kg', requested: 10, accepted: 1 }, plural), 'Rice: 10 → 1 kg');
  assert.equal(cutLabel({ name: 'Rice', unit: 'kg', requested: 10, accepted: 0 }, plural), 'Rice: removed (out of stock)');
  assert.equal(hasStockCuts({ stockCuts: null }), false);
  assert.equal(hasStockCuts({ stockCuts: [] }), false);
  assert.equal(hasStockCuts({ stockCuts: [{}] }), true);
});
