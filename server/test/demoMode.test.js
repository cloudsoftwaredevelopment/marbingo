const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isBlocked } = require('../src/lib/demoMode');

test('the demo refuses account changes only', () => {
  for (const [m, p] of [['PUT', '/api/profile'], ['PUT', '/api/profile/password'], ['PUT', '/API/Profile/password/'], ['POST', '/api/profile/photo'], ['POST', '/api/users'], ['PUT', '/api/users/1']]) assert.equal(isBlocked(m, p), true, m + p);
  for (const [m, p] of [['GET', '/api/profile'], ['GET', '/api/users'], ['POST', '/api/auth/login'], ['POST', '/api/orders'], ['PUT', '/api/items/1'], ['PUT', '/api/settings']]) assert.equal(isBlocked(m, p), false, m + p);
});

test('seeding a live server is refused before it touches the database', () => {
  const env = { ...process.env, NODE_ENV: 'production', DEMO_MODE: '', DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none' };
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'prisma', 'seed.js')], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing to seed/);
});
