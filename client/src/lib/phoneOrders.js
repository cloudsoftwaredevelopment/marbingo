// Phone orders (0.18): a store calls, texts or messages to order. Labelled only; they deliver like any order.
import { priceQty } from './pricing.js';

export const VIA = [['call', 'Call'], ['text', 'Text'], ['viber', 'Viber'], ['messenger', 'Messenger']];
export const viaLabel = (v) => (VIA.find(([id]) => id === v) || [v, v || ''])[1];
export const isPhone = (o) => o?.source === 'phone';

const full = (u) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : '');

/** "By phone: Maria · Viber" (+ " · Booked by Ana (office)"), or '' for a visit order. */
export function sourceLine(o) {
  if (!isPhone(o)) return '';
  const who = [o.contactName, o.contactVia && viaLabel(o.contactVia)].filter(Boolean).join(' · ');
  let s = 'By phone' + (who ? ': ' + who : '');
  if (o.bookedBy) s += ` · Booked by ${full(o.bookedBy)} (office)`;
  return s;
}

/** Where the agent was when a phone order was booked on the tablet: text, or null when the server sent nothing. */
export function whereLabel(where, agentFirstName) {
  if (!where) return null;
  const name = agentFirstName || 'The agent';
  if (where.distanceM == null) return 'No location for that time';
  const d = where.distanceM;
  if (where.atStore) return `${name} was at the store (${Math.round(d)} m)`;
  return `${name} was ${d >= 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m'} from the store`;
}

/** Most an order may ask for: stock on hand when the block is on, otherwise unlimited (Infinity). */
export const capFor = (item, block) => (block ? Math.max(0, item.qtyOnHand ?? item.stock ?? 0) : Infinity);

/** Cart lines [{ id, price, packs, qty, stock }] → priced lines, subtotal, and the qty each line is capped to. */
export function priceCart(lines, block) {
  const priced = lines.map((l) => {
    const cap = capFor(l, block);
    const qty = Math.max(0, Math.min(Math.floor(l.qty) || 0, cap));
    return { ...l, cap, qty, r: priceQty(qty, l.price, l.packs || []) };
  });
  return { lines: priced, subtotal: priced.reduce((a, x) => a + x.r.total, 0) };
}
