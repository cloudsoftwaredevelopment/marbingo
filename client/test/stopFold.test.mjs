import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyLabel, foldTimeline, numberStops, trafficHeadline } from '../src/pages/map/stopFold.js';

const at = (m) => new Date(Date.UTC(2026, 11, 4, 1, m)).toISOString();
const stop = (id, from, to, extra = {}) => ({
  id, agent: { id: 6 }, day: '2026-12-04', startedAt: at(from), endedAt: at(to), durationS: (to - from) * 60,
  kind: 'stop', trafficScore: 10, confidence: 'high', customer: null, ...extra,
});

test('numberStops skips traffic and counts per agent-day', () => {
  const list = [stop(1, 0, 5), stop(2, 10, 14, { kind: 'traffic' }), stop(3, 20, 30), stop(4, 0, 5, { agent: { id: 7 } })];
  assert.deepEqual(numberStops(list).map((r) => r.n), [1, null, 2, 1]);
});

test('foldTimeline folds traffic between real stops into the travel row', () => {
  const rows = foldTimeline([
    stop(1, 0, 5, { kind: 'traffic' }),
    stop(2, 10, 20),
    stop(3, 25, 31, { kind: 'traffic' }),
    stop(4, 33, 37, { kind: 'traffic' }),
    stop(5, 40, 50),
    stop(6, 55, 60, { kind: 'traffic' }),
  ]);
  assert.deepEqual(rows.map((r) => r.type), ['traffic', 'stop', 'travel', 'stop', 'traffic']);
  const travel = rows[2];
  assert.equal(travel.mins, 20);
  assert.equal(travel.trafficS, 10 * 60);
  assert.deepEqual(travel.traffic.map((t) => t.id), [3, 4]);
  assert.deepEqual(rows.filter((r) => r.type === 'stop').map((r) => r.n), [1, 2]);
});

test('foldTimeline with only traffic stops lists them', () => {
  const rows = foldTimeline([stop(1, 0, 5, { kind: 'traffic' })]);
  assert.deepEqual(rows.map((r) => r.type), ['traffic']);
  assert.deepEqual(foldTimeline([]), []);
});

test('trafficHeadline and applyLabel', () => {
  assert.equal(trafficHeadline(stop(1, 0, 5, { kind: 'traffic', trafficScore: 92 })), 'Likely traffic · 92 %');
  assert.equal(trafficHeadline(stop(1, 0, 5, { trafficScore: 8 })), 'Real stop · traffic 8 %');
  assert.equal(trafficHeadline(stop(1, 0, 5, { confidence: 'low' })), 'Real stop · traffic unknown');
  assert.equal(trafficHeadline({ id: 1 }), null);
  const s = stop(1, 0, 5, { kind: 'traffic', trafficScore: 80 });
  assert.equal(trafficHeadline(applyLabel(s, 'stop')), 'Real stop (marked by a manager)');
  assert.equal(applyLabel(s, 'stop').kind, 'stop');
  assert.equal(applyLabel(stop(2, 0, 5, { customer: { id: 1 } }), 'stop').kind, 'visit');
  assert.equal(applyLabel(stop(2, 0, 5), 'traffic').kind, 'traffic');
  assert.equal(applyLabel(s, null).label, null);
});
