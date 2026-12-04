const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap } = require('../lib/http');
const { parseIso, startOfDay } = require('../lib/periods');
const T = require('../lib/tracking');
const D = require('../lib/deviceEvents');
const S = require('../lib/session');
const C = require('../lib/signOutCode');
const { matchTrack } = require('../lib/osrm');
const { hub, buildPointsPayload, createStreamHandler } = require('../lib/liveHub');
const { recomputeAgentDay } = require('../lib/stopRecompute');

router.use(authenticate);

const DAY_MS = 86400000;
const MAX_POINTS = 500;
const LOOKBACK_MS = 7 * DAY_MS; // a gap may have opened before the day being read
const RECOMPUTE_MS = 60000;
const STARTED_AT = Date.now();
const uploaders = requireRole('AGENT', 'MANAGER');
const manager = requireRole('MANAGER');

const userRef = (u) => ({ id: u.id, firstName: u.firstName, lastName: u.lastName });

// id → { id, firstName, lastName } for the given user ids (managers named in the device log).
async function userNames(ids) {
  const list = [...new Set(ids.filter(Number.isInteger))];
  if (!list.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, firstName: true, lastName: true } });
  return new Map(users.map((u) => [u.id, userRef(u)]));
}

// Adds the agent's last session event to a window's events when it is older than the window, so an open
// sign-out keeps its gap. Mutates `events`.
function withSessionEvent(events, ev) {
  if (!ev) return events;
  const t = new Date(ev.at).getTime();
  if (!events.some((e) => e.type === ev.type && new Date(e.at).getTime() === t)) events.unshift(ev);
  return events;
}
const dayStart = (day) => startOfDay(parseIso(day));
const dayEnd = (day) => new Date(dayStart(day).getTime() + DAY_MS);
const today = () => T.manilaParts(new Date()).day;
const dayList = (a, b) => {
  const out = [];
  for (let d = parseIso(a); d <= parseIso(b); d++) out.push(new Date(d * DAY_MS).toISOString().slice(0, 10));
  return out;
};

// ---- stop recomputation ----------------------------------------------------

const timers = new Map(); // "agent:day" → pending debounce timer
const ran = new Map(); // "agent:day" → { at, latest } of the last recompute in this process

const inflight = new Map(); // "agent:day" → running recompute, so concurrent callers share one run

// Replaces the agent-day's stops from its raw points (stores, traffic score, places, labels: lib/stopRecompute.js).
// Resolves to the number of stops that are not traffic.
function recomputeDay(agentId, day) {
  const key = `${agentId}:${day}`;
  if (!inflight.has(key)) inflight.set(key, runRecompute(agentId, day).finally(() => inflight.delete(key)));
  return inflight.get(key);
}

async function runRecompute(agentId, day) {
  const r = await recomputeAgentDay(prisma, agentId, day);
  ran.set(`${agentId}:${day}`, { at: Date.now(), latest: r.latest });
  return r.count;
}

// A recompute that starts after now (a label was just saved): waits out any run already in flight.
async function recomputeFresh(agentId, day) {
  const running = inflight.get(`${agentId}:${day}`);
  if (running) await running.catch(() => {});
  return recomputeDay(agentId, day);
}

function scheduleRecompute(agentId, day) {
  const key = `${agentId}:${day}`;
  if (timers.has(key)) return;
  const timer = setTimeout(() => {
    timers.delete(key);
    recomputeDay(agentId, day)
      // Only upload-driven recomputes are announced. Reads (ensureFresh) stay silent, so a map that
      // reloads its stops on this event can't keep the server recomputing in a loop.
      .then((count) => { try { hub.publish('stops', { agentId, day, count }); } catch (e) { console.error('live publish failed', e); } })
      .catch((e) => console.error('recomputeDay failed', e));
  }, RECOMPUTE_MS);
  timer.unref();
  timers.set(key, timer);
}

