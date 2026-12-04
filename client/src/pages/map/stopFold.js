// Pure helpers for showing stops classified as traffic (no React, no Leaflet; tested in client/test/stopFold.test.mjs).

export const isTraffic = (s) => s && s.kind === 'traffic';

// Numbers real stops 1, 2, 3… per agent-day in time order; traffic stops get no number.
export function numberStops(stops) {
  const cnt = {};
  return stops.map((s) => {
    if (isTraffic(s)) return { s, n: null };
    const k = (s.agent ? s.agent.id : '') + '|' + s.day;
    cnt[k] = (cnt[k] || 0) + 1;
    return { s, n: cnt[k] };
  });
}

const ms = (v) => new Date(v).getTime();

// Timeline rows for one agent-day (stops sorted by time):
//   { type: 'stop', s, n }
//   { type: 'travel', from: stop, to: stop, mins, trafficS, traffic: [stops] }  between two real stops
//   { type: 'traffic', s }  a traffic stop before the first or after the last real stop
export function foldTimeline(stops) {
  const rows = [];
  let prev = null;
  let pending = [];
  let n = 0;
  for (const s of stops) {
    if (isTraffic(s)) { pending.push(s); continue; }
    if (prev) {
      rows.push({
        type: 'travel', key: 't' + s.id, from: prev, to: s,
        mins: Math.max(0, Math.round((ms(s.startedAt) - ms(prev.endedAt)) / 60000)),
        trafficS: pending.reduce((sum, t) => sum + t.durationS, 0), traffic: pending,
      });
    } else {
      for (const t of pending) rows.push({ type: 'traffic', key: 'x' + t.id, s: t });
    }
    pending = [];
    n += 1;
    rows.push({ type: 'stop', key: 's' + s.id, s, n });
    prev = s;
  }
  for (const t of pending) rows.push({ type: 'traffic', key: 'x' + t.id, s: t });
  return rows;
}

// What the stop popup says about the traffic guess.
export function trafficHeadline(s) {
  if (!s || s.kind === undefined) return null;
  if (s.label === 'traffic') return 'Traffic (marked by a manager)';
  if (s.label === 'stop') return 'Real stop (marked by a manager)';
  if (isTraffic(s)) return `Likely traffic · ${s.trafficScore} %`;
  if (s.confidence === 'low') return 'Real stop · traffic unknown';
  return `Real stop · traffic ${s.trafficScore} %`;
}

// Optimistic version of a stop after a manager's label (the server's answer replaces it).
export function applyLabel(s, label) {
  const real = s.customer ? 'visit' : 'stop';
  if (label === 'traffic') return { ...s, label, kind: 'traffic', trafficScore: 100 };
  if (label === 'stop') return { ...s, label, kind: real, trafficScore: 0 };
  return { ...s, label: null };
}
