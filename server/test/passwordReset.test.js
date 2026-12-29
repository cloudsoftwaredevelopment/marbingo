// A manager resets someone's password (web Admin → Users → Reset password): PUT /api/users/:id { password }.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

test('PUT /users/:id { password }: new password works, old sessions end, the block is lifted, the tablet sign-out is logged', async (t) => {
  process.env.JWT_SECRET = 'test'; process.env.JWT_REFRESH_SECRET = 'test';
  const person = (id, role) => ({ id, role, email: `u${id}@x.ph`, firstName: 'A', lastName: 'B', active: true, tokenVersion: 0, passwordHash: bcrypt.hashSync('old-password', 4) });
  const users = [person(1, 'MANAGER'), person(2, 'CASHIER'), person(3, 'AGENT')];
  const events = [{ agentId: 3, type: 'signed_in', at: new Date('2026-12-01T00:00:00Z'), detail: {} }];
  const db = path.join(__dirname, '..', 'src', 'db.js');
  require.cache[require.resolve(db)] = { id: db, filename: db, loaded: true, exports: {
    user: {
      findUnique: async ({ where }) => { const u = users.find((x) => (where.id ? x.id === where.id : x.email === where.email)); return u ? { ...u } : null; },
      update: async ({ where, data }) => {
        const u = users.find((x) => x.id === where.id);
        const { tokenVersion, ...rest } = data;
        Object.assign(u, rest); if (tokenVersion) u.tokenVersion += tokenVersion.increment;
        return { ...u };
      },
    },
    deviceEvent: {
      findFirst: async ({ where }) => events.filter((e) => e.agentId === where.agentId).at(-1) || null,
      createMany: async ({ data }) => { events.push(...data); return { count: data.length }; },
    },
  } };
  t.mock.method(console, 'warn', () => {}); // the login limiter reports the block
  const app = require('express')(); app.use(require('express').json());
  app.use('/auth', require('../src/routes/auth')); app.use('/users', require('../src/routes/users'));
  const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r)); t.after(() => srv.close());
  const token = (id) => jwt.sign({ sub: id, tv: 0 }, 'test');
  const call = async (method, url, body, id) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, headers: { 'content-type': 'application/json', ...(id && { authorization: `Bearer ${token(id)}` }) }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const login = (password) => call('POST', '/auth/login', { email: 'u2@x.ph', password });

  for (let i = 0; i < 5; i++) await login('forgot-it');
  assert.equal((await login('old-password')).status, 429);
  assert.equal((await call('GET', '/auth/me', null, 2)).status, 200);

  assert.equal((await call('PUT', '/users/1', { password: 'new-password' }, 2)).status, 403); // managers only
  const short = await call('PUT', '/users/2', { password: 'short' }, 1);
  assert.equal(short.status, 400); assert.equal(short.body.fields.password, 'Use at least 8 characters.');
  assert.equal(users[1].tokenVersion, 0);

  const ok = await call('PUT', '/users/2', { password: 'new-password' }, 1);
  assert.equal(ok.status, 200); assert.equal(ok.body.user.passwordHash, undefined);
  assert.equal((await call('GET', '/auth/me', null, 2)).status, 401); // signed out everywhere
  assert.equal((await login('new-password')).status, 200); // and no longer blocked
  assert.equal((await login('old-password')).status, 401);
  assert.equal(events.length, 1); // only agents have a device log

  assert.equal((await call('PUT', '/users/3', { password: 'new-password' }, 1)).status, 200);
  assert.deepEqual([events[1].type, events[1].detail], ['signed_out', { reason: 'password_reset' }]);
});
