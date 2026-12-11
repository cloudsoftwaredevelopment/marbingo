// One-time sign-out codes: an agent can only sign out of the tablet app with a code a manager made for them
// (docs/tracking-api.md "Sign-out codes"). Pure helpers; the routes do the storage. Only an HMAC of the code is
// stored, keyed from JWT_SECRET like lib/signedUrl.js.
const crypto = require('crypto');

const TTL_MS = 30 * 60000;
const MAX_ATTEMPTS = 5;
const MAX_PER_HOUR = 10; // codes made for one agent
const RETRY_MS = 120000; // a lost response: the same code is accepted again this long after it was used
const DIGITS = 6;

const key = () => crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev-secret').update('signout-code').digest();

function generateCode(randomInt = crypto.randomInt) {
  return String(randomInt(0, 10 ** DIGITS)).padStart(DIGITS, '0');
}

// Bound to the agent, so one agent's code can never sign out another.
const hashCode = (code, agentId) => crypto.createHmac('sha256', key()).update(`${agentId}:${code}`).digest('base64url');

function codeMatches(hash, code, agentId) {
  if (typeof hash !== 'string' || typeof code !== 'string') return false;
  const want = Buffer.from(hash);
  const got = Buffer.from(hashCode(code, agentId));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// "482 913", "482-913" → "482913". Anything that isn't exactly 6 digits → null.
function normalizeInput(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const s = String(raw).replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${DIGITS}}$`).test(s) ? s : null;
}

const ms = (v) => (v instanceof Date ? v.getTime() : v ? new Date(v).getTime() : null);

// used | locked | revoked | expired | active
function codeStatus(row, now = new Date()) {
  if (row.usedAt) return 'used';
  if (row.attempts >= MAX_ATTEMPTS) return 'locked';
  if (row.revokedAt) return 'revoked';
  if (ms(row.expiresAt) <= now.getTime()) return 'expired';
  return 'active';
}

const DISCARD_KEYS = ['orders', 'visits', 'points', 'other'];

// What a forced sign-out threw away on the tablet: { orders, visits, points, other } as small integers, or null.
function sanitizeDiscarded(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const k of DISCARD_KEYS) {
    const n = raw[k];
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[k] = Math.min(100000, Math.round(n));
  }
  return Object.keys(out).length ? out : null;
}

module.exports = {
  TTL_MS, MAX_ATTEMPTS, MAX_PER_HOUR, RETRY_MS, DIGITS,
  generateCode, hashCode, codeMatches, normalizeInput, codeStatus, sanitizeDiscarded,
};
