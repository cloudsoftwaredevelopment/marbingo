import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendPointsToTrack, manilaDay, mergeFetchedTrack, mergeLiveList, mergePointsIntoAgents, staleTracking, SIGNED_OUT_GRACE_MS } from '../src/pages/map/liveMerge.js';

const ag = (id, rec, extra = {}) => ({ agent: { id, firstName: 'A' + id, lastName: 'L' }, status: 'signal_lost', last: rec ? { recordedAt: rec, lat: 9, lng: 123, accuracy: 5, speed: 0, battery: 50 } : null, ...extra });
const pt = (t, lat = 9.3, lng = 123.3, accuracy = 5) => ({ t, lat, lng, accuracy, speed: 1, battery: 80 });

test('manilaDay crosses midnight at +08:00', () => {
  assert.equal(manilaDay('2026-12-03T15:59:59Z'), '2026-12-03');
  assert.equal(manilaDay('2026-12-03T16:00:00Z'), '2026-12-04');
});

test('mergePointsIntoAgents: newest point wins, status tracking, identity kept', () => {
  const agents = [ag(1, '2026-12-04T01:00:00Z'), ag(2, '2026-12-04T01:00:00Z')];
  const r = mergePointsIntoAgents(agents, 1, [pt('2026-12-04T01:02:00Z', 1, 2), pt('2026-12-04T01:01:00Z', 5, 6)], Date.parse('2026-12-04T01:03:00Z'));
  assert.equal(r.known, true);
  assert.notEqual(r.agents, agents);
  assert.equal(r.agents[0].last.lat, 1);
  assert.equal(r.agents[0].status, 'tracking');
  assert.equal(r.agents[0].agent, agents[0].agent);
  assert.equal(r.agents[1], agents[1]);
});

test('mergePointsIntoAgents: never backwards, unknown agent', () => {
  const agents = [ag(1, '2026-12-04T01:00:00Z')];
  assert.equal(mergePointsIntoAgents(agents, 1, [pt('2026-12-04T00:59:00Z')]).agents, agents);
  assert.equal(mergePointsIntoAgents(agents, 1, [pt('2026-12-04T01:00:00Z')]).agents, agents);
  const u = mergePointsIntoAgents(agents, 9, [pt('2026-12-04T02:00:00Z')]);
  assert.deepEqual([u.agents === agents, u.known], [true, false]);
});

const base = () => ({
  agentId: 1, date: '2026-12-04', route: [[9.3, 123.3]],
  points: [{ t: '2026-12-04T01:00:00Z', lat: 9.3, lng: 123.3, accuracy: 5 }],
  summary: { lastAt: '2026-12-04T01:00:00Z', distanceM: 0 }
});
const ctx = { date: '2026-12-04', timeFrom: '', timeTo: '', today: '2026-12-04' };

test('appendPointsToTrack: not applicable returns same object', () => {
  const t = base();
  const p = [pt('2026-12-04T01:05:00Z', 9.4, 123.4)];
  assert.equal(appendPointsToTrack(null, 1, p, ctx), null);
  assert.equal(appendPointsToTrack(t, 2, p, ctx), t);
  assert.equal(appendPointsToTrack(t, 1, p, { ...ctx, date: '2026-12-03' }), t);
  assert.equal(appendPointsToTrack(t, 1, p, { ...ctx, timeFrom: '08:00' }), t);
  assert.equal(appendPointsToTrack(t, 1, p, { ...ctx, timeTo: '17:00' }), t);
  assert.equal(appendPointsToTrack(t, 1, [pt('2026-12-04T01:00:00Z')], ctx), t, 'duplicate t');
  assert.equal(appendPointsToTrack(t, 1, [pt('2026-12-03T10:00:00Z')], ctx), t, 'other Manila day');
  const yesterday = { ...base(), date: '2026-12-03' };
  assert.equal(appendPointsToTrack(yesterday, 1, p, ctx), yesterday, 'track of another day (filter just switched to today)');
});

test('appendPointsToTrack: inserts sorted, dedupes, extends route and summary', () => {
  const t = base();
  const r = appendPointsToTrack(t, 1, [pt('2026-12-04T01:10:00Z', 9.5, 123.5), pt('2026-12-04T01:05:00Z', 9.4, 123.4), pt('2026-12-04T01:05:00Z', 9.4, 123.4)], ctx);
  assert.deepEqual(r.points.map((p) => p.t), ['2026-12-04T01:00:00Z', '2026-12-04T01:05:00Z', '2026-12-04T01:10:00Z']);
  assert.deepEqual(r.points[1], { t: '2026-12-04T01:05:00Z', lat: 9.4, lng: 123.4, accuracy: 5 });
  assert.equal(r.route.length, 3);
  assert.equal(r.summary.lastAt, '2026-12-04T01:10:00Z');
  assert.equal(t.points.length, 1, 'input not mutated');
});

test('appendPointsToTrack: route skips poor accuracy and jitter; older points do not extend route', () => {
  const t = base();
  const r = appendPointsToTrack(t, 1, [
    pt('2026-12-04T01:01:00Z', 9.30002, 123.3, 5), // ~2 m
    pt('2026-12-04T01:02:00Z', 9.4, 123.4, 150), // poor
    pt('2026-12-04T01:03:00Z', 9.4, 123.4, null) // ok
  ], ctx);
  assert.equal(r.points.length, 4);
  assert.deepEqual(r.route, [[9.3, 123.3], [9.4, 123.4]]);
  const o = appendPointsToTrack(t, 1, [pt('2026-12-04T00:30:00Z', 9.5, 123.5)], ctx);
  assert.equal(o.points.length, 2);
  assert.equal(o.points[0].t, '2026-12-04T00:30:00Z');
  assert.equal(o.route, t.route);
});