// Recomputes an agent-day synchronously when new points arrived since its stops were built.
async function ensureFresh(agentId, day) {
  const key = `${agentId}:${day}`;
  const where = { agentId, recordedAt: { gte: dayStart(day), lt: dayEnd(day) } };
  const last = await prisma.locationPoint.findFirst({ where, orderBy: { recordedAt: 'desc' }, select: { recordedAt: true } });
  if (!last) return;
  const rec = ran.get(key);
  if (rec) {
    if (last.recordedAt.getTime() > rec.latest && Date.now() - rec.at >= RECOMPUTE_MS) await recomputeDay(agentId, day);
    return;
  }
  // Nothing recorded in this process (first read, or after a restart). Rebuild when the stops are behind the
  // points, or when points arrived shortly before this process started: their debounced recompute may have been
  // lost in the restart (a backlog can fill the middle of an older day without moving its last point).
  const stop = await prisma.agentStop.findFirst({ where: { agentId, day }, orderBy: { endedAt: 'desc' }, select: { endedAt: true, placeId: true } });
  const late = await prisma.locationPoint.findFirst({ where: { ...where, receivedAt: { gte: new Date(STARTED_AT - 2 * RECOMPUTE_MS) } }, select: { id: true } });
  if (!stop || last.recordedAt > stop.endedAt || stop.placeId === null || late) await recomputeDay(agentId, day);
  else ran.set(key, { at: Date.now(), latest: last.recordedAt.getTime() });
}

async function freshenDays(days, agentId) {
  const recent = days.filter((d) => d === today() || d === T.manilaParts(new Date(Date.now() - DAY_MS)).day);
  for (const day of recent) {
    let ids = [agentId];
    if (!agentId) {
      const rows = await prisma.locationPoint.groupBy({
        by: ['agentId'], where: { recordedAt: { gte: dayStart(day), lt: dayEnd(day) } },
      });
      ids = rows.map((r) => r.agentId);
    }
    for (const id of ids) await ensureFresh(id, day);
  }
}

// ---- upload & consent ------------------------------------------------------

router.post('/points', uploaders, wrap(async (req, res) => {
  const list = req.body && req.body.points;
  if (!Array.isArray(list)) return fail(res, 400, 'points must be a list.');
  // Data Privacy Act: no location is stored until the agent has acknowledged the tracking notice.
  if (!req.user.trackingConsentAt) return fail(res, 403, 'Accept the location sharing notice in the app first.');
  if (list.length > MAX_POINTS) return fail(res, 400, `Send at most ${MAX_POINTS} points at a time.`);
  const schedule = await T.readScheduleResolver(prisma);
  const now = new Date();
  const valid = [];
  const rejectedReasons = {};
  for (const raw of list) {
    const r = T.validatePoint(raw, schedule, now);
    if (r.point) valid.push({ ...r.point, agentId: req.user.id });
    else rejectedReasons[r.reason] = (rejectedReasons[r.reason] || 0) + 1;
  }
  const created = valid.length ? (await prisma.locationPoint.createMany({ data: valid, skipDuplicates: true })).count : 0;
  if (created) {
    const days = new Set(valid.map((p) => T.manilaParts(p.recordedAt).day));
    for (const day of days) scheduleRecompute(req.user.id, day);
  }
  res.json({ accepted: created, duplicates: valid.length - created, rejected: list.length - valid.length, rejectedReasons });
  // After the response: a live-map problem must never change what the tablet sees.
  if (created && req.user.role === 'AGENT') {
    try { hub.publish('points', buildPointsPayload(req.user.id, valid)); } catch (e) { console.error('live publish failed', e); }
  }
}));

