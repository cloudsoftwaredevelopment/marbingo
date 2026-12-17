// Rebuilds one agent-day's stops from its raw points: detect, match stores, classify (traffic or not),
// attach places and manager labels, and recount the touched places. Used by routes/tracking.js and
// scripts/backfill-stop-kinds.js.
const { parseIso, startOfDay } = require('./periods');
const T = require('./tracking');
const K = require('./stopKind');

const DAY_MS = 86400000;
const EVIDENCE_MS = 5 * 60000;
const BBOX_DEG = 0.001; // ≈ 110 m around the stops when loading nearby places

const dayStart = (day) => startOfDay(parseIso(day));

// Recounts places from agent_stops and stop_labels (idempotent). Empty places are removed.
// A place's centre follows its stops until it has 5 of them, then stays put so clusters stay stable.
async function recountPlaces(db, ids) {
  const list = [...new Set(ids.filter((id) => Number.isInteger(id)))];
  if (!list.length) return;
  const stats = await db.$queryRaw`
    SELECT place_id AS "placeId", count(*)::int AS stops, count(DISTINCT day)::int AS days,
           count(DISTINCT agent_id)::int AS agents, max(ended_at) AS "lastSeenAt", avg(lat) AS lat, avg(lng) AS lng
    FROM agent_stops WHERE place_id = ANY(${list}::int[]) GROUP BY place_id`;
  const labels = await db.$queryRaw`
    SELECT place_id AS "placeId", kind, count(*)::int AS n
    FROM stop_labels WHERE place_id = ANY(${list}::int[]) GROUP BY place_id, kind`;
  for (const id of list) {
    const s = stats.find((r) => r.placeId === id);
    const t = labels.find((r) => r.placeId === id && r.kind === 'traffic');
    const r = labels.find((r2) => r2.placeId === id && r2.kind === 'stop');
    if (!s && !t && !r) {
      await db.stopPlace.deleteMany({ where: { id } });
      continue;
    }
    const data = {
      stops: s ? s.stops : 0,
      distinctDays: s ? s.days : 0,
      distinctAgents: s ? s.agents : 0,
      lastSeenAt: s ? s.lastSeenAt : null,
      trafficLabels: t ? t.n : 0,
      realLabels: r ? r.n : 0,
    };
    if (s && s.stops < 5) { data.lat = Number(s.lat); data.lng = Number(s.lng); }
    await db.stopPlace.updateMany({ where: { id }, data });
  }
}

// For a day without raw points: copy manager labels onto the stored stops without rebuilding them.
async function applyLabelsInPlace(prisma, agentId, day, labels) {
  const stops = await prisma.agentStop.findMany({ where: { agentId, day }, orderBy: { startedAt: 'asc' } });
  const labelOf = K.matchLabels(stops, labels);
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const l = labelOf.get(i);
      const real = s.customerId ? 'visit' : 'stop';
      let data = null;
      if (l && s.label !== l.kind) {
        data = { label: l.kind, kind: l.kind === 'traffic' ? 'traffic' : real, trafficScore: l.kind === 'traffic' ? 100 : 0, confidence: 'high' };
      } else if (!l && s.label) {
        // Label cleared: the automatic guess can't be redone without points, so it falls back to a real stop.
        data = { label: null, kind: real, trafficScore: 0 };
      }
      if (data) await tx.agentStop.update({ where: { id: s.id }, data });
      if (l && s.placeId !== null && l.placeId !== s.placeId) await tx.stopLabel.update({ where: { id: l.id }, data: { placeId: s.placeId } });
    }
    await recountPlaces(tx, [...stops.map((s) => s.placeId), ...labels.map((l) => l.placeId)]);
  });
  return { count: stops.filter((s, i) => (labelOf.get(i) ? labelOf.get(i).kind !== 'traffic' : s.kind !== 'traffic')).length, total: stops.length, latest: 0 };
}

