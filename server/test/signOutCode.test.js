const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/lib/signOutCode');

test('generateCode is 6 digits, zero-padded', () => {
  assert.equal(C.generateCode(() => 42), '000042');
  assert.equal(C.generateCode(() => 999999), '999999');
  for (let i = 0; i < 50; i++) assert.match(C.generateCode(), /^\d{6}$/);
});

test('the hash matches only the same code for the same agent', () => {
  const h = C.hashCode('482913', 7);
  assert.equal(C.codeMatches(h, '482913', 7), true);
  assert.equal(C.codeMatches(h, '482914', 7), false);
  assert.equal(C.codeMatches(h, '482913', 8), false); // another agent's code never works
  assert.equal(C.codeMatches(h, null, 7), false);
  assert.equal(C.codeMatches(null, '482913', 7), false);
  assert.ok(!h.includes('482913'));
});

test('normalizeInput accepts spaces and dashes, nothing else', () => {
  assert.equal(C.normalizeInput('482 913'), '482913');
  assert.equal(C.normalizeInput(' 482-913 '), '482913');
  assert.equal(C.normalizeInput('012345'), '012345');
  assert.equal(C.normalizeInput('48291'), null);
  assert.equal(C.normalizeInput('4829133'), null);
  assert.equal(C.normalizeInput('48291a'), null);
  assert.equal(C.normalizeInput(undefined), null);
  assert.equal(C.normalizeInput({}), null);
});

test('codeStatus', () => {
  const now = new Date('2026-12-06T02:00:00Z');
  const base = { attempts: 0, usedAt: null, revokedAt: null, expiresAt: new Date(now.getTime() + 60000) };
  assert.equal(C.codeStatus(base, now), 'active');
  assert.equal(C.codeStatus({ ...base, expiresAt: now }, now), 'expired');
  assert.equal(C.codeStatus({ ...base, revokedAt: now }, now), 'revoked');
  assert.equal(C.codeStatus({ ...base, attempts: 5, revokedAt: now }, now), 'locked');
  assert.equal(C.codeStatus({ ...base, attempts: 4 }, now), 'active');
  assert.equal(C.codeStatus({ ...base, usedAt: now, attempts: 5 }, now), 'used');
});

test('sanitizeDiscarded keeps known positive counts only', () => {
  assert.deepEqual(C.sanitizeDiscarded({ orders: 2, points: 340.4, junk: 9, visits: 0, other: -1 }), { orders: 2, points: 340 });
  assert.deepEqual(C.sanitizeDiscarded({ points: 1e9 }), { points: 100000 });
  assert.equal(C.sanitizeDiscarded({ orders: 0 }), null);
  assert.equal(C.sanitizeDiscarded([1]), null);
  assert.equal(C.sanitizeDiscarded('x'), null);
});
