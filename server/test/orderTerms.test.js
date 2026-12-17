const test = require('node:test');
const assert = require('node:assert');
const {
  parseRequest, initialTerms, decide, saleTerms, dueOn, receivable, parsePayment, isoDate,
} = require('../src/lib/orderTerms');
const { dayOf, parseIso } = require('../src/lib/periods');

const agent = { id: 4, role: 'AGENT' };
const manager = { id: 1, role: 'MANAGER' };
const now = new Date('2026-12-17T02:00:00Z');

test('parseRequest accepts the allowed values and treats 0/null/absent as nothing', () => {
  assert.deepStrictEqual(parseRequest({}), { discountRequested: null, termsRequested: null });
  assert.deepStrictEqual(parseRequest({ discountRequested: 0, termsRequested: null }), { discountRequested: null, termsRequested: null });
  assert.deepStrictEqual(parseRequest({ discountRequested: 10, termsRequested: 60 }), { discountRequested: 10, termsRequested: 60 });
  assert.match(parseRequest({ discountRequested: 15 }).error, /5, 10 or 20/);
  assert.match(parseRequest({ termsRequested: 45 }).error, /30 or 60/);
  assert.match(parseRequest({ discountRequested: 'lots' }).error, /5, 10 or 20/);
});

test('an agent request waits at full price; a manager request is granted at once; nothing asked = none', () => {
  const none = initialTerms(10000, { discountRequested: null, termsRequested: null }, agent, now);
  assert.strictEqual(none.approval, 'none'); assert.strictEqual(none.total, 10000); assert.strictEqual(none.discount, 0);

  const waiting = initialTerms(10000, { discountRequested: 10, termsRequested: 30 }, agent, now);
  assert.strictEqual(waiting.approval, 'pending');
  assert.strictEqual(waiting.total, 10000); assert.strictEqual(waiting.discountPct, null); assert.strictEqual(waiting.termsDays, null);
  assert.strictEqual(waiting.discountRequested, 10); assert.strictEqual(waiting.termsRequested, 30);

  const own = initialTerms(10000, { discountRequested: 20, termsRequested: 60 }, manager, now);
  assert.strictEqual(own.approval, 'approved'); assert.strictEqual(own.approvedById, 1);
  assert.strictEqual(own.discount, 2000); assert.strictEqual(own.total, 8000); assert.strictEqual(own.termsDays, 60);
});

const pending = { status: 'pending', approval: 'pending', subtotal: 12345, discountRequested: 20, termsRequested: 60 };

test('a manager can grant what was asked, less, or decline; never more', () => {
  const all = decide(pending, { discountPct: 20, termsDays: 60, note: '  loyal store ' }, manager, now).data;
  assert.strictEqual(all.approval, 'approved'); assert.strictEqual(all.discount, 2469); assert.strictEqual(all.total, 9876);
  assert.strictEqual(all.termsDays, 60); assert.strictEqual(all.approvalNote, 'loyal store'); assert.strictEqual(all.approvedById, 1);

  const less = decide(pending, { discountPct: 10, termsDays: 30 }, manager, now).data;
  assert.strictEqual(less.discountPct, 10); assert.strictEqual(less.discount, 1235); assert.strictEqual(less.termsDays, 30);

  const declined = decide(pending, { discountPct: 0, termsDays: 0 }, manager, now).data;
  assert.strictEqual(declined.approval, 'declined'); assert.strictEqual(declined.total, 12345);
  assert.strictEqual(declined.discountPct, null); assert.strictEqual(declined.termsDays, null);

  const onlyTerms = decide(pending, { termsDays: 30 }, manager, now).data;
  assert.strictEqual(onlyTerms.approval, 'approved'); assert.strictEqual(onlyTerms.discount, 0);

  assert.match(decide({ ...pending, discountRequested: 10 }, { discountPct: 20 }, manager, now).error, /asked for 10%/);
  assert.match(decide({ ...pending, termsRequested: null }, { termsDays: 30 }, manager, now).error, /No payment terms/);
  assert.match(decide(pending, { discountPct: 15 }, manager, now).error, /none, 5, 10 or 20/);
  assert.match(decide({ ...pending, approval: 'none' }, {}, manager, now).error, /Nothing was asked/);
  assert.match(decide({ ...pending, status: 'delivered' }, {}, manager, now).error, /pending order/);
  // An already decided order can still be changed while it is pending.
  assert.ok(decide({ ...pending, approval: 'declined' }, { discountPct: 5 }, manager, now).data);
});

test('delivery takes the granted discount off the delivered subtotal and dates the invoice in Manila', () => {
  const order = { discountPct: 10, termsDays: 30 };
  // 23:30 Manila on 17 Dec = 15:30 UTC: still the 17th in Manila.
  const t = saleTerms(order, 8001, new Date('2026-12-17T15:30:00Z'));
  assert.deepStrictEqual({ ...t, dueOn: isoDate(t.dueOn) }, {
    subtotal: 8001, discountPct: 10, discount: 800, total: 7201, termsDays: 30, dueOn: '2027-01-16',
  });
  // 00:30 Manila on the 18th = 16:30 UTC on the 17th.
  assert.strictEqual(isoDate(dueOn(new Date('2026-12-17T16:30:00Z'), 60)), '2027-02-16');
  const cash = saleTerms({ discountPct: null, termsDays: null }, 5000, now);
  assert.deepStrictEqual(cash, { subtotal: 5000, discountPct: null, discount: 0, total: 5000, termsDays: null, dueOn: null });
});

test('receivable status: due, partial, overdue, paid, cash', () => {
  const sale = { total: 10000, termsDays: 30, dueOn: new Date(Date.UTC(2027, 0, 16)) };
  const due = parseIso('2027-01-16');
  assert.deepStrictEqual(receivable(sale, 0, due - 3), { status: 'due', balance: 10000, paid: 0, daysOverdue: 0, daysLeft: 3 });
  assert.strictEqual(receivable(sale, 4000, due).status, 'partial'); // due today is not overdue yet
  assert.deepStrictEqual(receivable(sale, 4000, due + 2), { status: 'overdue', balance: 6000, paid: 4000, daysOverdue: 2, daysLeft: 0 });
  assert.strictEqual(receivable(sale, 10000, due + 9).status, 'paid');
  assert.strictEqual(receivable({ total: 500, termsDays: null, dueOn: null }, 0, due).status, 'cash');
});

test('parsePayment checks amount, date and method', () => {
  const today = dayOf(now);
  const ok = parsePayment({ amount: 2500, paidOn: '2026-12-16', method: 'check', reference: ' 00123 ' }, 5000, today);
  assert.strictEqual(ok.data.amount, 2500); assert.strictEqual(isoDate(ok.data.paidOn), '2026-12-16');
  assert.strictEqual(ok.data.method, 'check'); assert.strictEqual(ok.data.reference, '00123');
  assert.strictEqual(isoDate(parsePayment({ amount: 1 }, 5, today).data.paidOn), '2026-12-17');
  assert.ok(parsePayment({ amount: 5001 }, 5000, today).fields.amount);
  assert.ok(parsePayment({ amount: 0 }, 5000, today).fields.amount);
  assert.ok(parsePayment({ amount: 12.5 }, 5000, today).fields.amount);
  assert.ok(parsePayment({ amount: 100, paidOn: '2026-12-18' }, 5000, today).fields.paidOn);
  assert.ok(parsePayment({ amount: 100, method: 'barter' }, 5000, today).fields.method);
});
