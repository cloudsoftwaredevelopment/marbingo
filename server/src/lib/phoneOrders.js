// Phone orders (0.18): a store calls, texts or messages the agent to order. Pure helpers, no DB.
// Labelled only, never blocked (docs/field-api.md → Phone orders).
const { mergeLines } = require('./orders');
const { parseRequest } = require('./orderTerms');
const { haversine, STORE_MATCH_M } = require('./tracking');

const CONTACT_VIA = ['call', 'text', 'viber', 'messenger'];
const NAME_MAX = 80;
const WINDOW_MS = 10 * 60 * 1000;
const MSG_NAME = 'Say who ordered.';
const MSG_VIA = 'Pick how they ordered: call, text, Viber or Messenger.';
const MSG_LONG = `Keep who ordered under ${NAME_MAX} characters.`;

/** The contact part of a phone order. → { contactName, contactVia } | { error, fields } */
function parseContact(o) {
  const name = typeof (o && o.contactName) === 'string' ? o.contactName.trim() : '';
  const fields = {};
  if (!name) fields.contactName = MSG_NAME;
  else if (name.length > NAME_MAX) fields.contactName = MSG_LONG;
  if (!CONTACT_VIA.includes(o && o.contactVia)) fields.contactVia = MSG_VIA;
  // Both problems are reported (the web form marks each field); `error` is the first one.
  if (fields.contactName || fields.contactVia) return { error: fields.contactName || fields.contactVia, fields };
  return { contactName: name, contactVia: o.contactVia };
}

/** Batch order source. No/`visit` → visit (contact fields ignored). → { source:'visit' } | { source:'phone', contactName, contactVia } | { error } */
function parseSource(o) {
  const s = o && o.source;
  if (s === undefined || s === null || s === '' || s === 'visit') return { source: 'visit' };
  if (s !== 'phone') return { error: 'Unknown order source.' };
  const c = parseContact(o);
  if (c.error) return { error: c.error };
  return { source: 'phone', contactName: c.contactName, contactVia: c.contactVia };
}

const posInt = (v) => (Number.isInteger(v) && v > 0 ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) && Number(v) > 0 ? Number(v) : null));

/** Body of POST /api/orders. → { value: { clientUuid, customerId, agentId, contactName, contactVia, lines, notes, asked } } | { error, fields } */
function validateBooking(body) {
  const b = body || {};
  const fields = {};
  const clientUuid = typeof b.clientUuid === 'string' ? b.clientUuid.trim() : '';
  if (!clientUuid || clientUuid.length > 64) fields.clientUuid = 'Missing order id.';
  const customerId = posInt(b.customerId);
  if (!customerId) fields.customerId = 'Pick a store.';
  const agentId = posInt(b.agentId);
  if (!agentId) fields.agentId = 'Pick the agent this order is for.';
  const contact = parseContact(b);
  if (contact.error) Object.assign(fields, contact.fields);
  const merged = mergeLines(b.lines);
  if (merged.error) fields.lines = merged.error;
  const asked = parseRequest(b);
  if (asked.error) fields.terms = asked.error;
  const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim() : null;
  if (Object.keys(fields).length) return { error: 'Check the highlighted fields.', fields };
  return {
    value: {
      clientUuid, customerId, agentId, contactName: contact.contactName, contactVia: contact.contactVia,
      lines: merged.lines, notes, asked,
    },
  };
}

/** The tracked point (`recordedAt`, lat, lng) nearest `orderedAt` within the window, or null. */
function nearestPoint(points, orderedAt, windowMs = WINDOW_MS) {
  const t = new Date(orderedAt).getTime();
  if (!Number.isFinite(t)) return null;
  let best = null;
  let bestGap = Infinity;
  for (const p of points || []) {
    const gap = Math.abs(new Date(p.recordedAt).getTime() - t);
    if (gap <= windowMs && gap < bestGap) { best = p; bestGap = gap; }
  }
  return best;
}

/** Where the agent was: { at, distanceM, atStore } or null (no point, or the store has no pin). */
function whereWasAgent(point, store) {
  if (!point || !store || store.lat == null || store.lng == null) return null;
  const d = haversine(point.lat, point.lng, store.lat, store.lng);
  return { at: point.recordedAt, distanceM: Math.round(d), atStore: d <= STORE_MATCH_M };
}

module.exports = { CONTACT_VIA, NAME_MAX, WINDOW_MS, parseContact, parseSource, validateBooking, nearestPoint, whereWasAgent };
