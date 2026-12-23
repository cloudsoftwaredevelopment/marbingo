// The Play app (office/) opens this site, so its manifest, icons and offline page must exist, and no demo login may ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const client = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = (f) => path.join(client, 'public', f);
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('manifest icons exist at the size they claim', () => {
  const m = JSON.parse(fs.readFileSync(pub('manifest.webmanifest'), 'utf8'));
  assert.equal(m.start_url, '/');
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  for (const i of m.icons) {
    const png = fs.readFileSync(pub(i.src.slice(1)));
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, i.sizes, i.src);
  }
});

test('the service worker only handles page loads and leaves the API and files alone', async () => {
  const on = {};
  const cached = { offline: true };
  const src = fs.readFileSync(pub('sw.js'), 'utf8');
  const self = { addEventListener: (k, f) => { on[k] = f; }, skipWaiting() {}, clients: { claim() {} } };
  let net = async () => 'from the server';
  new Function('self', 'caches', 'fetch', 'Response', 'Request', src)(self, { match: async (u) => (u === '/offline.html' ? cached : undefined) }, (r) => net(r), { error: () => 'error' }, class {});
  const load = (p, mode = 'navigate') => { let r; on.fetch({ request: { mode, url: `https://shop.test${p}` }, respondWith: (x) => { r = x; } }); return r; };
  for (const p of ['/api/items', '/uploads/a.jpg', '/downloads/app.apk', '/agent']) assert.equal(load(p), undefined, p);
  assert.equal(load('/assets/index.js', 'no-cors'), undefined);
  assert.equal(await load('/orders'), 'from the server');
  net = async () => { throw new TypeError('offline'); };
  assert.equal(await load('/orders'), cached);
  assert.ok(fs.existsSync(pub('offline.html')));
});

test('no demo password in the web app', () => {
  for (const f of [...files(path.join(client, 'src')), ...files(path.join(client, 'public'))]) {
    assert.ok(!fs.readFileSync(f).includes('marbingo123'), f);
  }
});

test('the privacy and deletion pages Google Play links to are filled in', () => {
  for (const f of ['privacy.html', 'delete-account.html']) {
    const page = fs.readFileSync(pub(f), 'utf8');
    assert.deepEqual(page.match(/__[A-Z_]+__/g) || [], [], `${f} still has blanks`);
    assert.match(page, /mailto:[^"?]+@/);
  }
});
