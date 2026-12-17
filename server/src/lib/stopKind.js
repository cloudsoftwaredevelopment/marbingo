// Classifies a detected stop as a store visit, a real stop, or likely traffic (pure; no DB).
// Uses the vehicle's own path: arriving and leaving at driving speed in the same direction while
// creeping forward on that line looks like traffic; standing still for long or walking around does not.
// Only tablets from app 0.10 send speed and bearing; without them a stop is never called traffic.
const { haversine, tMs } = require('./tracking');

const WINDOW_MS = 60000; // arrival / departure windows around the stop
// A visit, photo, order or truck sale during the stop (± 90 s for clock and boundary slack) proves it real.
// Not wider: a jam just after leaving a store must not borrow that store's order.
const EVIDENCE_MS = 90000;
const DRIVING_MPS = 4; // ≈ 14 km/h
const HEADING_MPS = 3;
const MOVE_MPS = 0.3;
const CRAWL_MAX_MPS = 3;
const TRAFFIC_AT = 65;
const NO_SPEED_CAP = 45;
const PLACE_RADIUS_M = 40;
const PLACE_PRIOR_MAX = 1.5;

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const has = (v) => v !== null && v !== undefined && Number.isFinite(v);
const goodFix = (p) => !has(p.accuracy) || p.accuracy <= 100;

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Circular mean of bearings in degrees and its resultant length R (0 = random … 1 = all aligned).
function circ(degs) {
  if (!degs.length) return null;
  let x = 0;
  let y = 0;
  for (const d of degs) { x += Math.cos(rad(d)); y += Math.sin(rad(d)); }
  return { mean: (deg(Math.atan2(y, x)) + 360) % 360, R: Math.hypot(x, y) / degs.length };
}

const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// Local east/north metres of q relative to p.
const enu = (p, q) => [rad(q.lng - p.lng) * Math.cos(rad(p.lat)) * 6371000, rad(q.lat - p.lat) * 6371000];
const bearingOf = (p, q) => { const [e, n] = enu(p, q); return (deg(Math.atan2(e, n)) + 360) % 360; };

const meanPos = (pts) => ({ lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length });

// Distance in metres from c to the segment a–b.
function segDist(c, a, b) {
  const [bx, by] = enu(a, b);
  const [cx, cy] = enu(a, c);
  const len2 = bx * bx + by * by;
  const t = len2 ? Math.max(0, Math.min(1, (cx * bx + cy * by) / len2)) : 0;
  return Math.hypot(cx - t * bx, cy - t * by);
}

// Heading while driving in a window: mean bearing of fast fixes, else the direction travelled (≥ 20 m).
function windowHeading(pts, from, to) {
  const fast = pts.filter((p) => has(p.speed) && p.speed >= HEADING_MPS && has(p.bearing));
  if (fast.length) return circ(fast.map((p) => p.bearing)).mean;
  if (from && to && haversine(from.lat, from.lng, to.lat, to.lng) >= 20) return bearingOf(from, to);
  return null;
}

// The measurements behind the score. `pts` are the agent-day's points sorted by time.
function stopFeatures(stop, pts) {
  const a = tMs({ t: stop.startedAt });
  const b = tMs({ t: stop.endedAt });
  const good = pts.filter(goodFix);
  const before = good.filter((p) => { const t = tMs(p); return t >= a - WINDOW_MS && t < a; });
  const win = good.filter((p) => { const t = tMs(p); return t >= a && t <= b; });
  const after = good.filter((p) => { const t = tMs(p); return t > b && t <= b + WINDOW_MS; });
  const around = [...before, ...win, ...after];
  const withSpeed = around.filter((p) => has(p.speed));
  const hasSpeed = win.length >= 3 && withSpeed.length >= 0.6 * around.length;

  const f = { hasSpeed, durMin: (b - a) / 60000, nIn: before.length, nWin: win.length, nOut: after.length };
  if (!hasSpeed) return f;

  const sp = (list) => median(list.filter((p) => has(p.speed)).map((p) => p.speed));
  f.vIn = sp(before);
  f.vOut = sp(after);
  f.vWin = sp(win);
  f.drivingIn = f.vIn !== null && f.vIn >= DRIVING_MPS;
  f.drivingOut = f.vOut !== null && f.vOut >= DRIVING_MPS;
  f.headIn = windowHeading(before, before[0], win[0]);
  f.headOut = windowHeading(after, win[win.length - 1], after[after.length - 1]);
  f.dHead = f.headIn !== null && f.headOut !== null ? angDiff(f.headIn, f.headOut) : null;

  const moving = win.filter((p) => has(p.speed) && p.speed >= MOVE_MPS && has(p.bearing));
  const c = moving.length >= 8 ? circ(moving.map((p) => p.bearing)) : null;
  f.bearingR = c ? c.R : null;
  f.crawlFrac = c
    ? win.filter((p) => has(p.speed) && p.speed >= MOVE_MPS && p.speed <= CRAWL_MAX_MPS && has(p.bearing)
      && angDiff(p.bearing, c.mean) <= 35).length / win.length
    : null;
  const speeds = win.filter((p) => has(p.speed));
  f.zeroFrac = speeds.length ? speeds.filter((p) => p.speed < MOVE_MPS).length / speeds.length : null;

  // Net forward movement along the travel direction, first to last fix of the stop.
  const ref = f.headIn !== null ? f.headIn : c ? c.mean : f.headOut;
  if (ref !== null && win.length >= 2) {
    const [e, n] = enu(win[0], win[win.length - 1]);
    const ux = Math.sin(rad(ref));
    const uy = Math.cos(rad(ref));
    f.alongM = e * ux + n * uy;
    f.lateralM = Math.abs(e * uy - n * ux);
    // Someone walking about can drift forward too: only count it when the movement had one direction.
    f.creep = f.alongM >= 15 && f.lateralM <= 0.5 * f.alongM && (f.bearingR === null || f.bearingR >= 0.5);
  } else f.creep = false;

  // Stayed on the line between where it came from and where it went (a road, without a road map).
  if (before.length && after.length) {
    const A = meanPos(before);
    const B = meanPos(after);
    f.lineM = haversine(A.lat, A.lng, B.lat, B.lng) >= 30 ? segDist(meanPos(win), A, B) : null;
  } else f.lineM = null;
  f.onLine = f.lineM !== null && f.lineM <= 12;
  return f;
}