router.post('/events', uploaders, wrap(async (req, res) => {
  const list = req.body && req.body.events;
  if (!Array.isArray(list)) return fail(res, 400, 'events must be a list.');
  if (!req.user.trackingConsentAt) return fail(res, 403, 'Accept the location sharing notice in the app first.');
  if (list.length > MAX_POINTS) return fail(res, 400, `Send at most ${MAX_POINTS} events at a time.`);
  const now = new Date();
  const valid = [];
  for (const raw of list) {
    const r = D.validateEvent(raw, now);
    if (r.event) valid.push({ ...r.event, agentId: req.user.id, detail: r.event.detail ?? undefined });
  }
  // The tablet's clock is off: note it (at most hourly), since its timestamps are then off too.
  let wrote = false;
  const skew = D.clockSkew(req.body.sentAt, now);
  if (skew !== null) {
    const recent = await prisma.deviceEvent.findFirst({
      where: { agentId: req.user.id, type: 'clock_skew', at: { gt: new Date(now.getTime() - 3600000) } }, select: { id: true },
    });
    if (!recent) {
      await prisma.deviceEvent.create({ data: { agentId: req.user.id, type: 'clock_skew', at: now, detail: { shiftMs: skew } } });
      wrote = true;
    }
  }
  const created = valid.length ? (await prisma.deviceEvent.createMany({ data: valid, skipDuplicates: true })).count : 0;
  if (created > 0) wrote = true;
  res.json({ accepted: created, duplicates: valid.length - created, rejected: list.length - valid.length });
  if (wrote && req.user.role === 'AGENT') {
    try { hub.publish('device', { agentId: req.user.id }); } catch (e) { console.error('live publish failed', e); }
  }
}));

router.post('/consent', uploaders, wrap(async (req, res) => {
  await prisma.user.updateMany({ where: { id: req.user.id, trackingConsentAt: null }, data: { trackingConsentAt: new Date() } });
  const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { trackingConsentAt: true } });
  res.json({ trackingConsentAt: u.trackingConsentAt });
}));

// ---- live ------------------------------------------------------------------

router.get('/live', manager, wrap(async (req, res) => {
  const agents = await prisma.user.findMany({
    where: { role: 'AGENT', active: true }, orderBy: [{ firstName: 'asc' }, { id: 'asc' }],
  });
  const schedule = await T.readSchedule(prisma);
  const now = new Date();
  const day = today();
  const out = [];
  const issuerIds = new Set();
  for (const a of agents) {
    await ensureFresh(a.id, day);
    const where = { agentId: a.id, recordedAt: { gte: dayStart(day), lt: dayEnd(day) } };
    const [last, points, stops, events, lastSession] = await Promise.all([
      prisma.locationPoint.findFirst({ where: { agentId: a.id }, orderBy: { recordedAt: 'desc' } }),
      prisma.locationPoint.findMany({
        where, orderBy: { recordedAt: 'asc' }, select: { recordedAt: true, lat: true, lng: true, accuracy: true },
      }),
      prisma.agentStop.findMany({ where: { agentId: a.id, day } }),
      prisma.deviceEvent.findMany({ where: { agentId: a.id, at: { gte: new Date(dayStart(day).getTime() - LOOKBACK_MS) } } }),
      S.lastSessionEvent(prisma, a.id),
    ]);
    withSessionEvent(events, lastSession); // a sign-out older than the look-back still holds until the next sign-in
    const log = D.dayLog(events, { day, schedule, now });
    const inHours = T.inSchedule(now, schedule);
    let base = 'off_duty';
    if (last && now - last.recordedAt < 300000) base = 'tracking';
    else if (inHours) base = 'signal_lost';
    const { status, session } = S.liveStatus(base, lastSession, last ? last.recordedAt : null, inHours);
    if (session && session.issuedById) issuerIds.add(session.issuedById);
    out.push({
      agent: userRef(a),
      status,
      session,
      last: last ? {
        recordedAt: last.recordedAt, lat: last.lat, lng: last.lng, accuracy: last.accuracy, speed: last.speed, battery: last.battery,
      } : null,
      todayStops: stops.filter((s) => s.kind !== 'traffic').length,
      todayDistanceM: T.summarise(points, stops).distanceM,
      alert: T.inSchedule(now, schedule) ? D.currentAlert(events) : null,
      todayNoLocationS: log.summary.noLocationS,
      todayOfflineS: log.summary.offlineS,
    });
  }
  const names = await userNames([...issuerIds]);
  for (const row of out) if (row.session) row.session = { ...row.session, issuedBy: names.get(row.session.issuedById) || null };
  res.json(out);
}));

