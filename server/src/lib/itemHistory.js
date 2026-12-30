// Pure helpers for the item card on the web Items page: what an edit changed, who touched the item last, and its
// sales split by how it was sold. No DB.
const { bucketIndex } = require('./periods');

const HISTORY_PAGE = 30;

const PLAIN = ['name', 'description', 'sku', 'unit', 'reorderLevel', 'costPrice', 'sellingPrice', 'casePcs', 'innerPcs'];
const packList = (item) => (item.packs || []).map((p) => ({ name: p.packType ? p.packType.name : p.name, size: p.size, price: p.price }));

// Items as loaded with their category and packs, before and after a save → [{ field, from, to }], changed fields only.
// Category and pack names are kept as text, so the log still reads right after a rename.
function diffItem(before, after) {
  const out = [];
  const add = (field, from, to) => { if (JSON.stringify(from) !== JSON.stringify(to)) out.push({ field, from, to }); };
  for (const f of PLAIN) add(f, before[f] ?? null, after[f] ?? null);
  if ((before.categoryId ?? null) !== (after.categoryId ?? null)) {
    out.push({ field: 'category', from: before.category?.name ?? null, to: after.category?.name ?? null });
  }
  if ((before.imageUrl ?? null) !== (after.imageUrl ?? null)) out.push({ field: 'photo', from: !!before.imageUrl, to: !!after.imageUrl });
  add('packs', packList(before), packList(after));
  return out;
}

const person = (u) => (u && u.id ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null);

// The newest of: item added, last edit, last stock change made by hand (the caller leaves sales out).
function lastTouch(item, event, move) {
  const all = [
    event && { kind: 'edited', at: event.at, by: person(event.by) },
    move && { kind: move.reason, change: move.change, at: move.at, by: person(move.by) },
    { kind: 'created', at: item.createdAt, by: person(item.createdBy) },
  ].filter(Boolean);
  return all.reduce((a, b) => (b.at > a.at ? b : a));
}

// One row of the history query → what the client gets.
const historyRow = (r) => ({
  key: `${r.src}-${r.id}`, at: r.at, kind: r.kind, change: r.change, after: r.after, changes: r.changes,
  channel: r.channel || null, store: r.store || null, by: person({ id: r.byId, firstName: r.firstName, lastName: r.lastName }),
});

// How it was sold. A field sale comes from an order, which knows whether it was a visit or a phone order.
const SERIES = ['counter', 'visit', 'phone', 'truck'];
const seriesOf = (r) => (r.channel === 'field' ? (r.source === 'phone' ? 'phone' : 'visit') : r.channel);

// rows: [{ soldAt, channel, source, qty, lineTotal }] → always the four series: [{ key, value: [centavos], qty: [base units] }].
function salesSeries(rows, buckets) {
  const zero = () => buckets.map(() => 0);
  const out = SERIES.map((key) => ({ key, value: zero(), qty: zero() }));
  for (const r of rows) {
    const i = bucketIndex(buckets, r.soldAt);
    const s = out[SERIES.indexOf(seriesOf(r))];
    if (i < 0 || !s) continue;
    s.value[i] += r.lineTotal;
    s.qty[i] += r.qty;
  }
  return out;
}

module.exports = { HISTORY_PAGE, diffItem, lastTouch, historyRow, salesSeries };
