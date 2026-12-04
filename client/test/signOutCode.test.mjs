import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeStatusLabel, countdownText, discardedText, formatCode, reasonText, resetText, sessionText } from '../src/pages/map/signOutCode.js';

// 02:42 UTC = 10:42 in Manila.
const at = '2026-12-04T02:42:00Z';
const NOW = Date.parse('2026-12-04T05:00:00Z'); // same Manila day
const st = (session) => sessionText(session, NOW);

test('formatCode groups 6 digits', () => {
  assert.equal(formatCode('482913'), '482 913');
  assert.equal(formatCode('482 913'), '482 913');
  assert.equal(formatCode('12'), '12');
  assert.equal(formatCode(null), '');
});

test('countdownText is mm:ss and never negative', () => {
  const now = Date.parse('2026-12-04T03:00:00Z');
  assert.equal(countdownText('2026-12-04T03:30:00Z', now), '30:00');
  assert.equal(countdownText('2026-12-04T03:00:59.200Z', now), '01:00');
  assert.equal(countdownText('2026-12-04T02:59:00Z', now), '00:00');
});

test('codeStatusLabel', () => {
  assert.equal(codeStatusLabel('active'), 'Waiting to be used');
  assert.equal(codeStatusLabel('used'), 'Used');
  assert.equal(codeStatusLabel('locked'), 'Locked after 5 wrong tries');
  assert.equal(codeStatusLabel('revoked'), 'Cancelled');
  assert.equal(codeStatusLabel('expired'), 'Expired');
});

test('sessionText by reason', () => {
  assert.equal(st({ signedOutAt: at, reason: 'code', issuedBy: { id: 1, firstName: 'Maria', lastName: 'Santos' } }), 'Signed out at 10:42 AM · code from Maria Santos');
  assert.equal(st({ signedOutAt: at, reason: 'code', issuedBy: null }), 'Signed out at 10:42 AM · code from a manager');
  assert.equal(st({ signedOutAt: at, reason: 'password_changed' }), 'Signed out at 10:42 AM · password changed');
  assert.equal(st({ signedOutAt: at, reason: 'password_reset' }), 'Signed out at 10:42 AM · password reset by a manager');
  assert.equal(st({ signedOutAt: at, reason: 'deactivated' }), 'Signed out at 10:42 AM · account deactivated');
  assert.equal(st(null), '');
});

test('discardedText and its use in sessionText', () => {
  assert.equal(discardedText({ points: 340, orders: 2 }), 'deleted 340 unsent location points, 2 orders');
  assert.equal(discardedText({ points: 1, visits: 1, other: 3 }), 'deleted 1 unsent location point, 1 visit, 3 other items');
  assert.equal(discardedText({}), '');
  assert.equal(discardedText(null), '');
  assert.equal(st({ signedOutAt: at, reason: 'code', issuedBy: null, discarded: { orders: 2 } }), 'Signed out at 10:42 AM · code from a manager · deleted 2 orders');
  assert.equal(reasonText('other'), '');
});

test('resetText', () => {
  assert.match(resetText('data_cleared'), /reinstalled or its data was cleared/);
  assert.match(resetText('other_tablet'), /another tablet/);
  assert.match(resetText('x'), /without a sign-out code/);
});

test('sessionText names the day of an older sign-out', () => {
  const later = Date.parse('2026-12-06T01:00:00Z');
  assert.equal(sessionText({ signedOutAt: at, reason: 'password_changed' }, later), 'Signed out Dec 4, 10:42 AM · password changed');
});
