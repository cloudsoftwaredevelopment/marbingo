// Pure merge rules for live map updates (no React, no browser APIs).
import { haversine } from './util.js';

const dayFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Manila' });
export const manilaDay = (iso) => dayFmt.format(new Date(iso));

const ms = (iso) => new Date(iso).getTime();
const newestOf = (points) => points.reduce((b, p) => (!b || ms(p.t) > ms(b.t) ? p : b), null);

// Same filter the server applies to the drawn route: decent accuracy and not jitter.
function extendRoute(route, pts) {
  const out = route ? route.slice() : [];
  for (const p of pts) {
    if (p.accuracy != null && p.accuracy > 100) continue;
    const last = out[out.length - 1];
    if (last && haversine(last, [p.lat, p.lng]) < 10) continue;
    out.push([p.lat, p.lng]);
  }
  return out;
}

// Same limit as the server's live status (tracking = last point under 5 minutes old).
export const LIVE_MS = 300000;

// A signed-out agent stays signed out unless a point is newer than the sign-out plus this grace
// (the tablet uploads its last points right after signing out).
export const SIGNED_OUT_GRACE_MS = 120000;
const pastGrace = (session, pointIso) => !session?.signedOutAt || ms(pointIso) > ms(session.signedOutAt) + SIGNED_OUT_GRACE_MS;

// A backfilled (old) point updates the trail but must not flip the agent to 'tracking'.
export function mergePointsIntoAgents(agents, agentId, points, now = Date.now()) {
  const i = agents.findIndex((a) => a.agent.id === agentId);
  if (i < 0) return { agents, known: false };
  const n = newestOf(points || []);
  if (!n) return { agents, known: true };
  const a = agents[i];
  if (a.last?.recordedAt && ms(n.t) <= ms(a.last.recordedAt)) return { agents, known: true };
  const next = agents.slice();
  const keepSignedOut = a.status === 'signed_out' && !pastGrace(a.session, n.t);
  const status = keepSignedOut ? 'signed_out' : now - ms(n.t) < LIVE_MS ? 'tracking' : a.status;
  next[i] = { ...a, last: { recordedAt: n.t, lat: n.lat, lng: n.lng, accuracy: n.accuracy, speed: n.speed, battery: n.battery }, status };
  return { agents: next, known: true };
}

export function appendPointsToTrack(track, agentId, points, { date, timeFrom, timeTo, today }) {
  if (!track || !points?.length) return track;
  if (String(track.agentId ?? track.agent?.id ?? agentId) !== String(agentId)) return track;
  if (date !== today || timeFrom || timeTo) return track;
  if (track.date && track.date !== date) return track; // the old day's track, still shown while the new one loads
  const have = new Set((track.points || []).map((p) => ms(p.t)));
  const prevLast = track.points?.length ? ms(track.points[track.points.length - 1].t) : -Infinity;
  const fresh = [];
  for (const p of [...points].sort((a, b) => ms(a.t) - ms(b.t))) {
    const k = ms(p.t);
    if (have.has(k) || manilaDay(p.t) !== date) continue;
    have.add(k);
    fresh.push({ t: p.t, lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? null });
  }
  if (!fresh.length) return track;
  const merged = [...(track.points || []), ...fresh].sort((a, b) => ms(a.t) - ms(b.t));
  const out = { ...track, points: merged };
  const newer = fresh.filter((p) => ms(p.t) > prevLast);
  if (newer.length) out.route = extendRoute(track.route, newer);
  const last = merged[merged.length - 1].t;
  if (track.summary) out.summary = { ...track.summary, lastAt: last };
  return out;
}

export function mergeFetchedTrack(local, fetched) {
  if (!fetched) return fetched;
  if (!local || !local.points?.length) return fetched;
  const same = String(local.agentId ?? local.agent?.id ?? '') === String(fetched.agentId ?? fetched.agent?.id ?? '')
    && (local.date ?? '') === (fetched.date ?? '');
  if (!same) return fetched;
  const fp = fetched.points || [];
  const fLast = fp.length ? ms(fp[fp.length - 1].t) : -Infinity;
  const extra = local.points.filter((p) => ms(p.t) > fLast);
  if (!extra.length) return fetched;
  const out = { ...fetched, points: [...fp, ...extra], route: extendRoute(fetched.route, extra) };
  if (fetched.summary) out.summary = { ...fetched.summary, lastAt: extra[extra.length - 1].t };
  return out;
}

export function mergeLiveList(prev, next) {
  const byId = new Map(prev.map((a) => [a.agent.id, a]));
  return next.map((n) => {
    const p = byId.get(n.agent.id);
    if (!p) return n;
    let out = n;
    if (p.agent.firstName === n.agent.firstName && p.agent.lastName === n.agent.lastName) out = { ...out, agent: p.agent };
    if (p.last?.recordedAt && (!n.last?.recordedAt || ms(p.last.recordedAt) > ms(n.last.recordedAt))) {
      const keepSignedOut = n.status === 'signed_out' && !pastGrace(n.session, p.last.recordedAt);
      out = { ...out, last: p.last, status: keepSignedOut ? 'signed_out' : 'tracking' };
    }
    return out;
  });
}

export function staleTracking(agents, now, limit = 300000) {
  return agents.some((a) => a.status === 'tracking' && a.last?.recordedAt && now - ms(a.last.recordedAt) > limit);
}
