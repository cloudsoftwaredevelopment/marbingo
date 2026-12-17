const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/lib/phoneOrders');

const ok = { clientUuid: 'u1', customerId: 3, agentId: 6, contactName: ' Maria ', contactVia: 'viber', lines: [{ itemId: 1, qty: 2 }, { itemId: 1, qty: 3 }] };

test('parseSource: visit by default, contact fields ignored', () => {
  assert.deepEqual(P.parseSource({}), { source: 'visit' });
  assert.deepEqual(P.parseSource({ source: 'visit', contactName: 'x' }), { source: 'visit' });
  assert.deepEqual(P.parseSource(null), { source: 'visit' });
});

test('parseSource: phone needs name and via', () => {
  assert.deepEqual(P.parseSource({ source: 'phone', contactName: '  Maria ', contactVia: 'call' }), { source: 'phone', contactName: 'Maria', contactVia: 'call' });
  assert.equal(P.parseSource({ source: 'phone', contactVia: 'call' }).error, 'Say who ordered.');
  assert.equal(P.parseSource({ source: 'phone', contactName: '   ', contactVia: 'call' }).error, 'Say who ordered.');
  assert.equal(P.parseSource({ source: 'phone', contactName: 'M' }).error, 'Pick how they ordered: call, text, Viber or Messenger.');
  assert.equal(P.parseSource({ source: 'phone', contactName: 'M', contactVia: 'fax' }).error, 'Pick how they ordered: call, text, Viber or Messenger.');
  assert.equal(P.parseSource({ source: 'phone', contactName: 'x'.repeat(81), contactVia: 'text' }).error, 'Keep who ordered under 80 characters.');
  assert.equal(P.parseSource({ source: 'phone', contactName: 'x'.repeat(80), contactVia: 'text' }).source, 'phone');
  assert.ok(P.parseSource({ source: 'carrier-pigeon' }).error);
});

test('validateBooking: good body', () => {
  const r = P.validateBooking({ ...ok, discountRequested: 10, notes: ' hi ' });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.value.lines, [{ itemId: 1, qty: 5 }]);
  assert.equal(r.value.contactName, 'Maria');
  assert.equal(r.value.notes, 'hi');
  assert.equal(r.value.asked.discountRequested, 10);
});

test('validateBooking: field errors', () => {
  const r = P.validateBooking({ clientUuid: '', customerId: 0, agentId: 'x', contactName: '', lines: [], termsRequested: 45 });
  assert.ok(r.error);
  for (const k of ['clientUuid', 'customerId', 'agentId', 'contactName', 'lines', 'terms']) assert.ok(r.fields[k], k);
  assert.equal(P.validateBooking({ ...ok, contactVia: 'x' }).fields.contactVia, 'Pick how they ordered: call, text, Viber or Messenger.');
  // Both contact problems are reported together, so the web form can mark both fields.
  assert.deepEqual(Object.keys(P.validateBooking({ ...ok, contactName: '', contactVia: 'x' }).fields).sort(), ['contactName', 'contactVia']);
  assert.ok(P.validateBooking({ ...ok, clientUuid: 'u'.repeat(65) }).fields.clientUuid);
  assert.equal(P.validateBooking(undefined).error, 'Check the highlighted fields.');
});

const T0 = Date.UTC(2026, 11, 21, 3, 0, 0);
const pt = (min, lat = 9.3, lng = 123.3) => ({ recordedAt: new Date(T0 + min * 60000), lat, lng });

test('nearestPoint picks the closest within the window', () => {
  const pts = [pt(-9), pt(-2), pt(3), pt(12)];
  assert.equal(P.nearestPoint(pts, new Date(T0)), pts[1]);
  assert.equal(P.nearestPoint(pts, new Date(T0 + 4 * 60000)), pts[2]);
  assert.equal(P.nearestPoint([pt(-11), pt(11)], new Date(T0)), null);
  assert.equal(P.nearestPoint([pt(-10)], new Date(T0)).recordedAt.getTime(), T0 - 600000);
  assert.equal(P.nearestPoint([], new Date(T0)), null);
  assert.equal(P.nearestPoint([pt(0)], 'nope'), null);
});

test('whereWasAgent: distance and atStore', () => {
  const p = pt(0, 9.3, 123.3);
  const near = P.whereWasAgent(p, { lat: 9.3 + 50 / 111320, lng: 123.3 });
  assert.equal(near.atStore, true);
  assert.ok(Math.abs(near.distanceM - 50) <= 1);
  assert.equal(near.at, p.recordedAt);
  const far = P.whereWasAgent(p, { lat: 9.31, lng: 123.3 });
  assert.equal(far.atStore, false);
  assert.ok(far.distanceM > 1000);
  assert.equal(P.whereWasAgent(null, { lat: 1, lng: 1 }), null);
  assert.equal(P.whereWasAgent(p, { lat: null, lng: null }), null);
});
