const test = require('node:test');
const assert = require('node:assert/strict');
const { ean13CheckDigit, isEan13, nextInternalEan } = require('../src/lib/barcode');

test('EAN-13 check digits match real barcodes', () => {
  assert.equal(ean13CheckDigit('480001600001'), '0');   // docs/field-api.md's made-up 4800016000017 is not a valid EAN
  assert.equal(ean13CheckDigit('400638133393'), '1');   // 4006381333931
  assert.equal(ean13CheckDigit('978030640615'), '7');   // ISBN 9780306406157
  assert.throws(() => ean13CheckDigit('12345'));
});

test('isEan13', () => {
  assert.equal(isEan13('4006381333931'), true);
  assert.equal(isEan13('4006381333932'), false);
  assert.equal(isEan13('4800016000017'), false);
  assert.equal(isEan13('480001600001'), false);
  assert.equal(isEan13('ABC'), false);
  assert.equal(isEan13(null), false);
});

test('nextInternalEan starts at 200000000001x and counts up with valid check digits', () => {
  const first = nextInternalEan(null);
  assert.equal(first, '2000000000015');
  const second = nextInternalEan(first);
  assert.equal(second, '2000000000022');
  assert.ok(isEan13(first) && isEan13(second));
  assert.equal(nextInternalEan('2000000123459').slice(0, 12), '200000012346');
  assert.ok(isEan13(nextInternalEan('2000000123459')));
});

test('nextInternalEan ignores non-internal codes and stops when the range is full', () => {
  assert.equal(nextInternalEan('4800016000017'), '2000000000015');
  assert.throws(() => nextInternalEan('2009999999999'), /full/);
});
