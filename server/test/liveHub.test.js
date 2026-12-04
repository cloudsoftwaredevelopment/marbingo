const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createHub, formatSse, buildPointsPayload, createStreamHandler } = require('../src/lib/liveHub');

test('formatSse framing', () => {
  assert.equal(formatSse({ event: 'x', data: { a: 1 } }), 'event: x\ndata: {"a":1}\n\n');
  assert.equal(formatSse({ event: 'x', data: 'a\nb' }), 'event: x\ndata: a\ndata: b\n\n');
  assert.equal(formatSse({ comment: 'ping' }), ': ping\n\n');
  assert.equal(formatSse({ retry: 3000 }), 'retry: 3000\n\n');
});

test('hub publish, unsubscribe and subscriber isolation', () => {
  const h = createHub();
  const got = [];
  const origErr = console.error;
  console.error = () => {};
  try {
    h.subscribe(() => { throw new Error('boom'); });
    const off = h.subscribe((t, d) => got.push([t, d]));
    assert.equal(h.listenerCount(), 2);
    h.publish('a', 1);
    assert.deepEqual(got, [['a', 1]]);
    off();
    h.publish('a', 2);
    assert.equal(got.length, 1);
    assert.equal(h.listenerCount(), 1);
  } finally { console.error = origErr; }
});

test('buildPointsPayload sorts, caps, and nulls missing fields', () => {
  const pts = [];
  for (let i = 59; i >= 0; i--) pts.push({ recordedAt: new Date(Date.UTC(2026, 0, 1, 0, i)), lat: 9, lng: 123, bearing: 5 });
  const p = buildPointsPayload(4, pts);
  assert.equal(p.agentId, 4);
  assert.equal(p.points.length, 50);
  assert.equal(p.more, true);
  assert.equal(p.points[0].t, new Date(Date.UTC(2026, 0, 1, 0, 10)).toISOString());
  assert.equal(p.points[49].t, new Date(Date.UTC(2026, 0, 1, 0, 59)).toISOString());
  assert.deepEqual(Object.keys(p.points[0]), ['t', 'lat', 'lng', 'accuracy', 'speed', 'battery']);
  assert.equal(p.points[0].accuracy, null);
  assert.equal(p.points[0].battery, null);
  assert.equal(buildPointsPayload(1, pts.slice(0, 3)).more, false);
});

// ---- stream handler with fakes ----------------------------------------------

function fakeRes() {
  const res = new EventEmitter();
  res.text = '';
  res.headers = {};
  res.code = null;
  res.body = null;
  res.writableLength = 0;
  res.writableEnded = false;
  res.headersSent = false;
  res.status = (c) => { res.code = c; return res; };
  res.set = (h) => { Object.assign(res.headers, h); return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; return res; };
  res.flushHeaders = () => { res.headersSent = true; };
  res.write = (t) => { res.text += t; return true; };
  res.end = () => { if (!res.writableEnded) { res.writableEnded = true; res.emit('close'); } };
  return res;
}
const fakeReq = (id = 1, extra = {}) => ({
  user: { id, role: 'MANAGER' },
  tokenTv: 0,
  tokenExp: null,
  socket: { setTimeout() {}, setNoDelay() {}, setKeepAlive() {} },
  ...extra,
});

function setup(opts = {}, prismaUser = { active: true, tokenVersion: 0, role: 'MANAGER' }) {
  const hub = createHub();
  const prisma = { user: { findUnique: async () => { if (prismaUser instanceof Error) throw prismaUser; return prismaUser; } } };
  const handler = createStreamHandler({ hub, prisma, ...opts });
  return { hub, handler };
}

test('stream: headers, retry and ready', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { handler } = setup();
  const res = fakeRes();
  handler(fakeReq(), res);
  assert.equal(res.code, 200);
  assert.equal(res.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.equal(res.headers['X-Accel-Buffering'], 'no');
  assert.ok(res.headersSent);
  assert.ok(res.text.startsWith('retry: 3000\n\nevent: ready\ndata: {"serverTime":"'));
  res.emit('close');
});

test('stream: heartbeat and published events', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { hub, handler } = setup();
  const res = fakeRes();
  handler(fakeReq(), res);
  t.mock.timers.tick(20000);
  assert.ok(res.text.includes(': ping\n\n'));
  hub.publish('device', { agentId: 4 });
  assert.ok(res.text.endsWith('event: device\ndata: {"agentId":4}\n\n'));
  res.emit('close');
});

