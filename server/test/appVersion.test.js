const test = require('node:test');
const assert = require('node:assert');
const { parseAppHeaders, needsWrite, noteAppVersion, appRef, REFRESH_MS } = require('../src/lib/appVersion');

const h = (code, name = '0.16-staging', device = 'Samsung SM-T225, Android 13') => ({
  'x-app-version-code': code, 'x-app-version-name': name, 'x-app-device': device,
});

test('parseAppHeaders reads the build and cleans the text', () => {
  assert.deepStrictEqual(parseAppHeaders(h('16')), { code: 16, name: '0.16-staging', device: 'Samsung SM-T225, Android 13' });
  assert.deepStrictEqual(parseAppHeaders(h(' 16 ', '', '')), { code: 16, name: null, device: null });
  assert.strictEqual(parseAppHeaders({}), null);
  assert.strictEqual(parseAppHeaders(h('0')), null);
  assert.strictEqual(parseAppHeaders(h('-3')), null);
  assert.strictEqual(parseAppHeaders(h('16.5')), null);
  assert.strictEqual(parseAppHeaders(h('99999999')), null);
  assert.strictEqual(parseAppHeaders(h('16', '0.16', 'Tab\u0000\u00e9 A7 ' + 'x'.repeat(200))).device.length, 80);
  assert.strictEqual(parseAppHeaders(h('16', '0.16', 'Tab\u00e9  A7')).device, 'Tab A7');
});

test('needsWrite only when the build or tablet changed, or 10 minutes passed', () => {
  const now = new Date('2026-12-17T06:00:00Z');
  const app = { code: 16, name: '0.16', device: 'Tab' };
  const seen = { appVersionCode: 16, appVersionName: '0.16', appDevice: 'Tab', appSeenAt: new Date(now - 60000) };
  assert.strictEqual(needsWrite(seen, app, now), false);
  assert.strictEqual(needsWrite({ ...seen, appSeenAt: new Date(now - REFRESH_MS) }, app, now), true);
  assert.strictEqual(needsWrite({ ...seen, appVersionCode: 15 }, app, now), true);
  assert.strictEqual(needsWrite({ ...seen, appDevice: 'Other tab' }, app, now), true);
  assert.strictEqual(needsWrite({ appVersionCode: null, appSeenAt: null }, app, now), true);
});

test('noteAppVersion writes once and skips repeats', async () => {
  const writes = [];
  const prisma = { user: { update: async (q) => { writes.push(q); return q; } } };
  const now = new Date('2026-12-17T06:00:00Z');
  assert.strictEqual(await noteAppVersion(prisma, { id: 4, appVersionCode: null }, h('16'), now), true);
  assert.deepStrictEqual(writes[0], {
    where: { id: 4 },
    data: { appVersionCode: 16, appVersionName: '0.16-staging', appDevice: 'Samsung SM-T225, Android 13', appSeenAt: now },
  });
  const user = { id: 4, appVersionCode: 16, appVersionName: '0.16-staging', appDevice: 'Samsung SM-T225, Android 13', appSeenAt: now };
  assert.strictEqual(await noteAppVersion(prisma, user, h('16'), new Date(now.getTime() + 5000)), false);
  assert.strictEqual(await noteAppVersion(prisma, user, {}, now), false); // web browsers send nothing
  assert.strictEqual(writes.length, 1);
});

test('appRef', () => {
  assert.strictEqual(appRef({ appVersionCode: null }), null);
  assert.deepStrictEqual(appRef({ appVersionCode: 16, appVersionName: '0.16', appDevice: 'Tab', appSeenAt: 'x' }),
    { versionCode: 16, versionName: '0.16', device: 'Tab', seenAt: 'x' });
});
