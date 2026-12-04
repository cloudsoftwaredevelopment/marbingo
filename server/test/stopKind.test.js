const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/lib/tracking');
const K = require('../src/lib/stopKind');

// Synthetic track builder: 5 s fixes. Each segment moves at `speed(i)` m/s along `bearing(i)` degrees.
const LAT0 = 9.3;
const LNG0 = 123.3;
function track(segments, { noSpeed = false, t0 = Date.UTC(2026, 11, 2, 1, 0, 0) } = {}) {
  const pts = [];
  let lat = LAT0;
  let lng = LNG0;
  let t = t0;
  for (const seg of segments) {
    const n = Math.round(seg.s / 5);
    for (let i = 0; i < n; i++) {
      const v = seg.speed(i);
      const b = seg.bearing(i);
      const d = v * 5;
      lat += (d * Math.cos((b * Math.PI) / 180)) / 111320;
      lng += (d * Math.sin((b * Math.PI) / 180)) / (111320 * Math.cos((lat * Math.PI) / 180));
      t += 5000;
      pts.push({ recordedAt: new Date(t), lat, lng, accuracy: noSpeed ? 15 : 2, speed: noSpeed ? null : v, bearing: noSpeed ? null : b });
    }
  }
  return pts;
}
const drive = (s, b = 90) => ({ s, speed: () => 10, bearing: () => b });
// Deterministic pseudo-random sequence (no Math.random in tests).
const rnd = (i, k = 1) => { const x = Math.sin(i * 12.9898 * k + 78.233) * 43758.5453; return x - Math.floor(x); };

function onlyStop(pts) {
  const stops = T.detectStops(pts);
  assert.equal(stops.length, 1, `expected one stop, got ${stops.length}`);
  return stops[0];
}

test('crawling jam on the road is likely traffic', () => {
  const pts = track([drive(120), { s: 360, speed: (i) => (i % 3 === 0 ? 0 : 0.15 + rnd(i) * 0.15), bearing: () => 90 }, drive(120)]);
  const stop = onlyStop(pts);
  const r = K.classifyStop({ ...stop, customerId: null }, pts, {});
  assert.equal(r.kind, 'traffic');
  assert.ok(r.score >= 70, `score ${r.score}`);
  assert.ok(r.reasons.some((x) => x.code === 'same_heading'));
  assert.ok(r.reasons.some((x) => x.code === 'drove_through'));
});

test('slow crawl with steady bearing scores the crawl reason', () => {
  const pts = track([drive(120), { s: 300, speed: () => 0.4, bearing: () => 90 }, drive(120)]);
  const r = K.classifyStop({ ...onlyStop(pts), customerId: null }, pts, {});
  assert.equal(r.kind, 'traffic');
  assert.ok(r.reasons.some((x) => x.code === 'slow_crawl'));
  assert.ok(r.reasons.some((x) => x.code === 'creep'));
});

test('full-stop gridlock for 6 minutes is traffic', () => {
  const pts = track([drive(120), { s: 360, speed: () => 0, bearing: () => 90 }, drive(120)]);
  const r = K.classifyStop({ ...onlyStop(pts), customerId: null }, pts, {});
  assert.equal(r.kind, 'traffic', JSON.stringify(r.reasons));
  assert.ok(r.score >= 65);
});

test('walking around a store for 15 minutes is not traffic', () => {
  const walk = { s: 900, speed: (i) => 0.5 + rnd(i) * 1.0, bearing: (i) => Math.floor(rnd(i, 7) * 360) };
  const pts = track([drive(120), walk, drive(120)]);
  const stop = onlyStop(pts);
  const noStore = K.classifyStop({ ...stop, customerId: null }, pts, {});
  assert.equal(noStore.kind, 'stop');
  assert.ok(noStore.score < 35, `score ${noStore.score}`);
  assert.ok(noStore.reasons.some((x) => x.code === 'walking'));
  const atStore = K.classifyStop({ ...stop, customerId: 3 }, pts, {});
  assert.equal(atStore.kind, 'visit');
  assert.ok(atStore.score <= 5);
});

test('parked 20 minutes at an unlisted place is a real stop', () => {
  const pts = track([drive(120), { s: 1200, speed: () => 0, bearing: () => 0 }, drive(120, 270)]);
  const r = K.classifyStop({ ...onlyStop(pts), customerId: null }, pts, {});
  assert.equal(r.kind, 'stop');
  assert.ok(r.score < 20, `score ${r.score}`);
  assert.ok(r.reasons.some((x) => x.code === 'parked'));
});

test('old-app points (no speed) are low confidence and never traffic', () => {
  const pts = track([drive(120), { s: 360, speed: () => 0.2, bearing: () => 90 }, drive(120)], { noSpeed: true });
  const r = K.classifyStop({ ...onlyStop(pts), customerId: null }, pts, {});
  assert.equal(r.confidence, 'low');
  assert.notEqual(r.kind, 'traffic');
  assert.ok(r.score <= 45);
  assert.ok(r.reasons.some((x) => x.code === 'no_speed'));
});

