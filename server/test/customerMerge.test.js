const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeFill } = require('../src/lib/customerMerge');

const pin = { lat: 10.67, lng: 122.95, locationSource: 'gps', locationAccuracy: 8, locatedAt: new Date(0), locatedById: 4 };

test('mergeFill copies only what the kept store is missing', () => {
  const source = { ownerName: 'Nena', phone: '0917', address: 'Purok 2', notes: 'Closed Sundays', ...pin };
  const target = { ownerName: 'Nena Cruz', phone: null, address: '  ', notes: null, lat: null, lng: null };
  assert.deepEqual(mergeFill(source, target), { phone: '0917', address: 'Purok 2', notes: 'Closed Sundays', ...pin });
});

test('mergeFill keeps the kept store\'s pin and fills nothing from blanks', () => {
  const target = { ownerName: null, phone: null, address: null, notes: null, lat: 1, lng: 2 };
  assert.deepEqual(mergeFill({ ownerName: '', phone: null, ...pin }, target), {});
});