// ---- sign-out codes (managers) ---------------------------------------------
// An agent signs out of the tablet app only with a code from a manager: docs/tracking-api.md "Sign-out codes".

const HOUR_MS = 3600000;

const codeRow = (c, now) => ({
  id: c.id, agentId: c.agentId, issuedBy: c.issuedBy ? userRef(c.issuedBy) : null,
  createdAt: c.createdAt, expiresAt: c.expiresAt, usedAt: c.usedAt, revokedAt: c.revokedAt,
  attempts: c.attempts, status: C.codeStatus(c, now),
});

router.post('/agents/:id/sign-out-code', manager, wrap(async (req, res) => {
  const agentId = Number(req.params.id);
  const agent = Number.isInteger(agentId) && agentId > 0 ? await prisma.user.findUnique({ where: { id: agentId } }) : null;
  if (!agent || agent.role !== 'AGENT' || !agent.active) return fail(res, 404, 'Agent not found.');
  const now = new Date();
  const code = C.generateCode();
  const row = await prisma.$transaction(async (tx) => {
    // One maker at a time per agent, so there is never more than one active code.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'signout:' + agentId}))`;
    const recent = await tx.signOutCode.count({ where: { agentId, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } } });
    if (recent >= C.MAX_PER_HOUR) return null;
    await tx.signOutCode.updateMany({ where: { agentId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    return tx.signOutCode.create({
      data: { agentId, issuedById: req.user.id, codeHash: C.hashCode(code, agentId), expiresAt: new Date(now.getTime() + C.TTL_MS) },
    });
  });
  if (!row) return fail(res, 429, `At most ${C.MAX_PER_HOUR} codes an hour for one agent. Try again later.`);
  res.status(201).json({ id: row.id, code, expiresAt: row.expiresAt, agent: userRef(agent) });
}));

router.get('/sign-out-codes', manager, wrap(async (req, res) => {
  const agentId = Number(req.query.agentId);
  if (!Number.isInteger(agentId) || agentId < 1) return fail(res, 400, 'Choose an agent.', { agentId: 'Choose an agent.' });
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
  const rows = await prisma.signOutCode.findMany({
    where: { agentId }, orderBy: { createdAt: 'desc' }, take: limit,
    include: { issuedBy: { select: { id: true, firstName: true, lastName: true } } },
  });
  const now = new Date();
  res.json(rows.map((c) => codeRow(c, now)));
}));

router.delete('/sign-out-codes/:id', manager, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 404, 'Code not found.');
  const now = new Date();
  await prisma.signOutCode.updateMany({ where: { id, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
  const c = await prisma.signOutCode.findUnique({ where: { id }, include: { issuedBy: { select: { id: true, firstName: true, lastName: true } } } });
  if (!c) return fail(res, 404, 'Code not found.');
  res.json(codeRow(c, now));
}));

// ---- device log ------------------------------------------------------------

// Live stream for the Ecosystem Map (SSE). A plain handler: wrap() would try to send JSON after headers.
const streamHandler = createStreamHandler({ hub, prisma });
router.get('/stream', manager, streamHandler);

router.get('/device-log', manager, wrap(async (req, res) => {
  const agentId = Number(req.query.agentId);
  if (!Number.isInteger(agentId) || agentId < 1) return fail(res, 400, 'Choose an agent.', { agentId: 'Choose an agent.' });
  const day = req.query.date ? String(req.query.date) : today();
  if (parseIso(day) === null) return fail(res, 400, 'Date must be YYYY-MM-DD.', { date: 'Date must be YYYY-MM-DD.' });
  const schedule = await T.readSchedule(prisma);
  const from = new Date(dayStart(day).getTime() - LOOKBACK_MS);
  const [events, before] = await Promise.all([
    prisma.deviceEvent.findMany({
      where: { agentId, at: { gte: from, lt: dayEnd(day) } },
      orderBy: { at: 'asc' }, select: { type: true, at: true, detail: true },
    }),
    S.lastSessionEvent(prisma, agentId, from), // a sign-out from before the look-back may still be open
  ]);
  withSessionEvent(events, before);
  const win = D.workWindow(day, schedule);
  const log = D.dayLog(events, { day, schedule, now: new Date() });
  const ids = log.gaps.filter((g) => g.kind === 'session' && g.detail && Number.isInteger(g.detail.issuedById)).map((g) => g.detail.issuedById);
  const names = await userNames(ids);
  for (const g of log.gaps) {
    if (g.kind === 'session' && g.detail) g.detail = { ...g.detail, issuedBy: names.get(g.detail.issuedById) || null };
  }
  res.json({
    agentId, date: day,
    workStart: win ? new Date(win[0]) : null, workEnd: win ? new Date(win[1]) : null,
    ...log,
  });
}));

// ---- track -----------------------------------------------------------------

const thin = (pts, max) => {
  if (pts.length <= max) return pts;
  const step = pts.length / max;
  const out = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)]);
  out[out.length - 1] = pts[pts.length - 1];
  return out;
};

