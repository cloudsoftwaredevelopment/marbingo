// Visit photo evidence (docs/visits-api.md): pure validation helpers, unit-tested in test/visits.test.js.
const { manilaParts } = require('./tracking');

const MAX_PHOTOS = 6;
const KEEP_DAYS = 365;
const EARLIEST = Date.UTC(2020, 0, 1);
const FUTURE_SLACK_MS = 86400000; // device clocks may run ahead; more than a day is a broken clock
// Device-generated ids. Strict, because photo ids become file names.
const UUID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;

const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const blank = (v) => v === undefined || v === null || v === '';

function parseTime(v, now) {
  if (blank(v)) return null;
  const d = new Date(v);
  const t = d.getTime();
  if (Number.isNaN(t) || t < EARLIEST || t > now + FUTURE_SLACK_MS) return null;
  return d;
}

// Optional GPS fix: all of lat+lng or none; accuracy optional (metres, >= 0).
function parseFix(b, fields) {
  const out = { lat: null, lng: null, accuracy: null };
  const hasLat = !blank(b.lat), hasLng = !blank(b.lng);
  if (hasLat !== hasLng) fields.location = 'Send both lat and lng, or neither.';
  else if (hasLat) {
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) fields.location = 'Invalid location.';
    else { out.lat = lat; out.lng = lng; }
  }
  if (!blank(b.accuracy)) {
    const a = Number(b.accuracy);
    if (!Number.isFinite(a) || a < 0) fields.accuracy = 'Invalid accuracy.';
    else out.accuracy = a;
  }
  return out;
}

// One visit row from POST /api/visits/batch. Returns { error } or { data } (store reference unresolved).
function validateVisit(v, now = Date.now()) {
  if (!v || typeof v !== 'object') return { error: 'Invalid visit.' };
  if (!isUuid(v.clientUuid)) return { error: 'Missing or invalid visit id.' };
  const startedAt = parseTime(v.startedAt, now);
  if (!startedAt) return { error: 'Invalid visit time.' };
  const fields = {};
  const fix = parseFix(v, fields);
  if (Object.keys(fields).length) return { error: Object.values(fields)[0] };
  let expectedPhotos = 0;
  if (!blank(v.photoCount)) {
    const n = Number(v.photoCount);
    if (!Number.isInteger(n) || n < 0 || n > MAX_PHOTOS) return { error: `A visit has at most ${MAX_PHOTOS} photos.` };
    expectedPhotos = n;
  }
  const customerClientUuid = typeof v.customerClientUuid === 'string' && v.customerClientUuid.trim() ? v.customerClientUuid.trim() : null;
  const customerId = !blank(v.customerId) && Number.isInteger(Number(v.customerId)) ? Number(v.customerId) : null;
  if (!customerClientUuid && !customerId) return { error: 'Unknown store.' };
  return {
    data: { clientUuid: v.clientUuid, startedAt, day: manilaParts(startedAt).day, ...fix, expectedPhotos },
    customerClientUuid, customerId,
  };
}

// Text fields sent with a photo upload. Returns { fields } (errors) and { data }.
function validatePhotoMeta(b, now = Date.now()) {
  const fields = {};
  b = b || {};
  if (!isUuid(b.clientUuid)) fields.clientUuid = 'Missing or invalid photo id.';
  const takenAt = parseTime(b.takenAt, now);
  if (!takenAt) fields.takenAt = 'Invalid photo time.';
  const fix = parseFix(b, fields);
  return { fields, data: { clientUuid: b.clientUuid, takenAt, ...fix } };
}

// Photos taken before this are deleted by the nightly retention job.
const retentionCutoff = (now = Date.now()) => new Date(now - KEEP_DAYS * 86400000);

// Manila day strings for the list filter; defaults to the last 7 days ending today.
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function dayRange(q, now = Date.now()) {
  const today = manilaParts(new Date(now)).day;
  const back = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
  const to = q.to === undefined || q.to === '' ? today : q.to;
  const from = q.from === undefined || q.from === '' ? back(to, 6) : q.from;
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return { error: 'Choose valid dates.' };
  if (from > to) return { error: 'Choose a start date before the end date.' };
  return { from, to };
}

module.exports = { MAX_PHOTOS, KEEP_DAYS, isUuid, validateVisit, validatePhotoMeta, retentionCutoff, dayRange };