test('stream: 6th stream of a user evicts the oldest', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { handler } = setup();
  const all = [];
  for (let i = 0; i < 6; i++) { const r = fakeRes(); handler(fakeReq(7), r); all.push(r); }
  assert.ok(all[0].text.includes('event: bye\ndata: {"reason":"replaced"}\n\n'));
  assert.ok(all[0].writableEnded);
  assert.ok(!all[1].writableEnded);
  assert.deepEqual(handler.stats(), { total: 5, users: 1 });
  all.forEach((r) => r.emit('close'));
  assert.deepEqual(handler.stats(), { total: 0, users: 0 });
});

test('stream: global cap returns 503 before SSE headers', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { handler } = setup({ maxTotal: 2 });
  const a = fakeRes(); const b = fakeRes(); const c = fakeRes();
  handler(fakeReq(1), a); handler(fakeReq(2), b); handler(fakeReq(3), c);
  assert.equal(c.code, 503);
  assert.deepEqual(c.body, { error: 'Too many live map viewers. Try again in a minute.' });
  assert.ok(!c.headersSent);
  assert.equal(handler.stats().total, 2);
  a.emit('close'); b.emit('close');
});

test('stream: slow consumer is dropped', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { hub, handler } = setup({ maxBufferedBytes: 100 });
  const res = fakeRes();
  handler(fakeReq(), res);
  res.writableLength = 101;
  hub.publish('device', { agentId: 1 });
  assert.ok(res.text.includes('event: bye\ndata: {"reason":"slow"}'));
  assert.ok(res.writableEnded);
  assert.equal(handler.stats().total, 0);
  assert.equal(hub.listenerCount(), 0);
});

test('stream: a stalled reader is also dropped on a quiet system (heartbeat)', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { hub, handler } = setup({ maxBufferedBytes: 100 });
  const res = fakeRes();
  handler(fakeReq(), res);
  res.writableLength = 101;
  t.mock.timers.tick(20000);
  assert.ok(res.text.includes('event: bye\ndata: {"reason":"slow"}'));
  assert.ok(!res.text.includes(': ping'));
  assert.equal(handler.stats().total, 0);
  assert.equal(hub.listenerCount(), 0);
});

test('stream: token expiry ends the stream', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1000000 });
  const { handler } = setup();
  const res = fakeRes();
  handler(fakeReq(1, { tokenExp: 1000000 + 5000 }), res);
  t.mock.timers.tick(4999);
  assert.ok(!res.writableEnded);
  t.mock.timers.tick(1);
  assert.ok(res.text.includes('event: auth\ndata: {"reason":"expired"}'));
  assert.ok(res.writableEnded);
});

test('stream: revalidation closes revoked users, ignores DB errors', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const bad = setup({}, { active: false, tokenVersion: 0, role: 'MANAGER' });
  const r1 = fakeRes();
  bad.handler(fakeReq(), r1);
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.ok(r1.text.includes('event: auth\ndata: {"reason":"revoked"}'));
  assert.ok(r1.writableEnded);

  const err = setup({}, new Error('db down'));
  const r2 = fakeRes();
  err.handler(fakeReq(), r2);
  t.mock.timers.tick(60000);
  await new Promise((r) => setImmediate(r));
  assert.ok(!r2.writableEnded);
  assert.equal(err.handler.stats().total, 1);
  r2.emit('close');
});

test('stream: a client that left during authentication is not registered', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { hub, handler } = setup();
  const gone = fakeRes();
  gone.destroyed = true;
  handler(fakeReq(), gone);
  const req = fakeReq();
  req.socket = { ...req.socket, destroyed: true };
  handler(req, fakeRes());
  assert.deepEqual(handler.stats(), { total: 0, users: 0 });
  assert.equal(hub.listenerCount(), 0);
  assert.equal(gone.text, '');
});

test('stream: res close cleans up exactly once', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { hub, handler } = setup();
  const res = fakeRes();
  handler(fakeReq(), res);
  assert.equal(hub.listenerCount(), 1);
  res.emit('close');
  res.emit('close');
  res.emit('error', new Error('x'));
  assert.deepEqual(handler.stats(), { total: 0, users: 0 });
  assert.equal(hub.listenerCount(), 0);
});
