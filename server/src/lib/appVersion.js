// Which tablet app build each user runs. App 0.16+ sends X-App-Version-Code / -Name / X-App-Device on every API
// call; authenticate() keeps the latest on the user row (users.app_*), at most one write per user every 10 min
// unless the build or tablet changed. Shown on web Admin → Users and on the Ecosystem Map.
const fs = require('fs/promises');
const path = require('path');

const REFRESH_MS = 10 * 60 * 1000;
// downloads/latest.json is written by scripts/release-apk.sh (and the server's release script).
const MANIFEST = path.join(__dirname, '..', '..', '..', 'downloads', 'latest.json');

// Printable ASCII only, trimmed and capped; null when empty.
function clean(v, max) {
  const s = String(v == null ? '' : v).replace(/[^\x20-\x7e]/g, ' ').replace(/ +/g, ' ').trim().slice(0, max).trim();
  return s || null;
}

// { code, name, device } from request headers, or null when absent or not a sane build number.
function parseAppHeaders(headers) {
  const raw = headers && headers['x-app-version-code'];
  if (raw == null || !/^\d{1,7}$/.test(String(raw).trim())) return null;
  const code = Number(String(raw).trim());
  if (code < 1) return null;
  return { code, name: clean(headers['x-app-version-name'], 24), device: clean(headers['x-app-device'], 80) };
}

function needsWrite(user, app, now) {
  return user.appVersionCode !== app.code || user.appVersionName !== app.name || user.appDevice !== app.device
    || !user.appSeenAt || now - new Date(user.appSeenAt) >= REFRESH_MS;
}

async function noteAppVersion(prisma, user, headers, now = new Date()) {
  const app = parseAppHeaders(headers);
  if (!app || !needsWrite(user, app, now)) return false;
  await prisma.user.update({
    where: { id: user.id },
    data: { appVersionCode: app.code, appVersionName: app.name, appDevice: app.device, appSeenAt: now },
  });
  return true;
}

// The user's last reported build, for API responses (null when never reported).
const appRef = (u) => (u && u.appVersionCode != null
  ? { versionCode: u.appVersionCode, versionName: u.appVersionName, device: u.appDevice, seenAt: u.appSeenAt }
  : null);

// The published build (downloads/latest.json), or null when nothing is published.
async function readManifest(file = MANIFEST) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

module.exports = { parseAppHeaders, needsWrite, noteAppVersion, appRef, readManifest, clean, REFRESH_MS };
