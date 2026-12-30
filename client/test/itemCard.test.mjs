import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeText, dateTime, historyLabel, lastOrderNote, personName, signed } from '../src/lib/itemHistory.js';
import { axisTicks, labelledPoints, stackLayers } from '../src/lib/stackedChart.js';

test('historyLabel says what happened in plain words', () => {
  assert.equal(historyLabel({ kind: 'restock', change: 5 }), 'Stock added');
  assert.equal(historyLabel({ kind: 'restock', change: -5 }), 'Stock removed');
  assert.equal(historyLabel({ kind: 'sale', store: 'Aling Nena', channel: 'field' }), 'Delivered to Aling Nena');
  assert.equal(historyLabel({ kind: 'sale', store: null, channel: 'counter' }), 'Counter sale');
  assert.equal(historyLabel({ kind: 'sale', store: null, channel: null }), 'Sold'); // the sale could not be matched
  assert.equal(historyLabel({ kind: 'initial' }), 'Added to the app');
});

test('changeText shows old and new values', () => {
  assert.equal(changeText({ field: 'sellingPrice', from: 6000, to: 6200 }), 'Retail price: ₱60.00 → ₱62.00');
  assert.equal(changeText({ field: 'costPrice', from: null, to: 0 }), 'Cost price: none → ₱0.00');
  assert.equal(changeText({ field: 'packs', from: [], to: [{ name: 'Case', size: 24, price: 160700 }] }), 'Packs: none → Case of 24 ₱1,607.00');
  assert.equal(changeText({ field: 'photo', from: false, to: true }), 'Photo added');
  assert.equal(changeText({ field: 'description', from: 'a', to: null }), 'Description removed');
});

test('small texts', () => {
  assert.deepEqual([signed(5), signed(-1200), signed(0)], ['+5', '−1,200', '0']);
  assert.equal(personName(null), 'Not recorded');
  assert.match(dateTime('2026-12-30T16:30:00Z'), /^Dec 31, 2026.*12:30/); // Manila, whatever the browser says
  assert.equal(lastOrderNote({ source: 'phone', status: 'pending' }), 'Waiting for delivery');
  assert.equal(lastOrderNote({ source: 'truck', status: 'delivered' }), 'Bought from a truck');
});

test('axisTicks: round steps that cover the highest point', () => {
  assert.deepEqual(axisTicks(87), [0, 50, 100]);
  assert.deepEqual(axisTicks(3), [0, 1, 2, 3]);
  assert.deepEqual(axisTicks(1), [0, 1]);
  assert.deepEqual(axisTicks(0), [0, 1]);
  assert.deepEqual(axisTicks(150, 100), [0, 100, 200]); // money: never a step below one peso
  for (const max of [7, 99, 1234, 560000]) assert.ok(axisTicks(max).at(-1) >= max && axisTicks(max).length <= 6);
});

test('stackLayers piles each layer on the one below', () => {
  assert.deepEqual(stackLayers([[1, 2], [3, 0]]), [[{ lo: 0, hi: 1 }, { lo: 0, hi: 2 }], [{ lo: 1, hi: 4 }, { lo: 2, hi: 2 }]]);
});

test('labelledPoints always keeps the newest label', () => {
  assert.deepEqual(labelledPoints(4, 1000), [0, 1, 2, 3]);
  assert.deepEqual(labelledPoints(30, 580), [2, 5, 8, 11, 14, 17, 20, 23, 26, 29]);
  assert.deepEqual(labelledPoints(12, 10), [11]);
});
