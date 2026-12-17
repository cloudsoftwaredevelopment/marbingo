// Order discounts and payment terms (0.15). Mirrors server lib/orderTerms.js: an agent asks, a MANAGER decides.
export const DISCOUNTS = [5, 10, 20];
export const TERMS = [30, 60];
export const METHODS = [['cash', 'Cash'], ['check', 'Check'], ['bank', 'Bank transfer'], ['ewallet', 'GCash / e-wallet'], ['other', 'Other']];
export const methodLabel = (m) => (METHODS.find(([id]) => id === m) || [m, m])[1];

const isoFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Manila' });
const shortFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Today in Manila as 'YYYY-MM-DD' (now = Date for tests). */
export const manilaToday = (now = new Date()) => isoFmt.format(now);
/** 'YYYY-MM-DD' + n days. */
export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 'YYYY-MM-DD' → "Jan 16, 2027". */
export const dayLabel = (iso) => (iso ? shortFmt.format(new Date(iso + 'T00:00:00Z')) : '—');

export const termsLabel = (days) => (days ? `${days} days` : 'On delivery');

/** What the agent asked for: "10% off · 30 days", or '' when nothing. */
export function askedLabel(o) {
  return [o.discountRequested && `${o.discountRequested}% off`, o.termsRequested && `${o.termsRequested} days`].filter(Boolean).join(' · ');
}
/** What a manager granted: "5% off · 30 days", or "Full price, on delivery". */
export function grantedLabel(o) {
  return [o.discountPct && `${o.discountPct}% off`, o.termsDays && `${o.termsDays} days`].filter(Boolean).join(' · ') || 'Full price, on delivery';
}

/** The approval chip for an order row: { tone: badge class, text } or null. */
export function approvalChip(o) {
  if (!o || !o.approval || o.approval === 'none') return null;
  if (o.approval === 'pending') return { tone: 'badge-low', text: `Needs approval: ${askedLabel(o)}` };
  if (o.approval === 'declined') return { tone: 'badge-out', text: 'Discount/terms declined' };
  return { tone: 'badge-in', text: `Approved: ${grantedLabel(o)}` };
}

/** Status of an invoice on terms: { tone, text } (status from the server: paid/partial/due/overdue/cash). */
export function invoiceChip(inv) {
  if (!inv || inv.status === 'cash') return null;
  if (inv.status === 'paid') return { tone: 'badge-in', text: 'Paid' };
  if (inv.status === 'overdue') return { tone: 'badge-out', text: `Overdue ${inv.daysOverdue} day${inv.daysOverdue === 1 ? '' : 's'}` };
  return { tone: 'badge-low', text: `${inv.status === 'partial' ? 'Part paid · due' : 'Due'} ${dayLabel(inv.dueOn)}` };
}

/** Discount granted options a manager may pick, capped at what was asked. */
export const discountChoices = (asked) => [0, ...DISCOUNTS.filter((p) => asked && p <= asked)];
export const termsChoices = (asked) => [0, ...TERMS.filter((d) => asked && d <= asked)];
