// Pure stock helpers (no React, no imports) so node:test can run them.

// Parse a typed quantity: whole number >= 0 (counts) or any whole number (allowNegative). Returns an integer or null.
export function parseQty(text, { allowNegative = false } = {}) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (!(allowNegative ? /^-?\d{1,9}$/ : /^\d{1,9}$/).test(s)) return null;
  return Number(s);
}

// Counts typed in bulk mode: { [itemId]: 'text' }. Blank = unchanged.
// Returns { rows: [{ itemId, qty, current }] changed rows only, bad: [itemId] unreadable, same: count equal to current }.
export function countDiff(items, typed) {
  const rows = [];
  const bad = [];
  let same = 0;
  for (const i of items) {
    const t = typed[i.id];
    if (t === undefined || String(t).trim() === '') continue;
    const qty = parseQty(t);
    if (qty === null) { bad.push(i.id); continue; }
    if (qty === i.qtyOnHand) { same++; continue; }
    rows.push({ itemId: i.id, qty, current: i.qtyOnHand });
  }
  return { rows, bad, same };
}

// Restock dialog: what to send, or an error message.
// mode 'add' → qty > 0 received, reason 'restock'. mode 'count' → counted on hand, reason 'adjustment', qty = counted - current.
export function restockPlan(mode, text, current) {
  const n = parseQty(text);
  if (mode === 'add') {
    if (n === null || n <= 0) return { error: 'Enter how many were received, a whole number above 0.' };
    return { qty: n, reason: 'restock', after: current + n };
  }
  if (n === null) return { error: 'Enter the number you counted, a whole number (0 or more).' };
  if (n === current) return { noChange: true, after: current };
  return { qty: n - current, reason: 'adjustment', after: n };
}

export const outOfStockCount = (items) => items.filter((i) => i.qtyOnHand <= 0).length;

// "Bigas: 10 → 4 kgs" or "Bigas: removed (out of stock)". plural(unit) gives the display plural.
export function cutLabel(c, plural = (u) => u) {
  if (!c.accepted) return `${c.name}: removed (out of stock)`;
  return `${c.name}: ${c.requested} → ${c.accepted}${c.unit ? ' ' + (c.accepted === 1 ? c.unit : plural(c.unit)) : ''}`;
}
export const hasStockCuts = (o) => Array.isArray(o?.stockCuts) && o.stockCuts.length > 0;
