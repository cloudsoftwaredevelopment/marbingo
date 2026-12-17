import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VIA, viaLabel, isPhone, sourceLine, whereLabel, capFor, priceCart } from '../src/lib/phoneOrders.js';
import { priceQty } from '../src/lib/pricing.js';

test('via options', () => {
  assert.deepEqual(VIA.map((v) => v[1]), ['Call', 'Text', 'Viber', 'Messenger']);
  assert.equal(viaLabel('viber'), 'Viber');
});
test('isPhone', () => {
  assert.equal(isPhone({ source: 'phone' }), true);
  assert.equal(isPhone({ source: 'visit' }), false);
  assert.equal(isPhone({}), false);
  assert.equal(isPhone(null), false);
});
test('sourceLine', () => {
  assert.equal(sourceLine({ source: 'visit' }), '');
  assert.equal(sourceLine({ source: 'phone', contactName: 'Maria', contactVia: 'viber' }), 'By phone: Maria · Viber');
  assert.equal(sourceLine({ source: 'phone', contactName: 'Maria', contactVia: 'call', bookedBy: { firstName: 'Ana', lastName: 'Cruz' } }), 'By phone: Maria · Call · Booked by Ana Cruz (office)');
  assert.equal(sourceLine({ source: 'phone' }), 'By phone');
});
test('whereLabel', () => {
  assert.equal(whereLabel(undefined, 'Ana'), null);
  assert.equal(whereLabel(null, 'Ana'), null);
  assert.equal(whereLabel({ at: null, distanceM: null, atStore: false }, 'Ana'), 'No location for that time');
  assert.equal(whereLabel({ distanceM: 40.4, atStore: true }, 'Ana'), 'Ana was at the store (40 m)');
  assert.equal(whereLabel({ distanceM: 8200, atStore: false }, 'Ana'), 'Ana was 8.2 km from the store');
  assert.equal(whereLabel({ distanceM: 999.6, atStore: false }, 'Ana'), 'Ana was 1000 m from the store');
  assert.equal(whereLabel({ distanceM: 300, atStore: false }, 'Ana'), 'Ana was 300 m from the store');
});
test('capFor', () => {
  assert.equal(capFor({ qtyOnHand: 5 }, true), 5);
  assert.equal(capFor({ qtyOnHand: -3 }, true), 0);
  assert.equal(capFor({ qtyOnHand: 5 }, false), Infinity);
});
test('priceCart', () => {
  const lines = [
    { id: 1, qty: 30, price: 100, packs: [{ packTypeId: 1, name: 'Dozen', size: 12, price: 1000 }], qtyOnHand: 20 },
    { id: 2, qty: 2, price: 250, packs: [], qtyOnHand: 0 },
  ];
  const off = priceCart(lines, false);
  assert.equal(off.lines[0].qty, 30);
  assert.equal(off.lines[0].r.total, priceQty(30, 100, lines[0].packs).total);
  assert.equal(off.subtotal, off.lines[0].r.total + 500);
  const on = priceCart(lines, true);
  assert.equal(on.lines[0].qty, 20);
  assert.equal(on.lines[1].qty, 0);
  assert.equal(on.subtotal, priceQty(20, 100, lines[0].packs).total);
});