// Returns { count (stops that are not traffic), total, latest (ms of the last point, 0 if none) }.
async function recomputeAgentDay(prisma, agentId, day) {
  const lo = dayStart(day);
  const hi = new Date(lo.getTime() + DAY_MS);
  const evWhere = { gte: new Date(lo.getTime() - EVIDENCE_MS), lt: new Date(hi.getTime() + EVIDENCE_MS) };
  const [points, stores, visits, photos, orders, truckSales, labels, oldStops] = await Promise.all([
    prisma.locationPoint.findMany({
      where: { agentId, recordedAt: { gte: lo, lt: hi } },
      orderBy: { recordedAt: 'asc' },
      select: { recordedAt: true, lat: true, lng: true, accuracy: true, speed: true, bearing: true },
    }),
    // Merged duplicates are left out so stops match the store that was kept.
    prisma.customer.findMany({ where: { lat: { not: null }, lng: { not: null }, mergedIntoId: null }, select: { id: true, lat: true, lng: true } }),
    prisma.visit.findMany({ where: { agentId, startedAt: evWhere }, select: { startedAt: true } }),
    prisma.visitPhoto.findMany({ where: { visit: { agentId }, takenAt: evWhere }, select: { takenAt: true } }),
    // Phone orders prove nothing about where the agent stood, so only visit orders count as evidence.
    prisma.order.findMany({ where: { agentId, source: 'visit', orderedAt: evWhere }, select: { orderedAt: true } }),
    prisma.sale.findMany({ where: { cashierId: agentId, truckSale: { isNot: null }, soldAt: evWhere }, select: { soldAt: true } }),
    prisma.stopLabel.findMany({ where: { agentId, day } }),
    prisma.agentStop.findMany({ where: { agentId, day }, select: { placeId: true } }),
  ]);
  // Raw points are purged after 365 days but stops are kept: never rebuild such a day from nothing.
  // Labels are applied to the stored stops in place instead.
  if (!points.length) return applyLabelsInPlace(prisma, agentId, day, labels);

  const times = {
    visits: visits.map((v) => v.startedAt), photos: photos.map((p) => p.takenAt),
    orders: orders.map((o) => o.orderedAt), truckSales: truckSales.map((s) => s.soldAt),
  };

  const detected = T.detectStops(points).map((s) => {
    const store = T.matchStore(s, stores);
    return { ...s, customerId: store ? store.id : null };
  });

  // Places near these stops; new spots get a new place.
  let places = [];
  if (detected.length) {
    const lats = detected.map((s) => s.lat);
    const lngs = detected.map((s) => s.lng);
    places = await prisma.stopPlace.findMany({
      where: {
        lat: { gte: Math.min(...lats) - BBOX_DEG, lte: Math.max(...lats) + BBOX_DEG },
        lng: { gte: Math.min(...lngs) - BBOX_DEG, lte: Math.max(...lngs) + BBOX_DEG },
      },
    });
  }
  const stopPlaces = [];
  for (const s of detected) {
    let p = K.assignPlace(s, places);
    if (!p) {
      p = await prisma.stopPlace.create({ data: { lat: s.lat, lng: s.lng } });
      places.push(p);
    }
    stopPlaces.push(p);
  }

  const labelOf = K.matchLabels(detected, labels);
  const rows = detected.map((s, i) => {
    const label = labelOf.get(i) || null;
    const r = K.classifyStop(s, points, { evidence: K.evidenceFor(s, times), place: stopPlaces[i], label: label ? label.kind : null });
    return {
      ...s, agentId, day,
      kind: r.kind, trafficScore: r.score, confidence: r.confidence, reasons: r.reasons, features: r.features,
      placeId: stopPlaces[i].id, label: label ? label.kind : null,
    };
  });

  await prisma.$transaction(async (tx) => {
    await tx.agentStop.deleteMany({ where: { agentId, day } });
    if (rows.length) await tx.agentStop.createMany({ data: rows, skipDuplicates: true });
    // Labels follow their stop's place, so the place history counts them where they happened.
    for (const [i, label] of labelOf) {
      if (label.placeId !== rows[i].placeId) await tx.stopLabel.update({ where: { id: label.id }, data: { placeId: rows[i].placeId } });
    }
    await recountPlaces(tx, [...oldStops.map((s) => s.placeId), ...rows.map((r) => r.placeId), ...labels.map((l) => l.placeId)]);
  }, { timeout: 30000 });

  return {
    count: rows.filter((r) => r.kind !== 'traffic').length,
    total: rows.length,
    latest: points.length ? points[points.length - 1].recordedAt.getTime() : 0,
  };
}

module.exports = { recomputeAgentDay, recountPlaces };