router.get('/track', manager, wrap(async (req, res) => {
  const agentId = Number(req.query.agentId);
  if (!Number.isInteger(agentId) || agentId < 1) return fail(res, 400, 'Choose an agent.', { agentId: 'Choose an agent.' });
  const day = req.query.date ? String(req.query.date) : today();
  if (parseIso(day) === null) return fail(res, 400, 'Date must be YYYY-MM-DD.', { date: 'Date must be YYYY-MM-DD.' });
  const from = req.query.from ? T.parseHM(req.query.from) : null;
  const to = req.query.to ? T.parseHM(req.query.to) : null;
  if ((req.query.from && from === null) || (req.query.to && to === null)) {
    return fail(res, 400, 'Times must be HH:MM.', { from: 'Use HH:MM.', to: 'Use HH:MM.' });
  }
  const clipped = from !== null || to !== null;

  await ensureFresh(agentId, day);
  const t0 = dayStart(day).getTime();
  const lo = new Date(t0 + (from === null ? 0 : from * 60000));
  const hi = new Date(t0 + (to === null ? 1440 : to) * 60000);
  const points = await prisma.locationPoint.findMany({
    where: { agentId, recordedAt: { gte: lo, lt: to === null ? hi : new Date(hi.getTime() + 60000) } },
    orderBy: { recordedAt: 'asc' },
    select: { recordedAt: true, lat: true, lng: true, accuracy: true },
  });
  let stops = await prisma.agentStop.findMany({ where: { agentId, day }, orderBy: { startedAt: 'asc' } });
  if (clipped) stops = stops.filter((s) => s.endedAt >= lo && s.startedAt <= hi);

  let geo = null;
  if (!clipped) {
    const cache = await prisma.trackCache.findUnique({ where: { agentId_day: { agentId, day } } });
    // An unsnapped entry (from an OSRM outage) is retried once OSRM is configured again.
    if (cache && cache.pointCount === points.length && (cache.snapped || !process.env.OSRM_URL)) geo = { snapped: cache.snapped, route: cache.geometry };
  }
  if (!geo) {
    const m = await matchTrack(points);
    geo = { snapped: m.snapped, route: m.route };
    if (!clipped && points.length && m.snapped) {
      const data = { pointCount: points.length, geometry: m.route, snapped: m.snapped, distanceM: m.distanceM, computedAt: new Date() };
      // Prisma upsert isn't atomic: a concurrent request may have just created the row.
      await prisma.trackCache.upsert({ where: { agentId_day: { agentId, day } }, update: data, create: { agentId, day, ...data } })
        .catch((e) => { if (e.code !== 'P2002') throw e; });
    }
  }

  const sum = T.summarise(points, stops);
  const real = stops.filter((s) => s.kind !== 'traffic');
  res.json({
    agentId, date: day, snapped: geo.snapped, route: geo.route,
    points: thin(points, 2000).map((p) => ({ t: p.recordedAt, lat: p.lat, lng: p.lng, accuracy: p.accuracy })),
    summary: {
      ...sum,
      stops: real.length,
      trafficStops: stops.length - real.length,
      storesVisited: new Set(real.filter((s) => s.customerId).map((s) => s.customerId)).size,
      firstAt: points.length ? points[0].recordedAt : null,
      lastAt: points.length ? points[points.length - 1].recordedAt : null,
    },
  });
}));

