import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextDelay, openLiveStream, parseSSE } from '../src/lib/liveStream.js';

test('parseSSE: basic frame, no-space data, default event', () => {
  const r = parseSSE('', 'event: points\ndata:{"a":1}\n\ndata: x\n\n');
  assert.deepEqual(r.frames, [{ event: 'points', data: '{"a":1}' }, { event: 'message', data: 'x' }]);
  assert.equal(r.rest, '');
});

test('parseSSE: frames split across chunks', () => {
  let r = parseSSE('', 'event: po');
  assert.equal(r.frames.length, 0);
  r = parseSSE(r.rest, 'ints\ndata: 1\n');
  assert.equal(r.frames.length, 0);
  r = parseSSE(r.rest, '\nevent: b');
  assert.deepEqual(r.frames, [{ event: 'points', data: '1' }]);
  assert.equal(r.rest, 'event: b');
});

test('parseSSE: CRLF, lone CR, split CRLF', () => {
  assert.deepEqual(parseSSE('', 'event: a\r\ndata: 1\r\n\r\n').frames, [{ event: 'a', data: '1' }]);
  assert.deepEqual(parseSSE('', 'event: a\rdata: 1\r\rx').frames, [{ event: 'a', data: '1' }]);
  let r = parseSSE('', 'data: 1\r');
  r = parseSSE(r.rest, '\n\r\n');
  assert.deepEqual(r.frames, [{ event: 'message', data: '1' }]);
});

test('parseSSE: BOM, comments, multi-line data, id', () => {
  const r = parseSSE('', '﻿retry: 3000\n\n: ping\n\nid: 7\nevent: e\ndata: a\ndata: b\n\n');
  assert.deepEqual(r.frames, [
    { event: 'message', data: '', comment: true },
    { event: 'e', data: 'a\nb', id: '7' }
  ]);
});

test('nextDelay: ladder and jitter bounds', () => {
  assert.equal(nextDelay(0, () => 0.5), 1000);
  assert.equal(nextDelay(2, () => 0.5), 5000);
  assert.equal(nextDelay(99, () => 0.5), 30000);
  assert.equal(nextDelay(1, () => 0), 1400);
  assert.equal(Math.round(nextDelay(1, () => 1)), 2600);
});

// ---- openLiveStream with a fake fetch ----
const enc = new TextEncoder();
const sse = (text, { hold = false } = {}) => new Response(new ReadableStream({
  start(c) { c.enqueue(enc.encode(text)); if (!hold) c.close(); }
}), { status: 200 });
const tick = () => new Promise((r) => setTimeout(r, 5));
const waitFor = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await tick(); assert.ok(fn(), 'condition not reached'); };

function harness(responses, over = {}) {
  const calls = [];
  const events = [];
  const statuses = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const r = responses[Math.min(n++, responses.length - 1)];
    return typeof r === 'function' ? r(init) : r;
  };
  const handle = openLiveStream({
    url: '/s', getToken: () => 'tok', refresh: async () => 'new', fetchImpl,
    delay: async () => {}, onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s), ...over
  });
  return { calls, events, statuses, handle };
}

