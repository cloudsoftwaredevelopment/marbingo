// The Google Play app (office/) opens this site with ?app=office. Google's reviewers sign in to a separate demo server with
// made-up data: an address ending in @demo.mamarbz.com signs in there instead of here.
import axios from 'axios';
import { REFRESH_KEY, TOKEN_KEY, USER_KEY } from './api.js';

export const DEMO_HOST = 'demo.mamarbz.com';
const HASH = '#demo=';

// Remembered for this tab only: the Play app shares its storage with Chrome, so localStorage would leak into the browser.
function detect() {
  try {
    if (new URLSearchParams(window.location.search).get('app') === 'office') window.sessionStorage.setItem('mb_app', 'office');
    return window.sessionStorage.getItem('mb_app') === 'office';
  } catch { return false; }
}
export const inPlayApp = detect();

export const isDemoEmail = (email) => String(email).trim().toLowerCase().endsWith(`@${DEMO_HOST}`);
export const belongsOnDemo = (email, host = window.location.hostname) => host !== DEMO_HOST && isDemoEmail(email);

export const demoUrl = (session, office = inPlayApp) =>
  `https://${DEMO_HOST}/${office ? '?app=office' : ''}${HASH}${encodeURIComponent(JSON.stringify(session))}`;

// Only the demo server accepts a session from the address bar, so a link can never sign anyone in to the real site.
export function readDemoSession({ hostname, hash }) {
  if (hostname !== DEMO_HOST || !hash.startsWith(HASH)) return null;
  try {
    const s = JSON.parse(decodeURIComponent(hash.slice(HASH.length)));
    return s && s.accessToken && s.refreshToken && s.user ? s : null;
  } catch { return null; }
}

export async function goToDemo(email, password) {
  const { data } = await axios.post(`https://${DEMO_HOST}/api/auth/login`, { email, password });
  window.location.assign(demoUrl(data));
}

// Runs before the app starts (main.jsx).
export function takeDemoSession() {
  const s = readDemoSession(window.location);
  if (!s) return;
  localStorage.setItem(TOKEN_KEY, s.accessToken);
  localStorage.setItem(REFRESH_KEY, s.refreshToken);
  localStorage.setItem(USER_KEY, JSON.stringify(s.user));
  window.history.replaceState(null, '', '/');
}
