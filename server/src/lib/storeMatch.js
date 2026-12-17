// Duplicate-store detection: is the store someone is adding (or a pair on the office Review list)
// probably the same shop as another one? Pure, no DB.
// The tablet runs a port of this offline (android core StoreMatch.kt) before saving a new store.
// Both must pass docs/store-match-vectors.json: change the vectors first, then both implementations.
const { haversine, STORE_MATCH_M } = require('./tracking');

// Words that say what kind of shop it is, or how people address the owner, not which shop it is:
// "Aling Nena's Sari-Sari Store" and "Nena Store" are the same shop.
const FILLER = new Set([
  'store', 'stores', 'shop', 'sari', 'sarisari', 'tindahan', 'mini', 'mart', 'minimart', 'grocery', 'groceries',
  'general', 'merchandise', 'enterprise', 'enterprises', 'trading', 'variety', 'the', 'and', 'ng', 'ni', 'sa', 'kay',
  'aling', 'mang', 'manang', 'manong', 'tita', 'tito', 'ate', 'kuya', 'lola', 'lolo', 'nanay', 'tatay',
]);

// The words of a store name that tell shops apart: lower case, accents and punctuation removed, possessive 's
// dropped, filler words left out (all of them kept when the name is nothing but filler).
function tokens(name) {
  const s = String(name || '').toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '')
    .replace(/['’]s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) return [];
  const all = s.split(' ');
  const kept = all.filter((t) => !FILLER.has(t));
  return kept.length ? kept : all;
}

// True when b is a one-letter typo of a (one letter added, removed or changed).
function oneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (s.length === l.length) i++;
    j++;
  }
  return edits + (l.length - j) <= 1;
}

// One typo is allowed when both words have 4+ letters and one has 5+ ("nenas" / "nena"), so short
// names that differ by a letter ("nena" / "nina") stay different shops.
const close = (a, b) => a === b
  || (Math.min(a.length, b.length) >= 4 && Math.max(a.length, b.length) >= 5 && oneEdit(a, b));

// 'same' (every word matches), 'similar' (all words of the shorter name, or at least half of the longer one's,
// or one name written inside the other), or null.
const nameMatch = (a, b) => tokensMatch(tokens(a), tokens(b));

function tokensMatch(ta, tb) {
  if (!ta.length || !tb.length) return null;
  const [s, l] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const used = new Set();
  let hits = 0;
  for (const t of s) {
    const k = l.findIndex((u, idx) => !used.has(idx) && close(t, u));
    if (k >= 0) { used.add(k); hits++; }
  }
  const ja = ta.join('');
  const jb = tb.join('');
  if (ja === jb || (hits === l.length && s.length === l.length)) return 'same';
  if (hits && (hits === s.length || hits * 2 >= l.length)) return 'similar';
  if (Math.min(ja.length, jb.length) >= 4 && (ja.includes(jb) || jb.includes(ja))) return 'similar';
  return null;
}

// Last 10 digits of a phone number ("+63 917…" and "0917…" agree), or null below 7 digits.
function phoneKey(p) {
  const d = String(p || '').replace(/\D+/g, '');
  return d.length >= 7 ? d.slice(-10) : null;
}

const pinned = (c) => c && Number.isFinite(c.lat) && Number.isFinite(c.lng);

// Normalised name words and phone per store object, worked out once (duplicatePairs compares every pair).
const cache = new WeakMap();
function keys(c) {
  let k = cache.get(c);
  if (!k || k.name !== c.name || k.rawPhone !== c.phone) {
    k = { name: c.name, rawPhone: c.phone, tokens: tokens(c.name), phone: phoneKey(c.phone) };
    cache.set(c, k);
  }
  return k;
}

// How two stores (or a draft and a store) resemble each other: { name, phone, distanceM }.
function compare(a, b) {
  const ka = keys(a);
  const kb = keys(b);
  return {
    name: tokensMatch(ka.tokens, kb.tokens),
    phone: !!ka.phone && ka.phone === kb.phone,
    distanceM: pinned(a) && pinned(b) ? Math.round(haversine(a.lat, a.lng, b.lat, b.lng)) : null,
  };
}

const near = (r) => r.distanceM != null && r.distanceM <= STORE_MATCH_M;
const score = (r) => (r.name === 'same' ? 4 : r.name === 'similar' ? 2 : 0) + (r.phone ? 3 : 0) + (near(r) ? 1 : 0);
const order = (x, y) => score(y) - score(x) || (x.distanceM ?? Infinity) - (y.distanceM ?? Infinity);

// Stores that may be the shop being added: a similar name or the same phone anywhere, or any store within
// STORE_MATCH_M of the draft's pin (the agent is standing at the shop). Best matches first.
function findMatches(draft, stores, limit = 5) {
  const out = [];
  for (const store of stores) {
    if (draft.id != null && store.id === draft.id) continue;
    const r = compare(draft, store);
    if (r.name || r.phone || near(r)) out.push({ store, ...r });
  }
  return out.sort(order).slice(0, limit);
}

// Pairs of stores that look like one shop, for the office Review list: a similar name or the same phone.
// Being close alone is not enough (market stalls sit side by side). O(n²): fine for a few thousand stores.
function duplicatePairs(stores, limit = 100) {
  const out = [];
  for (let i = 0; i < stores.length; i++) {
    for (let j = i + 1; j < stores.length; j++) {
      const r = compare(stores[i], stores[j]);
      if (r.name || r.phone) out.push({ a: stores[i], b: stores[j], ...r });
    }
  }
  return out.sort(order).slice(0, limit);
}

module.exports = { FILLER, tokens, nameMatch, phoneKey, compare, near, findMatches, duplicatePairs };