// ---- stops & visits --------------------------------------------------------

const stopInclude = {
  agent: { select: { id: true, firstName: true, lastName: true } },
  customer: { select: { id: true, name: true } },
};

const shapeStop = (s) => ({
  id: s.id, agent: s.agent, day: s.day, startedAt: s.startedAt, endedAt: s.endedAt, durationS: s.durationS,
  lat: s.lat, lng: s.lng, customer: s.customer, pointCount: s.pointCount,
  kind: s.kind, trafficScore: s.trafficScore, confidence: s.confidence, reasons: s.reasons || [],
  label: s.label, placeId: s.placeId,
});

// Reads from/to dates (defaults per `fallback`); returns { error } or { from, to } as YYYY-MM-DD strings or null.
function dateRange(q, fallback) {
  const from = q.from ? String(q.from) : fallback;
  const to = q.to ? String(q.to) : fallback;
  if ((from && parseIso(from) === null) || (to && parseIso(to) === null)) return { error: 'Dates must be YYYY-MM-DD.' };
  if (from && to && parseIso(to) < parseIso(from)) return { error: 'Choose a start date before the end date.' };
  if (from && to && parseIso(to) - parseIso(from) > 365) return { error: 'Choose a range of 366 days or less.' };
  return { from, to };
}

router.get('/stops', manager, wrap(async (req, res) => {
  const q = req.query;
  const r = dateRange(q, today());
  if (r.error) return fail(res, 400, r.error);
  const where = { day: { gte: r.from, lte: r.to } };
  if (q.agentId !== undefined) {
    const id = Number(q.agentId);
    if (!Number.isInteger(id) || id < 1) return fail(res, 400, 'agentId must be a number.');
    where.agentId = id;
  }
  if (q.customerId !== undefined) {
    const id = Number(q.customerId);
    if (!Number.isInteger(id) || id < 1) return fail(res, 400, 'customerId must be a number.');
    where.customerId = id;
  }
  const minMinutes = q.minMinutes === undefined ? 3 : Number(q.minMinutes);
  if (!Number.isFinite(minMinutes) || minMinutes < 0) return fail(res, 400, 'minMinutes must be a number.');
  where.durationS = { gte: Math.round(minMinutes * 60) };

  let near = null;
  if (q.near !== undefined) {
    const [lat, lng] = String(q.near).split(',').map(Number);
    const radius = q.radius === undefined ? 300 : Number(q.radius);
    if (![lat, lng, radius].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || radius < 0) {
      return fail(res, 400, 'near must be "lat,lng" and radius a number of metres.');
    }
    near = { lat, lng, radius };
    const dLat = (radius / 111320) * 1.01;
    const dLng = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
    where.lat = { gte: lat - dLat, lte: lat + dLat };
    where.lng = { gte: lng - dLng, lte: lng + dLng };
  }
  const tf = q.timeFrom ? T.parseHM(q.timeFrom) : null;
  const tt = q.timeTo ? T.parseHM(q.timeTo) : null;
  if ((q.timeFrom && tf === null) || (q.timeTo && tt === null)) return fail(res, 400, 'Times must be HH:MM.');

  await freshenDays(dayList(r.from, r.to), where.agentId);
  let rows = await prisma.agentStop.findMany({ where, include: stopInclude, orderBy: { startedAt: 'asc' }, take: 5000 });
  if (near) rows = rows.filter((s) => T.haversine(s.lat, s.lng, near.lat, near.lng) <= near.radius);
  if (tf !== null || tt !== null) {
    rows = rows.filter((s) => {
      const m = T.manilaParts(s.startedAt).minutes;
      return (tf === null || m >= tf) && (tt === null || m <= tt);
    });
  }
  res.json(rows.map(shapeStop));
}));