// How a place's history (manager labels, how often stops happen there) shifts the score, in logits.
function placePrior(place) {
  if (!place) return { logit: 0, reason: null };
  const T = place.trafficLabels || 0;
  const Rl = place.realLabels || 0;
  const n = T + Rl;
  if (n === 0) {
    if ((place.distinctDays || 0) >= 3) {
      return { logit: -0.4, reason: { code: 'regular_place', text: `Stops happen here on ${place.distinctDays} different days` } };
    }
    return { logit: 0, reason: null };
  }
  const pT = (T + 1) / (n + 2);
  const raw = 1.5 * Math.log(pT / (1 - pT)) * Math.min(1, n / 4);
  const logit = Math.max(-PLACE_PRIOR_MAX, Math.min(PLACE_PRIOR_MAX, raw));
  const text = `Marked here before: ${T} × traffic, ${Rl} × real stop`;
  return { logit, reason: { code: logit >= 0 ? 'place_traffic' : 'place_real', text } };
}

const pct = (x) => `${Math.round(x * 100)} %`;
const sigmoid = (z) => 100 / (1 + Math.exp(-z));
const round = (v, d = 2) => (has(v) ? Math.round(v * 10 ** d) / 10 ** d : v);

/**
 * classifyStop(stop, dayPoints, ctx) → { kind, score, confidence, reasons, features }
 * stop: { startedAt, endedAt, customerId }; dayPoints: sorted { recordedAt|t, lat, lng, accuracy, speed, bearing }
 * ctx: { evidence: { visit, photo, order, truckSale }, place: { trafficLabels, realLabels, distinctDays } | null,
 *        label: 'traffic' | 'stop' | null }
 */
