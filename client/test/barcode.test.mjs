import test from 'node:test';
import assert from 'node:assert/strict';
import { isEan13, barcodeFormat, labelHtml } from '../src/lib/barcode.js';

test('isEan13 matches the server rule', () => {
  assert.equal(isEan13('2000000000015'), true);
  assert.equal(isEan13('4006381333931'), true);
  assert.equal(isEan13('4006381333932'), false);
  assert.equal(isEan13('4800016000017'), false);
  assert.equal(isEan13('ABC-123'), false);
  assert.equal(isEan13(''), false);
});

test('barcodeFormat: EAN-13 only for valid EAN-13s', () => {
  assert.equal(barcodeFormat('2000000000022'), 'EAN13');
  assert.equal(barcodeFormat('4800016000017'), 'CODE128');
  assert.equal(barcodeFormat('RICE-25KG'), 'CODE128');
});

test('labelHtml escapes item and shop names', () => {
  const h = labelHtml({ shop: 'A&B', name: '<b>"Rice"</b>', price: '₱1.00', svg: '<svg></svg>' });
  assert.match(h, /A&amp;B/);
  assert.match(h, /&lt;b&gt;&quot;Rice&quot;&lt;\/b&gt;/);
  assert.match(h, /₱1\.00/);
  assert.doesNotMatch(labelHtml({ shop: 'S', name: 'N', price: '', svg: '' }), /class="price"/);
});
