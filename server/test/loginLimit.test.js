const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createLoginLimit, network, waitText, MAX_KEYS } = require('../src/lib/loginLimit');

const MIN = 60000;
const clock = () => { const c = { t: 1e12 }; c.now = () => c.t; return c; };
const wrong = (l, n, email = 'a@x.ph', ip = '1.1.1.1') => { for (let i = 0; i < n; i++) l.count(email, ip); };

test('5 wrong passwords block that account on that network for 15 minutes', () => {
  const c = clock(); const l = createLoginLimit(c);
  wrong(l, 4); assert.equal(l.blockedFor('a@x.ph', '1.1.1.1'), 0); assert.equal(l.triesLeft('a@x.ph', '1.1.1.1'), 1);
  c.t += 10 * MIN; wrong(l, 1);
  assert.equal(l.blockedFor('a@x.ph', '1.1.1.1'), 15 * MIN); // counted from the last try
  assert.equal(l.blockedFor('b@x.ph', '1.1.1.1'), 0); // a colleague in the same office
  assert.equal(l.blockedFor('a@x.ph', '2.2.2.2'), 0); // the owner elsewhere
  c.t += 15 * MIN; assert.equal(l.blockedFor('a@x.ph', '1.1.1.1'), 0); assert.equal(l.triesLeft('a@x.ph', '1.1.1.1'), 5);
});

test('old mistakes expire and a right password starts over', () => {
  const c = clock(); const l = createLoginLimit(c);
  wrong(l, 4); c.t += 15 * MIN; wrong(l, 4); assert.equal(l.blockedFor('a@x.ph', '1.1.1.1'), 0);
  l.count('a@x.ph', '1.1.1.1')(); assert.equal(l.triesLeft('a@x.ph', '1.1.1.1'), 5);
});

test('right passwords never use up the shared limits', () => {
  const l = createLoginLimit(clock());
  for (let i = 0; i < 200; i++) l.count('a@x.ph', '1.1.1.1')();
  assert.equal(l.blockedFor('a@x.ph', '1.1.1.1'), 0); assert.equal(l.blockedFor('b@x.ph', '1.1.1.1'), 0);
});

test('one network trying many accounts, and one account from many networks', () => {
  const l = createLoginLimit(clock());
  for (let i = 0; i < 30; i++) l.count(`u${i}@x.ph`, '1.1.1.1');
  assert.ok(l.blockedFor('new@x.ph', '1.1.1.1')); assert.equal(l.blockedFor('new@x.ph', '2.2.2.2'), 0);
  for (let i = 0; i < 50; i++) l.count('boss@x.ph', `9.9.${i}.1`);
  assert.equal(l.blockedFor('boss@x.ph', '3.3.3.3'), 60 * MIN);
  l.forget('boss@x.ph'); assert.equal(l.blockedFor('boss@x.ph', '3.3.3.3'), 0); // new password set by a manager
});

test('IPv6 counts per /64 and IPv4 per address', () => {
  assert.equal(network('2a02:c207:2370:7670::1'), network('2a02:c207:2370:7670:aaaa:bbbb:cccc:dddd'));
  assert.notEqual(network('2a02:c207:2370:7670::1'), network('2a02:c207:2370:7671::1'));
  assert.equal(network('2001:db8::1'), network('2001:0db8:0:0:1::9'));
  assert.equal(network('::ffff:1.2.3.4'), '1.2.3.4'); assert.equal(network(undefined), '');
});

test('memory stays bounded', () => {
  const l = createLoginLimit(clock());
  for (let i = 0; i < 4000; i++) l.count(`u${i}@x.ph`, `10.${i >> 8}.${i & 255}.1`);
  assert.ok(l.size() <= MAX_KEYS + 3);
});

test('message', () => { assert.equal(waitText(15 * MIN), 'Too many wrong passwords. Try again in 15 minutes.'); assert.equal(waitText(500), 'Too many wrong passwords. Try again in 1 minute.'); });

test('POST /login: counts down, blocks even the right password, treats unknown emails the same', async (t) => {
  process.env.JWT_SECRET = 'test'; process.env.JWT_REFRESH_SECRET = 'test';
  const boss = { id: 1, email: 'boss@x.ph', active: true, role: 'MANAGER', tokenVersion: 0, passwordHash: bcrypt.hashSync('right-password', 4) };
  let down = false;
  const db = path.join(__dirname, '..', 'src', 'db.js');
  require.cache[require.resolve(db)] = { id: db, filename: db, loaded: true, exports: { user: { findUnique: async ({ where }) => { if (down) throw new Error('database down'); return where.email === boss.email ? boss : null; } } } };
  const warn = t.mock.method(console, 'warn', () => {});
  const app = require('express')(); app.set('trust proxy', 1); app.use(require('express').json()); app.use('/a', require('../src/routes/auth'));
  app.use((err, req, res, next) => res.status(500).json({ error: err.message })); // eslint-disable-line no-unused-vars
  const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r)); t.after(() => srv.close());
  const post = async (email, password, ip) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/a/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ email, password }) }); return { status: r.status, retry: r.headers.get('retry-after'), body: await r.json() }; };

  const run = async (email, ip) => { const out = []; for (let i = 0; i < 6; i++) out.push(await post(email, 'wrong', ip)); return out; };
  const known = await run('boss@x.ph', '5.5.5.5');
  assert.deepEqual(known.map((r) => r.status), [401, 401, 401, 401, 429, 429]);
  assert.equal(known[0].body.error, 'Email or password is incorrect.');
  assert.equal(known[2].body.error, 'Email or password is incorrect. 2 tries left.');
  assert.equal(known[3].body.error, 'Email or password is incorrect. 1 try left.');
  assert.equal(known[4].body.error, 'Too many wrong passwords. Try again in 15 minutes.');
  assert.equal(known[4].retry, '900');
  assert.equal(warn.mock.callCount(), 1); // logged once, not on every try during the block
  const unknown = await run('nobody@x.ph', '6.6.6.6');
  assert.deepEqual(unknown.map((r) => [r.status, r.body.error]), known.map((r) => [r.status, r.body.error]));

  assert.equal((await post(' BOSS@x.ph ', 'right-password', '5.5.5.5')).status, 429); // capitals and spaces don't get around it
  assert.equal((await post('boss@x.ph', 'right-password', '1.2.3.4, 5.5.5.5')).status, 429); // nor does a faked X-Forwarded-For
  const ok = await post('boss@x.ph', 'right-password', '7.7.7.7');
  assert.equal(ok.status, 200); assert.ok(ok.body.accessToken); assert.equal(ok.body.user.passwordHash, undefined);

  down = true;
  for (let i = 0; i < 8; i++) assert.equal((await post('boss@x.ph', 'right-password', '4.4.4.4')).status, 500);
  down = false;
  assert.equal((await post('boss@x.ph', 'right-password', '4.4.4.4')).status, 200); // an outage doesn't block anyone

  const burst = await Promise.all(Array.from({ length: 20 }, () => post('boss@x.ph', 'wrong', '8.8.4.4')));
  assert.equal(burst.filter((r) => r.status === 401).length, 4); // parallel guesses can't get past the limit
});
