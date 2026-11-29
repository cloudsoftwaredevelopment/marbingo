const test = require('node:test');
const assert = require('node:assert/strict');
const { parseUnit, pluralize } = require('../src/lib/units');

test('create: code comes from the name and the plural is the English plural', () => {
  assert.deepEqual(parseUnit({ name: 'Roll' }, false), { fields: {}, data: { name: 'Roll', code: 'roll', plural: 'rolls' } });
  assert.deepEqual(parseUnit({ name: '  Dozen ' }, false).data, { name: 'Dozen', code: 'dozen', plural: 'dozens' });
  assert.equal(parseUnit({ name: 'Crate' }, false).data.plural, 'crates');
  assert.equal(parseUnit({ name: 'Tray' }, false).data.plural, 'trays');
});

test('create: an abbreviation code keeps itself as the plural unless one is given', () => {
  assert.deepEqual(parseUnit({ name: 'Dozen', code: 'DOZ' }, false).data, { name: 'Dozen', code: 'doz', plural: 'doz' });
  assert.deepEqual(parseUnit({ name: 'Meter', code: 'm', plural: 'm' }, false).data, { name: 'Meter', code: 'm', plural: 'm' });
  assert.equal(parseUnit({ name: 'Liter', code: 'L', plural: 'liters' }, false).data.plural, 'liters');
});

test('create: allows spaces, dots, dashes and slashes in codes', () => {
  assert.equal(parseUnit({ name: 'Square meter', code: 'sq m' }, false).data.code, 'sq m');
  assert.equal(parseUnit({ name: 'Ream', code: 'rm.' }, false).data.code, 'rm.');
  assert.equal(parseUnit({ name: 'Square meter' }, false).data.code, 'square meter');
});

test('create: rejects a missing name and bad codes', () => {
  assert.ok(parseUnit({}, false).fields.name);
  assert.ok(parseUnit({ name: 'X', code: '12' }, false).fields.code);          // must start with a letter
  assert.ok(parseUnit({ name: 'X', code: 'a_b' }, false).fields.code);         // underscore not allowed
  assert.ok(parseUnit({ name: 'Extremely long unit name' }, false).fields.code); // derived code > 16 chars
  assert.ok(parseUnit({ name: 'a'.repeat(41), code: 'a' }, false).fields.name);
  assert.ok(parseUnit({ name: 'Roll', plural: 'r'.repeat(21) }, false).fields.plural);
});

test('update: only supplied fields, never the code', () => {
  assert.deepEqual(parseUnit({ name: 'Bundle', plural: 'bundles', active: false }, true), { fields: {}, data: { name: 'Bundle', plural: 'bundles', active: false } });
  assert.deepEqual(parseUnit({ code: 'zzz' }, true), { fields: {}, data: {} });
  assert.deepEqual(parseUnit({ active: 'true' }, true).data, { active: true });
  assert.ok(parseUnit({ name: ' ' }, true).fields.name);
  assert.ok(parseUnit({ plural: '' }, true).fields.plural);
});

test('pluralize', () => {
  assert.deepEqual(['box', 'glass', 'pouch', 'tray', 'pastry', 'roll'].map(pluralize), ['boxes', 'glasses', 'pouches', 'trays', 'pastries', 'rolls']);
});
