// Limits wrong passwords on POST /api/auth/login. Counts live in memory: PM2 runs one instance (see lib/liveHub.js), and a
// restart only clears the blocks. Unknown emails count the same way, so the answers never reveal which accounts exist.
const MIN = 60 * 1000;

// max = wrong passwords allowed. Reaching it blocks for windowMs from that last try; otherwise the count expires after windowMs.
const RULES = {
  pair: { max: 5, windowMs: 15 * MIN }, // one account from one network: the limit people meet
  ip: { max: 30, windowMs: 15 * MIN }, // one network trying many accounts (an office shares one address, so not too low)
  email: { max: 50, windowMs: 60 * MIN }, // one account from many networks
};
const MAX_KEYS = 5000;

// One address per IPv4, one /64 per IPv6 (a home or attacker gets a whole /64).
function network(ip) {
  const s = String(ip || '').toLowerCase().split('%')[0];
  const v4 = s.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return v4[1];
  const [head, tail] = s.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':');
}

function createLoginLimit({ now = Date.now, rules = RULES } = {}) {
  const seen = new Map(); // key -> { count, until }

  const keysOf = (email, ip) => {
    const e = String(email).slice(0, 200);
    const n = network(ip);
    return { pair: `pair|${e}|${n}`, ip: `ip|${n}`, email: `email|${e}` };
  };
  const live = (key) => {
    const x = seen.get(key);
    if (x && x.until <= now()) { seen.delete(key); return undefined; }
    return x;
  };
  function sweep() {
    for (const key of [...seen.keys()]) live(key);
    for (const key of seen.keys()) { if (seen.size <= MAX_KEYS) break; seen.delete(key); } // oldest first
  }

  // Milliseconds left of a block, or 0.
  function blockedFor(email, ip) {
    const keys = keysOf(email, ip);
    return Math.max(0, ...Object.keys(rules).map((r) => { const x = live(keys[r]); return x && x.count >= rules[r].max ? x.until - now() : 0; }));
  }

  // Call before checking the password, so parallel guesses can't get past the limit. Returns undo() for a right password.
  function count(email, ip) {
    if (seen.size >= MAX_KEYS) sweep();
    const keys = keysOf(email, ip);
    for (const r of Object.keys(rules)) {
      const x = live(keys[r]) || { count: 0, until: now() + rules[r].windowMs };
      x.count += 1;
      if (x.count >= rules[r].max) x.until = now() + rules[r].windowMs;
      seen.set(keys[r], x);
    }
    return () => {
      seen.delete(keys.pair);
      for (const r of ['ip', 'email']) { const x = live(keys[r]); if (x) x.count -= 1; }
    };
  }

  // Tries left before the account is blocked on this network.
  const triesLeft = (email, ip) => Math.max(0, rules.pair.max - (live(keysOf(email, ip).pair)?.count || 0));

  // A manager set a new password: the person can sign in at once.
  function forget(email) {
    const e = String(email).slice(0, 200);
    for (const key of [...seen.keys()]) if (key === `email|${e}` || key.startsWith(`pair|${e}|`)) seen.delete(key);
  }

  return { blockedFor, count, triesLeft, forget, size: () => seen.size };
}

const waitText = (ms) => { const m = Math.max(1, Math.ceil(ms / MIN)); return `Too many wrong passwords. Try again in ${m} minute${m === 1 ? '' : 's'}.`; };

module.exports = { createLoginLimit, network, waitText, RULES, MAX_KEYS, loginLimit: createLoginLimit() };