function classifyStop(stop, dayPoints, ctx = {}) {
  const f = stopFeatures(stop, dayPoints);
  const atStore = stop.customerId !== null && stop.customerId !== undefined;
  const realKind = atStore ? 'visit' : 'stop';
  const reasons = [];
  const add = (dz, code, text) => { z += dz; reasons.push({ code, text }); };
  let z = -0.5;

  if (f.hasSpeed) {
    if (f.drivingIn && f.drivingOut) add(1.6, 'drove_through', 'Arrived and left at driving speed');
    else if (f.drivingIn) add(0.8, 'arrived_driving', 'Arrived at driving speed');
    else if (f.drivingOut) add(0.8, 'left_driving', 'Left at driving speed');
    if (f.dHead !== null) {
      if (f.dHead <= 25) add(1.2, 'same_heading', 'Kept going the same way after the stop');
      else if (f.dHead <= 60) add(0.3, 'similar_heading', 'Left in a similar direction');
      else if (f.dHead > 90) add(-1.0, 'turned_back', 'Turned around or went another way afterwards');
    }
    if (f.crawlFrac !== null) {
      if (f.crawlFrac >= 0.6) add(1.8, 'slow_crawl', `Inched forward in one direction ${pct(f.crawlFrac)} of the time`);
      else if (f.crawlFrac >= 0.3) add(0.6, 'some_crawl', `Inched forward in one direction ${pct(f.crawlFrac)} of the time`);
    }
    if (f.creep) add(1.0, 'creep', `Moved ${Math.round(f.alongM)} m forward along the road`);
    if (f.onLine) add(0.8, 'on_route', 'Stayed on the line of travel (on the road)');
    if (f.zeroFrac !== null && f.zeroFrac >= 0.7) {
      if (f.durMin <= 10) add(-0.6, 'standing', 'Stood still most of the time');
      else add(-1.8, 'parked', 'Stood still most of the time (parked)');
    }
    if ((f.crawlFrac === null || f.crawlFrac < 0.3) && f.bearingR !== null && f.bearingR < 0.5
      && f.vWin !== null && f.vWin >= 0.3 && f.vWin <= 2) {
      add(-3.0, 'walking', 'Moved around in different directions (walking)');
    }
  }
  if (f.durMin < 5) add(0.4, 'short', 'Short stop (under 5 min)');
  else if (f.durMin > 30) add(-2.5, 'long', 'Long stop (over 30 min)');
  else if (f.durMin > 20) add(-1.5, 'long', 'Long stop (over 20 min)');
  else if (f.durMin > 10) add(-1.2, 'longish', 'Stop over 10 min');

  const prior = placePrior(ctx.place);
  if (prior.reason) add(prior.logit, prior.reason.code, prior.reason.text);

  let score = Math.round(sigmoid(z));
  let confidence = !f.hasSpeed ? 'low' : Math.abs(score - 50) >= 30 ? 'high' : 'medium';
  if (!f.hasSpeed) {
    score = Math.min(score, NO_SPEED_CAP);
    reasons.push({ code: 'no_speed', text: 'Not enough GPS detail (app older than 0.10)' });
  }
  let kind = score >= TRAFFIC_AT && confidence !== 'low' ? 'traffic' : realKind;

  const ev = ctx.evidence || {};
  const proof = [ev.visit && 'visit', ev.photo && 'visit photo', ev.order && 'order', ev.truckSale && 'truck sale'].filter(Boolean);
  if (atStore || proof.length) {
    score = Math.min(score, 5);
    kind = realKind;
    if (atStore) reasons.unshift({ code: 'store', text: 'At a store' });
    if (proof.length) reasons.unshift({ code: 'evidence', text: `${/^[aeiou]/.test(proof[0]) ? 'An' : 'A'} ${proof.join(', ')} was recorded during the stop` });
  }
  if (ctx.label === 'traffic' || ctx.label === 'stop') {
    score = ctx.label === 'traffic' ? 100 : 0;
    kind = ctx.label === 'traffic' ? 'traffic' : realKind;
    confidence = 'high';
    reasons.unshift({ code: 'manager_label', text: ctx.label === 'traffic' ? 'Marked as traffic by a manager' : 'Marked as a real stop by a manager' });
  }

  const features = {};
  for (const [k, v] of Object.entries(f)) features[k] = typeof v === 'number' ? round(v) : v;
  features.z = round(z);
  return { kind, score, confidence, reasons, features };
}

// Whether any evidence time falls inside the stop ± 90 s.
function evidenceFor(stop, times) {
  const a = tMs({ t: stop.startedAt }) - EVIDENCE_MS;
  const b = tMs({ t: stop.endedAt }) + EVIDENCE_MS;
  const inside = (list) => (list || []).some((t) => { const v = tMs({ t }); return v >= a && v <= b; });
  return { visit: inside(times.visits), photo: inside(times.photos), order: inside(times.orders), truckSale: inside(times.truckSales) };
}

// Gives each label to the stop it overlaps most (or that starts within 2 min of it). Returns Map(stopIndex → label).
function matchLabels(stops, labels) {
  const best = new Map();
  for (const l of labels) {
    const la = tMs({ t: l.startedAt });
    const lb = tMs({ t: l.endedAt });
    let pick = -1;
    let pickScore = 0;
    stops.forEach((s, i) => {
      const sa = tMs({ t: s.startedAt });
      const sb = tMs({ t: s.endedAt });
      const overlap = Math.min(lb, sb) - Math.max(la, sa);
      const score = overlap > 0 ? overlap : Math.abs(la - sa) <= 120000 ? 1 : 0;
      if (score > pickScore) { pick = i; pickScore = score; }
    });
    if (pick < 0) continue;
    const cur = best.get(pick);
    // Two labels on one stop: the newer correction wins.
    if (!cur || tMs({ t: l.createdAt || 0 }) >= tMs({ t: cur.createdAt || 0 })) best.set(pick, l);
  }
  return best;
}

// Nearest known place within 40 m of the stop, or null (the caller then creates one).
function assignPlace(stop, places) {
  let best = null;
  let bestD = PLACE_RADIUS_M;
  for (const p of places) {
    const d = haversine(stop.lat, stop.lng, p.lat, p.lng);
    if (d <= bestD) { best = p; bestD = d; }
  }
  return best;
}

module.exports = { classifyStop, stopFeatures, placePrior, evidenceFor, matchLabels, assignPlace, TRAFFIC_AT, PLACE_RADIUS_M };