router.get('/visits', manager, wrap(async (req, res) => {
  const customerId = Number(req.query.customerId);
  if (!Number.isInteger(customerId) || customerId < 1) return fail(res, 400, 'Choose a store.', { customerId: 'Choose a store.' });
  const r = dateRange(req.query, null);
  if (r.error) return fail(res, 400, r.error);
  const where = { customerId, kind: { not: 'traffic' } };
  if (r.from || r.to) where.day = { ...(r.from ? { gte: r.from } : {}), ...(r.to ? { lte: r.to } : {}) };
  await freshenDays([today(), T.manilaParts(new Date(Date.now() - DAY_MS)).day]);
  const [rows, agg, newest] = await Promise.all([
    prisma.agentStop.findMany({ where, include: stopInclude, orderBy: { startedAt: 'desc' }, take: 200 }),
    prisma.agentStop.aggregate({ where, _count: true, _sum: { durationS: true } }),
    prisma.agentStop.findFirst({ where, orderBy: { startedAt: 'desc' }, select: { startedAt: true } }),
  ]);
  res.json({
    visits: rows.map(shapeStop),
    summary: { visits: agg._count, totalS: agg._sum.durationS || 0, lastVisitAt: newest ? newest.startedAt : null },
  });
}));

// A manager corrects the traffic guess: kind 'traffic' | 'stop', or null to clear the correction.
// Labels live in stop_labels (stops are rebuilt on every recompute) and feed the place history.
router.post('/stops/:id/label', manager, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, 'Choose a stop.');
  const kind = req.body ? req.body.kind : undefined;
  if (kind !== 'traffic' && kind !== 'stop' && kind !== null) {
    return fail(res, 400, 'kind must be "traffic", "stop" or null.', { kind: 'Choose traffic or real stop.' });
  }
  const stop = await prisma.agentStop.findUnique({ where: { id } });
  if (!stop) return fail(res, 404, 'This stop was updated. Reload the map and try again.');
  // Replace any correction overlapping this stop's time.
  await prisma.$transaction(async (tx) => {
    await tx.stopLabel.deleteMany({
      where: { agentId: stop.agentId, startedAt: { lte: stop.endedAt }, endedAt: { gte: stop.startedAt } },
    });
    if (kind) {
      await tx.stopLabel.create({
        data: {
          agentId: stop.agentId, day: stop.day, startedAt: stop.startedAt, endedAt: stop.endedAt,
          lat: stop.lat, lng: stop.lng, kind, placeId: stop.placeId, labeledById: req.user.id,
        },
      });
    }
  });
  const count = await recomputeFresh(stop.agentId, stop.day);
  // Stops were rebuilt with new ids: return the one covering the same time.
  const rebuilt = await prisma.agentStop.findFirst({
    where: { agentId: stop.agentId, day: stop.day, startedAt: { lte: stop.endedAt }, endedAt: { gte: stop.startedAt } },
    include: stopInclude, orderBy: { durationS: 'desc' },
  });
  try { hub.publish('stops', { agentId: stop.agentId, day: stop.day, count }); } catch (e) { console.error('live publish failed', e); }
  if (!rebuilt) return fail(res, 404, 'This stop was updated. Reload the map and try again.');
  res.json(shapeStop(rebuilt));
}));

module.exports = router;
module.exports.recomputeDay = recomputeDay;
