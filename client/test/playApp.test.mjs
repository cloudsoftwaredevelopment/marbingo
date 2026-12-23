import test from 'node:test';
import assert from 'node:assert/strict';

const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = store();
globalThis.window = { location: { hostname: 'mamarbz.com', search: '?app=office', hash: '' }, sessionStorage: store(), localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() {} };
const { belongsOnDemo, demoUrl, inPlayApp, readDemoSession } = await import('../src/lib/playApp.js');

test('the Play app is recognised by ?app=office', () => assert.equal(inPlayApp, true));

test('only demo addresses go to the demo server', () => {
  assert.equal(belongsOnDemo(' Maria@Demo.Mamarbz.com ', 'mamarbz.com'), true);
  for (const e of ['maria@mamarbz.com', 'x@demo.mamarbz.com.evil.test', 'x@notdemo.mamarbz.com', '']) assert.equal(belongsOnDemo(e, 'mamarbz.com'), false, e);
  assert.equal(belongsOnDemo('maria@demo.mamarbz.com', 'demo.mamarbz.com'), false);
});

test('a session in the address is only accepted by the demo server', () => {
  const s = { accessToken: 'a', refreshToken: 'r', user: { id: 1, firstName: 'Niño & Co #1' } };
  const u = new URL(demoUrl(s, true));
  assert.equal(u.origin + u.search, 'https://demo.mamarbz.com?app=office');
  assert.deepEqual(readDemoSession(u), s);
  for (const hostname of ['mamarbz.com', '169-58-84-85.sslip.io', 'localhost']) assert.equal(readDemoSession({ hostname, hash: u.hash }), null);
  for (const hash of ['', '#demo=', '#demo=%7B%7D', '#demo=%', '#other']) assert.equal(readDemoSession({ hostname: 'demo.mamarbz.com', hash }), null, hash);
});
