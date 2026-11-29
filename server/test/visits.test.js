const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateVisit, validatePhotoMeta, retentionCutoff, dayRange, isUuid } = require('../src/lib/visits');
const { sign, verify, photoUrl } = require('../src/lib/signedUrl');

const NOW = Date.parse('2026-11-29T04:00:00Z'); // 12:00 Manila
const U = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('validateVisit accepts a good visit and computes the Manila day', () => {
  const r = validateVisit({ clientUuid: U, customerClientUuid: 'c-123456789', startedAt: '2026-11-28T17:30:00Z', lat: 10.3, lng: 123.9, accuracy: 12, photoCount: 2 }, NOW);
  assert.equal(r.error, undefined);
  assert.equal(r.data.day, '2026-11-29'); // 01:30 Manila the next day
  assert.deepEqual([r.data.lat, r.data.lng, r.data.accuracy, r.data.expectedPhotos], [10.3, 123.9, 12, 2]);
  assert.equal(r.customerClientUuid, 'c-123456789');
});

test('validateVisit rejects bad input', () => {
  const ok = { clientUuid: U, customerId: 5, startedAt: '2026-11-29T01:00:00Z' };
  assert.equal(validateVisit(ok, NOW).error, undefined);
  assert.match(validateVisit({ ...ok, clientUuid: '../../etc' }, NOW).error, /id/);
  assert.match(validateVisit({ ...ok, startedAt: 'nope' }, NOW).error, /time/);
  assert.match(validateVisit({ ...ok, startedAt: '2019-12-31T00:00:00Z' }, NOW).error, /time/);
  assert.match(validateVisit({ ...ok, startedAt: '2026-12-01T00:00:00Z' }, NOW).error, /time/); // > 1 day ahead
  assert.match(validateVisit({ ...ok, lat: 10 }, NOW).error, /lat and lng/);
  assert.match(validateVisit({ ...ok, lat: 91, lng: 0 }, NOW).error, /location/);
  assert.match(validateVisit({ ...ok, photoCount: 7 }, NOW).error, /at most 6/);
  assert.match(validateVisit({ ...ok, customerId: undefined }, NOW).error, /store/);
  assert.match(validateVisit(null, NOW).error, /Invalid/);
});

test('validatePhotoMeta', () => {
  const r = validatePhotoMeta({ clientUuid: U, takenAt: '2026-11-29T01:00:00Z', lat: '10.1', lng: '123.2', accuracy: '8.5' }, NOW);
  assert.deepEqual(r.fields, {});
  assert.deepEqual([r.data.lat, r.data.lng, r.data.accuracy], [10.1, 123.2, 8.5]);
  const bad = validatePhotoMeta({ clientUuid: 'a/b', takenAt: '', lat: 'x', lng: '1', accuracy: -1 }, NOW);
  assert.deepEqual(Object.keys(bad.fields).sort(), ['accuracy', 'clientUuid', 'location', 'takenAt']);
  assert.ok(isUuid(U) && !isUuid('short') && !isUuid('../x-12345678') && !isUuid(42));
});

test('retentionCutoff is 365 days back', () => {
  assert.equal(retentionCutoff(NOW).toISOString(), '2025-11-29T04:00:00.000Z');
});

test('dayRange defaults to the last 7 Manila days and validates', () => {
  assert.deepEqual(dayRange({}, NOW), { from: '2026-11-23', to: '2026-11-29' });
  assert.deepEqual(dayRange({ from: '2026-11-01', to: '2026-11-02' }, NOW), { from: '2026-11-01', to: '2026-11-02' });
  assert.ok(dayRange({ from: '2026-11-03', to: '2026-11-02' }, NOW).error);
  assert.ok(dayRange({ from: "2026-11-01' OR 1=1" }, NOW).error);
});

test('signed photo URLs verify, expire and reject tampering', () => {
  process.env.JWT_SECRET = 'test-secret';
  const s = sign(42, 'full', NOW);
  assert.equal(verify(42, 'full', s.exp, s.sig, NOW), true);
  assert.equal(verify(42, 'full', s.exp, s.sig, NOW + 3601 * 1000), false); // expired after 1 h
  assert.equal(verify(43, 'full', s.exp, s.sig, NOW), false);               // other photo
  assert.equal(verify(42, 'thumb', s.exp, s.sig, NOW), false);              // other variant
  assert.equal(verify(42, 'full', s.exp + 10, s.sig, NOW), false);          // extended expiry
  assert.equal(verify(42, 'full', s.exp, s.sig.slice(1), NOW), false);
  assert.equal(verify(42, 'full', 'x', s.sig, NOW), false);
  assert.match(photoUrl(7, 'thumb', NOW), /^\/api\/visits\/photos\/7\/file\?v=thumb&exp=\d+&sig=[\w-]+$/);
});

test('privateStore saves full + thumbnail webp and refuses paths outside the root', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-'));
  process.env.PRIVATE_UPLOADS_DIR = dir;
  const sharp = require('sharp');
  const { saveVisitPhoto, absPath, removeFiles } = require('../src/lib/privateStore');
  const jpg = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#a33' } }).jpeg().toBuffer();
  const r = await saveVisitPhoto(jpg, U, new Date('2026-11-29T01:00:00Z'));
  assert.equal(r.path, `visits/2026/11/${U}.webp`);
  assert.deepEqual([r.width, r.height], [1600, 1067]);
  assert.ok(r.bytes > 0 && fs.existsSync(path.join(dir, r.path)) && fs.existsSync(path.join(dir, r.thumbPath)));
  assert.equal((await sharp(path.join(dir, r.thumbPath)).metadata()).width, 360);
  assert.throws(() => absPath('../escape.webp'));
  removeFiles([r.path, r.thumbPath, 'visits/missing.webp']); // missing files are ignored
  assert.ok(!fs.existsSync(path.join(dir, r.path)));
  await assert.rejects(saveVisitPhoto(Buffer.from('not an image'), U, new Date()));
  fs.rmSync(dir, { recursive: true });
});
