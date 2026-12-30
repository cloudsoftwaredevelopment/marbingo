// Pure text helpers for the item card (components/ItemCard.jsx). Rows come from GET /api/items/:id/activity.
import { num, peso, unitPlural } from './format.js';

const LABEL = {
  created: 'Added to the app', initial: 'Added to the app', edited: 'Edited', adjustment: 'Count corrected',
  truck_load: 'Loaded on a truck', truck_return: 'Returned from a truck',
};
export function historyLabel(h) {
  if (h.kind === 'restock') return h.change < 0 ? 'Stock removed' : 'Stock added';
  if (h.kind === 'sale') return h.store ? `Delivered to ${h.store}` : h.channel === 'counter' ? 'Counter sale' : 'Sold';
  return LABEL[h.kind] || 'Changed';
}

export const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));

const FIELD = {
  name: 'Name', description: 'Description', category: 'Category', sku: 'SKU', unit: 'Unit', reorderLevel: 'Reorder level',
  costPrice: 'Cost price', sellingPrice: 'Retail price', packs: 'Packs',
  casePcs: 'Pieces per case', innerPcs: 'Pieces per inner box',
};
const packs = (list) => (list || []).map((p) => `${p.name} of ${num(p.size)} ${peso(p.price)}`).join(', ');
function show(field, v) {
  if (field === 'packs') return packs(v) || 'none';
  if (v === null || v === undefined || v === '') return 'none';
  if (field === 'costPrice' || field === 'sellingPrice') return peso(v);
  if (field === 'reorderLevel' || field === 'casePcs' || field === 'innerPcs') return num(v);
  if (field === 'unit') return unitPlural(v);
  return String(v);
}
// "Retail price: ₱60.00 → ₱62.00"
export function changeText(c) {
  if (c.field === 'photo') return c.from ? 'Photo changed' : 'Photo added';
  if (c.field === 'description') return c.to ? (c.from ? 'Description changed' : 'Description added') : 'Description removed';
  return `${FIELD[c.field] || c.field}: ${show(c.field, c.from)} → ${show(c.field, c.to)}`;
}

export const personName = (u) => (u ? [u.firstName, u.lastName].filter(Boolean).join(' ') : 'Not recorded');

const dt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
export const dateTime = (iso) => dt.format(new Date(iso)); // "Dec 30, 2026, 2:05 PM"

const ORDER = { pending: 'Waiting for delivery', delivered: 'Delivered' };
export const lastOrderNote = (o) => (o.source === 'truck' ? 'Bought from a truck' : ORDER[o.status] || o.status);
