import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manilaToday, addDays, dayLabel, askedLabel, grantedLabel, approvalChip, invoiceChip, discountChoices, termsChoices } from '../src/lib/terms.js';
import { discountAmount } from '../src/lib/pricing.js';
import { orderTotal, deliveredTotal, deliveredSubtotal } from '../src/lib/format.js';

const vectors = JSON.parse(readFileSync(new URL('../../docs/pricing-vectors.json', import.meta.url), 'utf8'));
for (const c of vectors.discounts) {
  test(`discount vector: ${c.pct}% of ${c.subtotal}`, () => {
    assert.equal(discountAmount(c.subtotal, c.pct), c.discount);
    assert.equal(c.subtotal - discountAmount(c.subtotal, c.pct), c.total);
  });
}

test('Manila dates', () => {
  assert.equal(manilaToday(new Date('2026-12-17T15:59:00Z')), '2026-12-17');
  assert.equal(manilaToday(new Date('2026-12-17T16:00:00Z')), '2026-12-18');
  assert.equal(addDays('2026-12-17', 30), '2027-01-16');
  assert.equal(addDays('2026-12-31', 60), '2027-03-01');
  assert.equal(dayLabel('2027-01-16'), 'Jan 16, 2027');
});

test('labels and chips', () => {
  const o = { approval: 'pending', discountRequested: 10, termsRequested: 30 };
  assert.equal(askedLabel(o), '10% off · 30 days');
  assert.deepEqual(approvalChip(o), { tone: 'badge-low', text: 'Needs approval: 10% off · 30 days' });
  assert.equal(approvalChip({ approval: 'none' }), null);
  assert.equal(approvalChip({ approval: 'approved', discountPct: 5, termsDays: null }).text, 'Approved: 5% off');
  assert.equal(grantedLabel({ discountPct: null, termsDays: null }), 'Full price, on delivery');
  assert.equal(approvalChip({ approval: 'declined' }).tone, 'badge-out');
  assert.equal(invoiceChip({ status: 'cash' }), null);
  assert.equal(invoiceChip({ status: 'paid' }).text, 'Paid');
  assert.equal(invoiceChip({ status: 'overdue', daysOverdue: 1 }).text, 'Overdue 1 day');
  assert.equal(invoiceChip({ status: 'partial', dueOn: '2027-01-16' }).text, 'Part paid · due Jan 16, 2027');
  assert.deepEqual(discountChoices(10), [0, 5, 10]);
  assert.deepEqual(discountChoices(null), [0]);
  assert.deepEqual(termsChoices(60), [0, 30, 60]);
});

test('order totals use the invoice (after discount) once delivered', () => {
  const lines = [{ qty: 4, unitPrice: 1000, deliveredQty: 3, deliveredBreakdown: [{ name: null, count: 3, price: 1000, amount: 3000 }] }];
  const pending = { status: 'pending', total: 3600, subtotal: 4000, lines };
  assert.equal(orderTotal(pending), 3600);
  const old = { status: 'delivered', total: 4000, lines };
  assert.equal(deliveredSubtotal(old), 3000);
  assert.equal(orderTotal(old), 3000); // older server: no invoice → delivered lines
  const withInv = { ...old, invoice: { subtotal: 3000, discount: 300, total: 2700 } };
  assert.equal(orderTotal(withInv), 2700);
  assert.equal(deliveredTotal(withInv), 2700);
});