test('200: live status, events delivered, auth header sent', async () => {
  const h = harness([sse('retry: 3000\n\nevent: ready\ndata: {"serverTime":"x"}\n\nevent: bye\ndata: {"reason":"replaced"}\n\n')]);
  await waitFor(() => h.statuses.includes('stopped'));
  assert.deepEqual(h.statuses.slice(0, 2), ['connecting', 'live']);
  assert.deepEqual(h.events.map((e) => e.event), ['ready', 'bye']);
  assert.deepEqual(h.events[0].data, { serverTime: 'x' });
  assert.equal(h.calls[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(h.calls.length, 1);
});

test('401: refresh once then reconnect', async () => {
  let refreshed = 0;
  const h = harness([new Response('', { status: 401 }), sse('event: ready\ndata: {}\n\n', { hold: true })], { refresh: async () => { refreshed++; } });
  await waitFor(() => h.events.length === 1);
  assert.equal(refreshed, 1);
  assert.equal(h.calls.length, 2);
  assert.ok(h.statuses.includes('live'));
  h.handle.close();
});

test('401 with fatal refresh stops; non-fatal backs off', async () => {
  const h = harness([new Response('', { status: 401 })], { refresh: async () => { const e = new Error('x'); e.fatal = true; throw e; } });
  await waitFor(() => h.statuses.includes('stopped'));
  assert.equal(h.calls.length, 1);

  let tries = 0;
  const h2 = harness([new Response('', { status: 401 }), sse('event: ready\ndata: {}\n\n', { hold: true })], { refresh: async () => { if (!tries++) throw new Error('net'); } });
  await waitFor(() => h2.events.length === 1);
  assert.ok(!h2.statuses.includes('stopped'));
  h2.handle.close();
});

test('403 stops for good', async () => {
  const h = harness([new Response('', { status: 403 })]);
  await waitFor(() => h.statuses.includes('stopped'));
  assert.equal(h.calls.length, 1);
});

test('503 reconnects', async () => {
  const h = harness([new Response('{}', { status: 503 }), sse('event: ready\ndata: {}\n\n', { hold: true })]);
  await waitFor(() => h.events.length === 1);
  assert.equal(h.calls.length, 2);
  assert.ok(h.statuses.includes('reconnecting'));
  h.handle.close();
});

test('network error and stream end reconnect', async () => {
  const h = harness([() => { throw new TypeError('offline'); }, sse('event: ready\ndata: {}\n\n'), sse('event: points\ndata: {"agentId":1}\n\n', { hold: true })]);
  await waitFor(() => h.events.some((e) => e.event === 'points'));
  assert.equal(h.calls.length, 3);
  h.handle.close();
});

test('auth event refreshes before the next connect', async () => {
  let refreshed = 0;
  const h = harness([sse('event: auth\ndata: {"reason":"expired"}\n\n'), sse('event: ready\ndata: {}\n\n', { hold: true })], { refresh: async () => { refreshed++; } });
  await waitFor(() => h.events.some((e) => e.event === 'ready'));
  assert.equal(refreshed, 1);
  h.handle.close();
});

test('bye replaced stops for good (another tab took over)', async () => {
  const h = harness([sse('event: ready\ndata: {}\n\nevent: bye\ndata: {"reason":"replaced"}\n\n', { hold: true }), sse('event: ready\ndata: {}\n\n', { hold: true })]);
  await waitFor(() => h.statuses.at(-1) === 'stopped');
  await tick(); await tick();
  assert.equal(h.calls.length, 1, 'no reconnect after replaced');
  h.handle.close();
});

test('bye slow reconnects', async () => {
  const h = harness([sse('event: ready\ndata: {}\n\nevent: bye\ndata: {"reason":"slow"}\n\n'), sse('event: points\ndata: {"agentId":2}\n\n', { hold: true })]);
  await waitFor(() => h.events.some((e) => e.event === 'points'));
  assert.equal(h.calls.length, 2);
  assert.equal(h.statuses.at(-1), 'live');
  h.handle.close();
});

test('watchdog aborts a silent stream and reconnects', async () => {
  const silent = (init) => new Response(new ReadableStream({
    start(c) { init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); }
  }), { status: 200 });
  const h = harness([silent, sse('event: ready\ndata: {}\n\n', { hold: true })], { watchdogMs: 20 });
  await waitFor(() => h.events.length === 1);
  assert.equal(h.calls.length, 2);
  h.handle.close();
});

test('close() stops everything and silences callbacks', async () => {
  const h = harness([sse('event: ready\ndata: {}\n\n', { hold: true })]);
  await waitFor(() => h.events.length === 1);
  const before = h.statuses.length;
  h.handle.close();
  await tick(); await tick();
  assert.equal(h.statuses.length, before);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].init.signal.aborted, true);
});