test('mergeFetchedTrack: keeps local points newer than fetched', () => {
  const local = appendPointsToTrack(base(), 1, [pt('2026-12-04T01:10:00Z', 9.5, 123.5)], ctx);
  const fetched = { ...base(), summary: { lastAt: '2026-12-04T01:00:00Z', distanceM: 5 } };
  const m = mergeFetchedTrack(local, fetched);
  assert.equal(m.points.length, 2);
  assert.equal(m.route.length, 2);
  assert.equal(m.summary.lastAt, '2026-12-04T01:10:00Z');
  assert.equal(m.summary.distanceM, 5);
  const caught = { ...fetched, points: local.points };
  assert.equal(mergeFetchedTrack(local, caught), caught);
  assert.equal(mergeFetchedTrack(local, { ...fetched, agentId: 2 }).points.length, 1);
  assert.equal(mergeFetchedTrack(null, fetched), fetched);
});

test('mergeLiveList: identity kept, newer local last kept', () => {
  const prev = [ag(1, '2026-12-04T01:05:00Z', { status: 'tracking' }), ag(2, '2026-12-04T01:00:00Z')];
  const next = [ag(1, '2026-12-04T01:00:00Z'), ag(2, '2026-12-04T01:01:00Z'), ag(3, '2026-12-04T01:00:00Z')];
  const m = mergeLiveList(prev, next);
  assert.equal(m[0].agent, prev[0].agent);
  assert.equal(m[0].last.recordedAt, '2026-12-04T01:05:00Z');
  assert.equal(m[0].status, 'tracking');
  assert.equal(m[1].last.recordedAt, '2026-12-04T01:01:00Z');
  assert.equal(m[1].status, 'signal_lost');
  assert.equal(m[2], next[2]);
  const renamed = mergeLiveList(prev, [{ ...ag(1, '2026-12-04T01:06:00Z'), agent: { id: 1, firstName: 'Zed', lastName: 'L' } }]);
  assert.equal(renamed[0].agent.firstName, 'Zed');
});

test('staleTracking', () => {
  const now = Date.parse('2026-12-04T01:10:00Z');
  assert.equal(staleTracking([ag(1, '2026-12-04T01:00:00Z', { status: 'tracking' })], now), true);
  assert.equal(staleTracking([ag(1, '2026-12-04T01:08:00Z', { status: 'tracking' })], now), false);
  assert.equal(staleTracking([ag(1, '2026-12-04T01:00:00Z')], now), false);
  assert.equal(staleTracking([ag(1, '2026-12-04T01:00:00Z', { status: 'tracking' })], now, 900000), false);
});

test('mergePointsIntoAgents: an old backfilled point updates the trail but keeps status', () => {
  const agents = [ag(1, '2026-12-04T01:00:00Z')];
  const now = Date.parse('2026-12-04T03:00:00Z');
  const old = mergePointsIntoAgents(agents, 1, [pt('2026-12-04T02:00:00Z', 1, 2)], now);
  assert.equal(old.agents[0].last.lat, 1);
  assert.equal(old.agents[0].status, 'signal_lost');
  const fresh = mergePointsIntoAgents(agents, 1, [pt('2026-12-04T02:58:00Z')], now);
  assert.equal(fresh.agents[0].status, 'tracking');
});

const so = (id, last) => ag(id, last, { status: 'signed_out', session: { signedOutAt: '2026-12-04T01:00:00Z', reason: 'code', issuedById: 9, issuedBy: null, discarded: null } });

test('SIGNED_OUT_GRACE_MS is 2 minutes', () => assert.equal(SIGNED_OUT_GRACE_MS, 120000));

test('mergeLiveList: signed_out row with a local point inside the grace stays signed_out, keeps session', () => {
  const prev = [ag(1, '2026-12-04T01:01:00Z', { status: 'tracking' })];
  const next = [so(1, '2026-12-04T00:59:00Z')];
  const r = mergeLiveList(prev, next);
  assert.equal(r[0].status, 'signed_out');
  assert.equal(r[0].last.recordedAt, '2026-12-04T01:01:00Z');
  assert.equal(r[0].session.reason, 'code');
});

test('mergeLiveList: a local point after the grace turns signed_out into tracking', () => {
  const prev = [ag(1, '2026-12-04T01:03:00Z', { status: 'tracking' })];
  const r = mergeLiveList(prev, [so(1, '2026-12-04T00:59:00Z')]);
  assert.equal(r[0].status, 'tracking');
});

test('mergePointsIntoAgents: SSE points inside the grace keep signed_out', () => {
  const agents = [so(1, '2026-12-04T00:59:00Z')];
  const r = mergePointsIntoAgents(agents, 1, [pt('2026-12-04T01:01:30Z')], Date.parse('2026-12-04T01:01:35Z'));
  assert.equal(r.agents[0].status, 'signed_out');
  assert.equal(r.agents[0].last.recordedAt, '2026-12-04T01:01:30Z');
  assert.equal(r.agents[0].session, agents[0].session);
});

test('mergePointsIntoAgents: points after the grace flip signed_out to tracking', () => {
  const agents = [so(1, '2026-12-04T00:59:00Z')];
  const r = mergePointsIntoAgents(agents, 1, [pt('2026-12-04T01:02:01Z')], Date.parse('2026-12-04T01:02:05Z'));
  assert.equal(r.agents[0].status, 'tracking');
});
