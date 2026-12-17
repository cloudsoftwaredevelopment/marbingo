// "Block out-of-stock booking" (0.17): a MANAGER switch plus pure helpers. Off by default.
const KEY = 'block_out_of_stock';
const ALL_OUT_REASON = 'Out of stock: none of the items were in stock when this order reached the office.';

const isOn = (value) => value === '1';

async function blockOutOfStock(db) {
  const row = await db.setting.findUnique({ where: { key: KEY } });
  return isOn(row && row.value);
}

// lines: [{ itemId, qty }] (base units); byId: Map itemId -> { name, unit, qtyOnHand }.
// Caps each line at the stock on hand (negative counts as 0). Returns the lines that survive and what was cut.
function trimToStock(lines, byId) {
  const kept = [];
  const cuts = [];
  for (const l of lines) {
    const item = byId.get(l.itemId);
    const accepted = Math.min(l.qty, Math.max(item.qtyOnHand, 0));
    if (accepted < l.qty) cuts.push({ itemId: l.itemId, name: item.name, unit: item.unit, requested: l.qty, accepted });
    if (accepted > 0) kept.push({ itemId: l.itemId, qty: accepted });
  }
  return { kept, cuts };
}

// POST /api/items/stock-count body check. Returns { error } or { counts: [{ itemId, qty }] }.
function validateStockCount(body) {
  const raw = body && body.counts;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 1000) return { error: 'Send between 1 and 1000 counts.' };
  const seen = new Set();
  const counts = [];
  for (const c of raw) {
    const itemId = c && c.itemId;
    const qty = c && c.qty;
    if (!Number.isInteger(itemId)) return { error: 'Each count needs an item id.' };
    if (!Number.isInteger(qty) || qty < 0) return { error: 'Each counted quantity must be a whole number, 0 or more.' };
    if (seen.has(itemId)) return { error: `Item ${itemId} is counted twice.` };
    seen.add(itemId);
    counts.push({ itemId, qty });
  }
  return { counts };
}

module.exports = { KEY, ALL_OUT_REASON, isOn, blockOutOfStock, trimToStock, validateStockCount };
