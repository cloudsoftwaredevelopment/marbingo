import axios from 'axios';

// Tokens live in localStorage under these keys.
export const TOKEN_KEY = 'mb_token';
export const REFRESH_KEY = 'mb_refresh';
export const USER_KEY = 'mb_user';

const api = axios.create({ baseURL: '/api' });

api.interceptors.request.use((config) => {
  const t = localStorage.getItem(TOKEN_KEY);
  if (t) config.headers.Authorization = `Bearer ${t}`;
  return config;
});

let refreshing = null;
let onLogout = () => {};
export function setLogoutHandler(fn) { onLogout = fn; }

export const getAccessToken = () => localStorage.getItem(TOKEN_KEY);

// fatal = the session is gone (already logged out); otherwise a transient failure.
export class RefreshError extends Error {
  constructor(message, fatal) {
    super(message);
    this.name = 'RefreshError';
    this.fatal = !!fatal;
  }
}

// One refresh at a time, shared by the 401 interceptor and the live stream.
export function refreshAccessToken() {
  if (refreshing) return refreshing;
  const run = async () => {
    const refresh = localStorage.getItem(REFRESH_KEY);
    if (!refresh) { onLogout(); throw new RefreshError('No refresh token', true); }
    let data;
    try {
      ({ data } = await axios.post('/api/auth/refresh', { refreshToken: refresh }));
    } catch (e) {
      const st = e?.response?.status;
      if (st === 401 || st === 403) { onLogout(); throw new RefreshError('Session expired', true); }
      throw new RefreshError('Could not refresh the session', false);
    }
    localStorage.setItem(TOKEN_KEY, data.accessToken);
    if (data.refreshToken) localStorage.setItem(REFRESH_KEY, data.refreshToken);
    return data.accessToken;
  };
  const p = run().finally(() => { if (refreshing === p) refreshing = null; });
  refreshing = p;
  return p;
}

// On 401, try one refresh, then replay the request; otherwise log out.
api.interceptors.response.use(
  (r) => r,
  async (error) => {
    const original = error.config;
    const refresh = localStorage.getItem(REFRESH_KEY);
    if (error.response?.status === 401 && refresh && !original._retry && !original.url.startsWith('/auth/')) {
      original._retry = true;
      try {
        await refreshAccessToken();
      } catch {
        return Promise.reject(error); // fatal case already logged out
      }
      return api(original);
    } else if (error.response?.status === 401 && !original.url.startsWith('/auth/login')) {
      onLogout();
    }
    return Promise.reject(error);
  }
);

// Pulls a readable message and per-field errors out of an axios error.
export function apiError(err) {
  const d = err?.response?.data || {};
  return { message: d.error || 'Something went wrong. Try again.', fields: d.fields || {} };
}

export default api;