test('evidence and labels override the score', () => {
  const pts = track([drive(120), { s: 360, speed: () => 0, bearing: () => 90 }, drive(120)]);
  const stop = { ...onlyStop(pts), customerId: null };
  for (const k of ['visit', 'photo', 'order', 'truckSale']) {
    const r = K.classifyStop(stop, pts, { evidence: { [k]: true } });
    assert.equal(r.kind, 'stop', k);
    assert.ok(r.score <= 5, k);
    assert.equal(r.reasons[0].code, 'evidence');
  }
  const asStop = K.classifyStop(stop, pts, { label: 'stop' });
  assert.deepEqual([asStop.kind, asStop.score, asStop.confidence], ['stop', 0, 'high']);
  const parked = track([drive(120), { s: 1200, speed: () => 0, bearing: () => 0 }, drive(120, 270)]);
  const asTraffic = K.classifyStop({ ...onlyStop(parked), customerId: null }, parked, { label: 'traffic' });
  assert.deepEqual([asTraffic.kind, asTraffic.score], ['traffic', 100]);
  // A manager label beats an order in the window.
  assert.equal(K.classifyStop(stop, pts, { label: 'traffic', evidence: { order: true } }).kind, 'traffic');
});

test('place history shifts a borderline score both ways, at most 35 points', () => {
  // 12-minute standstill on the road: borderline.
  const pts = track([drive(120), { s: 720, speed: () => 0, bearing: () => 90 }, drive(120)]);
  const stop = { ...onlyStop(pts), customerId: null };
  const base = K.classifyStop(stop, pts, {}).score;
  const up = K.classifyStop(stop, pts, { place: { trafficLabels: 6, realLabels: 0, distinctDays: 6 } }).score;
  const down = K.classifyStop(stop, pts, { place: { trafficLabels: 0, realLabels: 6, distinctDays: 6 } }).score;
  assert.ok(base > 20 && base < 80, `base ${base}`);
  assert.ok(up > base && up - base <= 35, `${base} → ${up}`);
  assert.ok(down < base && base - down <= 35, `${base} → ${down}`);
  assert.equal(K.classifyStop(stop, pts, { place: { trafficLabels: 0, realLabels: 0, distinctDays: 1 } }).score, base);
});

test('placePrior: smoothing, cap and regular places', () => {
  assert.equal(K.placePrior(null).logit, 0);
  assert.ok(K.placePrior({ trafficLabels: 1, realLabels: 0 }).logit > 0);
  assert.ok(K.placePrior({ trafficLabels: 1, realLabels: 0 }).logit < K.placePrior({ trafficLabels: 4, realLabels: 0 }).logit);
  assert.equal(K.placePrior({ trafficLabels: 100, realLabels: 0 }).logit, 1.5);
  assert.equal(K.placePrior({ trafficLabels: 0, realLabels: 100 }).logit, -1.5);
  assert.equal(K.placePrior({ trafficLabels: 0, realLabels: 0, distinctDays: 3 }).logit, -0.4);
});

test('evidenceFor uses the stop window ± 90 s', () => {
  const s = { startedAt: new Date(Date.UTC(2026, 0, 1, 1, 0)), endedAt: new Date(Date.UTC(2026, 0, 1, 1, 10)) };
  const e = K.evidenceFor(s, {
    visits: [new Date(Date.UTC(2026, 0, 1, 0, 58, 45))], // 75 s before
    orders: [new Date(Date.UTC(2026, 0, 1, 1, 13))], // 3 min after: the next jam must not borrow it
    photos: [new Date(Date.UTC(2026, 0, 1, 1, 5))], truckSales: [new Date(Date.UTC(2026, 0, 1, 0, 56))],
  });
  assert.deepEqual(e, { visit: true, photo: true, order: false, truckSale: false });
});

test('matchLabels: largest overlap wins, near starts match, newer label wins', () => {
  const at = (m) => new Date(Date.UTC(2026, 0, 1, 1, m));
  const stops = [{ startedAt: at(0), endedAt: at(10) }, { startedAt: at(20), endedAt: at(30) }];
  const m = K.matchLabels(stops, [
    { id: 1, startedAt: at(8), endedAt: at(25), createdAt: at(40) }, // 2 min on stop 0, 5 min on stop 1
    { id: 2, startedAt: at(1), endedAt: at(1), createdAt: at(41) }, // zero-length, starts within 2 min of stop 0
    { id: 3, startedAt: at(50), endedAt: at(55) }, // orphan
  ]);
  assert.equal(m.get(1).id, 1);
  assert.equal(m.get(0).id, 2);
  assert.equal(m.size, 2);
  const newer = K.matchLabels([stops[0]], [
    { id: 4, startedAt: at(0), endedAt: at(10), createdAt: at(50) },
    { id: 5, startedAt: at(0), endedAt: at(10), createdAt: at(40) },
  ]);
  assert.equal(newer.get(0).id, 4);
});

test('assignPlace picks the nearest place within 40 m', () => {
  const places = [{ id: 1, lat: 9.3, lng: 123.3 }, { id: 2, lat: 9.3002, lng: 123.3 }];
  assert.equal(K.assignPlace({ lat: 9.30015, lng: 123.3 }, places).id, 2);
  assert.equal(K.assignPlace({ lat: 9.301, lng: 123.3 }, places), null);
});
