const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/lib/session');
const D = require('../src/lib/deviceEvents');

const at = (hm) => new Date(`2026-12-07T${hm}:00+08:00`); // a Monday
const signedIn = (installId, deviceId, hm = '07:00') => ({ type: 'signed_in', at: at(hm), detail: { installId, deviceId } });
const signedOut = (hm, detail = { reason: 'code', issuedById: 3, codeId: 9 }) => ({ type: 'signed_out', at: at(hm), detail });

test('cleanId accepts UUIDs and hex hashes only', () => {
  assert.equal(S.cleanId('3f2b8c1e-1d2a-4b9c-9f00-123456789abc'), '3f2b8c1e-1d2a-4b9c-9f00-123456789abc');
  assert.equal(S.cleanId('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(S.cleanId('a'.repeat(65)), null);
  assert.equal(S.cleanId('short'), null);
  assert.equal(S.cleanId('has space in it'), null);
  assert.equal(S.cleanId(12345678), null);
});

test('resetReason', () => {
  // Nothing known, or the last session ended properly: no reset.
  assert.equal(S.resetReason(null, 'inst-aaaa', 'dev-1111'), null);
  assert.equal(S.resetReason(signedOut('09:00'), 'inst-aaaa', 'dev-1111'), null);
  // The same install signing in again (tokens ran out, a sign-in that didn't finish): not a reset.
  assert.equal(S.resetReason(signedIn('inst-aaaa', 'dev-1111'), 'inst-aaaa', 'dev-1111'), null);
  // Same tablet, new install: data cleared or reinstalled.
  assert.equal(S.resetReason(signedIn('inst-aaaa', 'dev-1111'), 'inst-bbbb', 'dev-1111'), 'data_cleared');
  // Another (or a factory-reset) tablet.
  assert.equal(S.resetReason(signedIn('inst-aaaa', 'dev-1111'), 'inst-bbbb', 'dev-2222'), 'other_tablet');
  // Device unknown on either side: the install changed, that's all we can say.
  assert.equal(S.resetReason(signedIn('inst-aaaa', undefined), 'inst-bbbb', 'dev-2222'), 'data_cleared');
  // Web logins (no installId) never count.
  assert.equal(S.resetReason(signedIn('inst-aaaa', 'dev-1111'), null, null), null);
  assert.equal(S.resetReason({ type: 'signed_in', at: at('07:00'), detail: null }, 'inst-bbbb', 'dev-1111'), null);
});

test('liveStatus: signed out beats tracking at any hour, with a grace for the final upload', () => {
  const out = signedOut('10:00');
  // Points from just before / during the final upload: still signed out.
  let r = S.liveStatus('tracking', out, at('10:01'));
  assert.equal(r.status, 'signed_out');
  assert.equal(r.session.reason, 'code');
  assert.equal(r.session.issuedById, 3);
  assert.equal(r.session.signedOutAt.getTime(), at('10:00').getTime());
  assert.equal(S.liveStatus('signal_lost', out, at('09:00')).status, 'signed_out');
  assert.equal(S.liveStatus('signal_lost', out, null).status, 'signed_out');
  // A point well after the sign-out: another session is tracking.
  r = S.liveStatus('tracking', out, at('10:03'));
  assert.equal(r.status, 'tracking');
  assert.ok(r.session);
  // Sunday 22:00: no work hours any more, still signed out.
  const sun = { type: 'signed_out', at: new Date('2026-12-06T20:00:00+08:00'), detail: { reason: 'code', issuedById: 3 } };
  r = S.liveStatus('signal_lost', sun, new Date('2026-12-06T19:00:00+08:00'));
  assert.equal(r.status, 'signed_out');
  // No open session: signal_lost stays signal_lost.
  assert.equal(S.liveStatus('signal_lost', null, null).status, 'signal_lost');
  // Signed in again, or never signed out.
  assert.deepEqual(S.liveStatus('signal_lost', signedIn('inst-aaaa', 'dev-1111', '10:05'), null), { status: 'signal_lost', session: null });
  assert.deepEqual(S.liveStatus('tracking', null, at('10:00')), { status: 'tracking', session: null });
});

test('openSession keeps the server-side reason, defaulting to code', () => {
  assert.equal(S.openSession(signedOut('10:00', { reason: 'password_reset' })).reason, 'password_reset');
  assert.equal(S.openSession(signedOut('10:00', { reason: 'nonsense' })).reason, 'code');
  assert.equal(S.openSession(signedOut('10:00', null)).issuedById, null);
  assert.deepEqual(S.openSession(signedOut('10:00', { reason: 'code', issuedById: 3, discarded: { points: 4 } })).discarded, { points: 4 });
});

// A tiny in-memory stand-in for prisma.deviceEvent.
function fakeDb(initial = []) {
  const rows = initial.map((e, i) => ({ agentId: 1, ...e, id: i + 1 }));
  return {
    rows,
    deviceEvent: {
      async findFirst({ where }) {
        const list = rows
          .filter((r) => r.agentId === where.agentId && where.type.in.includes(r.type) && (!where.at || r.at < where.at.lt))
          .sort((a, b) => b.at - a.at);
        return list[0] || null;
      },
      async createMany({ data }) { data.forEach((d) => rows.push({ ...d, id: rows.length + 1 })); return { count: data.length }; },
    },
  };
}

test('recordSignIn writes signed_in, plus session_reset when the last session never ended', async () => {
  const now = at('11:00');
  let db = fakeDb();
  assert.equal(await S.recordSignIn(db, 1, { installId: 'inst-aaaa', deviceId: 'dev-1111' }, now), null);
  assert.deepEqual(db.rows.map((r) => r.type), ['signed_in']);
  assert.deepEqual(db.rows[0].detail, { installId: 'inst-aaaa', deviceId: 'dev-1111' });

  db = fakeDb([signedIn('inst-aaaa', 'dev-1111')]);
  assert.equal(await S.recordSignIn(db, 1, { installId: 'inst-bbbb', deviceId: 'dev-1111' }, now), 'data_cleared');
  assert.deepEqual(db.rows.map((r) => r.type), ['signed_in', 'session_reset', 'signed_in']);
  assert.deepEqual(db.rows[1].detail, { reason: 'data_cleared' });

  db = fakeDb([signedIn('inst-aaaa', 'dev-1111'), signedOut('10:00')]);
  assert.equal(await S.recordSignIn(db, 1, { installId: 'inst-bbbb', deviceId: 'dev-2222' }, now), null);

  // The same install reporting again while its session is open writes nothing (a repeated report).
  db = fakeDb([signedIn('inst-aaaa', 'dev-1111')]);
  assert.equal(await S.recordSignIn(db, 1, { installId: 'inst-aaaa', deviceId: 'dev-1111' }, now), null);
  assert.equal(db.rows.length, 1);
  // After a sign-out the same install signing in again closes the gap.
  db = fakeDb([signedIn('inst-aaaa', 'dev-1111'), signedOut('10:00')]);
  assert.equal(await S.recordSignIn(db, 1, { installId: 'inst-aaaa', deviceId: 'dev-1111' }, now), null);
  assert.deepEqual(db.rows.map((r) => r.type), ['signed_in', 'signed_out', 'signed_in']);

  // A web login (no installId) writes nothing.
  db = fakeDb([signedIn('inst-aaaa', 'dev-1111')]);
  assert.equal(await S.recordSignIn(db, 1, { installId: null, deviceId: null }, now), null);
  assert.equal(db.rows.length, 1);
});

test('recordRevoked only logs when a tablet session is open', async () => {
  const now = at('12:00');
  let db = fakeDb();
  assert.equal(await S.recordRevoked(db, 1, 'password_changed', now), false);
  assert.equal(db.rows.length, 0);
  db = fakeDb([signedIn('inst-aaaa', 'dev-1111'), signedOut('10:00')]);
  assert.equal(await S.recordRevoked(db, 1, 'password_reset', now), false);
  db = fakeDb([signedIn('inst-aaaa', 'dev-1111')]);
  assert.equal(await S.recordRevoked(db, 1, 'deactivated', now), true);
  assert.deepEqual(db.rows[1], { agentId: 1, type: 'signed_out', at: now, detail: { reason: 'deactivated' }, id: 2 });
});

test('session events in the device log', () => {
  const now = at('12:00');
  // Tablets can't send them.
  for (const type of ['signed_out', 'signed_in', 'session_reset']) {
    assert.equal(D.validateEvent({ type, at: at('11:00').toISOString() }, now).reason, 'type');
  }
  const events = [
    signedOut('09:00'), signedIn('inst-bbbb', 'dev-1111', '10:00'),
    { type: 'session_reset', at: at('10:00'), detail: { reason: 'data_cleared' } },
    { type: 'gps_off', at: at('10:30') }, signedOut('11:00'),
  ];
  const log = D.dayLog(events, { day: '2026-12-07', now });
  const session = log.gaps.filter((g) => g.kind === 'session');
  assert.equal(session.length, 2);
  assert.equal(session[0].durationS, 3600);
  assert.equal(session[1].open, true);
  assert.deepEqual(log.instants.map((i) => i.type), ['session_reset']);
  assert.equal(log.summary.byKind.session, 3600 + 3600);
  // Signed out counts as time with no location (merged with the GPS gap that overlaps it).
  assert.equal(log.summary.noLocationS, 3600 + 5400);
  // An open sign-out is the most serious alert.
  assert.equal(D.currentAlert(events).kind, 'session');
  assert.equal(D.currentAlert(events).detail.issuedById, 3);
});
