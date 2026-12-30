// How an item is packed: CS = case, IB = inner box (inside a case), PC = piece. Pure, so node:test can run it.
// Stock is kept in pieces; casePcs and innerPcs are pieces too, null when the item has no such level.
import { parseQty } from './stock.js';

const LEVELS = [
  { key: 'cs', label: 'CS', name: 'cases', size: (i) => i.casePcs },
  { key: 'ib', label: 'IB', name: 'inner boxes', size: (i) => i.innerPcs },
  { key: 'pc', label: 'PC', name: 'pieces', size: () => 1 },
];
export const levelsOf = (item) => LEVELS.map((l) => ({ ...l, size: l.size(item) })).filter((l) => l.size > 0);

// 190 pcs at 4 per case → { cs: 47, ib: null, pc: 2 }. null = the item has no such level.
export function splitQty(qty, item) {
  const out = { cs: null, ib: null, pc: 0 };
  let left = Math.max(qty, 0);
  for (const { key, size } of levelsOf(item)) { out[key] = Math.floor(left / size); left %= size; }
  if (qty < 0) out.pc = qty;
  return out;
}

// "47 CS + 2 PC", or '' for a piece-only item (the plain quantity already says it).
export function splitText(qty, item) {
  if (!item.casePcs) return '';
  const s = splitQty(qty, item);
  return levelsOf(item).filter((l) => s[l.key]).map((l) => `${s[l.key].toLocaleString('en-PH')} ${l.label}`).join(' + ') || '0 PC';
}

// What was typed per level, { cs: '47', pc: '2' } → 190 pieces. '' when every box is blank, null when one is not a whole number.
export function joinQty(typed, item) {
  let total = '';
  for (const { key, size } of levelsOf(item)) {
    const text = String(typed?.[key] ?? '').trim();
    if (!text) continue;
    const n = parseQty(text);
    if (n === null) return null;
    total = (total || 0) + n * size;
  }
  return total;
}

// Inventory Summary: one row per item and the grand total. Warehouse stock at cost price, in centavos.
// noCost = items in stock that are missing from the total because they have no cost price.
export function summaryRows(items, { inStockOnly = false } = {}) {
  const rows = items.filter((i) => !inStockOnly || i.qtyOnHand > 0).map((i) => ({
    id: i.id, sku: i.sku, name: i.name, unit: i.unit, ...splitQty(i.qtyOnHand, i),
    cost: i.costPrice == null ? null : i.qtyOnHand * i.costPrice,
  }));
  return {
    rows,
    total: rows.reduce((a, r) => a + (r.cost || 0), 0),
    noCost: items.filter((i) => i.costPrice == null && i.qtyOnHand > 0).length,
  };
}

// --- Add / Edit item form ---
// kind: 'pc' piece only, 'cs' case of pieces, 'ib' case with inner boxes. Everything is the text in the form.
export const BLANK_PACKAGING = { kind: 'pc', casePcs: '', inners: '', innerPcs: '', casePrice: '', innerPrice: '' };

const pesos = (c) => (c == null ? '' : (c / 100).toFixed(2));
export function packagingForm(item) {
  const price = (code) => pesos((item.packs || []).find((p) => p.code === code)?.price);
  if (!item.casePcs) return BLANK_PACKAGING;
  return {
    kind: item.innerPcs ? 'ib' : 'cs', casePcs: String(item.casePcs), casePrice: price('CS'),
    inners: item.innerPcs ? String(item.casePcs / item.innerPcs) : '', innerPcs: item.innerPcs ? String(item.innerPcs) : '', innerPrice: price('IB'),
  };
}

const pcs = (text) => { const n = parseQty(text); return n >= 2 ? n : null; };
// The sizes typed so far, as an item would have them (null until they are whole numbers of at least 2).
export function formSizes(f) {
  if (f.kind === 'cs') return { casePcs: pcs(f.casePcs), innerPcs: null };
  const inners = pcs(f.inners);
  const innerPcs = pcs(f.innerPcs);
  return f.kind === 'ib' && inners && innerPcs ? { casePcs: inners * innerPcs, innerPcs } : { casePcs: null, innerPcs: null };
}

// → { errors: { casePcs?, inners?, innerPcs? }, payload } for the item API (lib/packaging.js on the server). payload null = piece only.
export function packagingPayload(f) {
  const errors = {};
  if (f.kind === 'pc') return { errors, payload: null };
  const need = (key, what) => { if (!pcs(f[key])) errors[key] = `Enter how many ${what}, 2 or more.`; };
  if (f.kind === 'cs') need('casePcs', 'are in a case');
  else { need('inners', 'inner boxes are in a case'); need('innerPcs', 'are in an inner box'); }
  return { errors, payload: { ...formSizes(f), casePrice: f.casePrice, innerPrice: f.kind === 'ib' ? f.innerPrice : '' } };
}
