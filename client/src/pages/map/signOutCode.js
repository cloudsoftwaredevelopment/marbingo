// Pure helpers for sign-out codes and sign-out sessions on the map (no React, no browser APIs).
import { agentName, fmtDay, fmtTime, ymdOf } from './util.js';

// '482913' -> '482 913'. Anything that is not 6 digits is returned as given.
export function formatCode(code) {
  const s = String(code ?? '').replace(/\s+/g, '');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

// Time left as mm:ss (never negative).
export function countdownText(expiresAt, now = Date.now()) {
  const left = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
  const m = Math.floor(left / 60);
  return `${String(m).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
}

const STATUS = {
  active: 'Waiting to be used',
  used: 'Used',
  locked: 'Locked after 5 wrong tries',
  revoked: 'Cancelled',
  expired: 'Expired',
};
export const codeStatusLabel = (status) => STATUS[status] || String(status || '');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// 'deleted 340 unsent location points, 2 orders' (empty string when nothing was discarded).
export function discardedText(d) {
  if (!d) return '';
  const parts = [];
  if (d.points > 0) parts.push(plural(d.points, 'unsent location point', 'unsent location points'));
  if (d.orders > 0) parts.push(plural(d.orders, 'order', 'orders'));
  if (d.visits > 0) parts.push(plural(d.visits, 'visit', 'visits'));
  if (d.other > 0) parts.push(plural(d.other, 'other item', 'other items'));
  return parts.length ? `deleted ${parts.join(', ')}` : '';
}

// The part after the time: 'code from Maria Santos', 'password changed', ...
export function reasonText(reason, issuedBy) {
  switch (reason) {
    case 'code': return issuedBy ? `code from ${agentName(issuedBy)}` : 'code from a manager';
    case 'password_changed': return 'password changed';
    case 'password_reset': return 'password reset by a manager';
    case 'deactivated': return 'account deactivated';
    default: return '';
  }
}

// 'Signed out at 10:42 AM · code from Maria Santos · deleted 2 orders'. A sign-out from another day
// (it lasts until the next sign-in) names the day: 'Signed out Dec 3, 10:42 AM · …'.
export function sessionText(session, now = Date.now()) {
  if (!session) return '';
  const when = ymdOf(session.signedOutAt) === ymdOf(now)
    ? `at ${fmtTime(session.signedOutAt)}`
    : `${fmtDay(session.signedOutAt)}, ${fmtTime(session.signedOutAt)}`;
  const bits = [`Signed out ${when}`];
  const why = reasonText(session.reason, session.issuedBy);
  if (why) bits.push(why);
  const lost = discardedText(session.discarded);
  if (lost) bits.push(lost);
  return bits.join(' · ');
}

export function resetText(reason) {
  if (reason === 'data_cleared') return 'Signed in again without a sign-out code: the app was reinstalled or its data was cleared';
  if (reason === 'other_tablet') return 'Signed in on another tablet (or a factory-reset one) without a sign-out code';
  return 'Signed in again without a sign-out code';
}
