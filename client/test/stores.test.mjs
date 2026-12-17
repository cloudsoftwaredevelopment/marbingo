import test from 'node:test';
import assert from 'node:assert/strict';
import { matchReasons, distanceText, personName } from '../src/lib/stores.js';

test('matchReasons lists name, phone and distance', () => {
  assert.equal(matchReasons({ name: 'same', phone: true, distanceM: 40 }), 'Same name · Same phone · 40 m apart');
  assert.equal(matchReasons({ name: 'similar', phone: false, distanceM: null }), 'Similar name');
  assert.equal(matchReasons({ name: null, phone: false, distanceM: 2350 }), '2.4 km apart');
});

test('distanceText and personName handle missing values', () => {
  assert.equal(distanceText(null), null);
  assert.equal(distanceText(0), '0 m apart');
  assert.equal(personName(null), '—');
  assert.equal(personName({ firstName: 'Lito', lastName: 'Cruz' }), 'Lito Cruz');
});
