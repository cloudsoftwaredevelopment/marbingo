// The tablet app build each user last reported (app 0.16+ sends it with every call), compared with the published
// build from GET /api/app/latest. Users carry appVersionCode/appVersionName/appDevice/appSeenAt; the map's /live
// rows carry the same as `app: { versionCode, versionName, device, seenAt }`.

/** `app` from a user row (Admin → Users) or a /live row; null when never reported. */
export function appOf(u) {
  if (!u) return null;
  if (u.app !== undefined) return u.app;
  return u.appVersionCode != null
    ? { versionCode: u.appVersionCode, versionName: u.appVersionName, device: u.appDevice, seenAt: u.appSeenAt }
    : null;
}

/** "0.16" from "0.16-staging" (the build tablets install); other suffixes such as -debug stay visible. */
export function shortVersion(app) {
  if (!app) return '';
  const name = (app.versionName || '').replace(/-staging$/, '');
  return name || String(app.versionCode);
}

const seenFmt = (d) => new Date(d).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

/** Badge for a user's app: { text, tone (badge class), title }. `latest` = GET /api/app/latest body (or null). */
export function appStatus(app, latest) {
  if (!app) {
    return {
      text: 'Not reported', tone: 'badge-none',
      title: 'This tablet has not reported its version: it runs 0.15 or older, or has not been used since 0.16 came out.',
    };
  }
  const v = 'v' + shortVersion(app);
  const title = [app.device, app.seenAt ? 'last seen ' + seenFmt(app.seenAt) : null].filter(Boolean).join(' · ');
  if (latest && app.versionCode < (latest.minVersionCode || 0)) return { text: v + ' · must update', tone: 'badge-out', title };
  if (latest && app.versionCode < latest.versionCode) return { text: v + ' · update available', tone: 'badge-low', title };
  return { text: v, tone: 'badge-in', title };
}
