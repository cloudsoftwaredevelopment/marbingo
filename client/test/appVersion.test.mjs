import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOf, shortVersion, appStatus } from '../src/lib/appVersion.js';

const latest = { versionCode: 16, versionName: '0.16', minVersionCode: 16 };
const user = (code, name) => ({ appVersionCode: code, appVersionName: name, appDevice: 'Samsung SM-T225, Android 13', appSeenAt: '2026-12-17T06:00:00Z' });

test('appOf reads user rows and /live rows', () => {
  assert.equal(appOf({ appVersionCode: null }), null);
  assert.equal(appOf({ app: null }), null);
  assert.deepEqual(appOf(user(16, '0.16-staging')), { versionCode: 16, versionName: '0.16-staging', device: 'Samsung SM-T225, Android 13', seenAt: '2026-12-17T06:00:00Z' });
  assert.deepEqual(appOf({ app: { versionCode: 17 } }), { versionCode: 17 });
});

test('shortVersion hides the staging suffix only', () => {
  assert.equal(shortVersion({ versionCode: 16, versionName: '0.16-staging' }), '0.16');
  assert.equal(shortVersion({ versionCode: 16, versionName: '0.16-debug' }), '0.16-debug');
  assert.equal(shortVersion({ versionCode: 16, versionName: null }), '16');
});

test('appStatus compares with the published build', () => {
  assert.equal(appStatus(null, latest).text, 'Not reported');
  assert.equal(appStatus(null, latest).tone, 'badge-none');
  const cur = appStatus(appOf(user(16, '0.16-staging')), latest);
  assert.equal(cur.text, 'v0.16');
  assert.equal(cur.tone, 'badge-in');
  assert.match(cur.title, /^Samsung SM-T225, Android 13 · last seen Dec 17, 2026/);
  assert.equal(appStatus(appOf(user(15, '0.15')), latest).text, 'v0.15 · must update');
  assert.equal(appStatus(appOf(user(15, '0.15')), latest).tone, 'badge-out');
  assert.equal(appStatus(appOf(user(15, '0.15')), { ...latest, minVersionCode: 13 }).text, 'v0.15 · update available');
  assert.equal(appStatus(appOf(user(17, '0.17')), latest).text, 'v0.17'); // newer than published (test build)
  assert.equal(appStatus(appOf(user(15, '0.15')), null).text, 'v0.15'); // nothing published: no verdict
});
