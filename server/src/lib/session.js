// Tablet sessions in the device log (docs/tracking-api.md "Sessions"). Only the server writes these events:
//   signed_out    an agent's tablet session ended: a manager's sign-out code, or the server revoked the tokens
//                 (password changed/reset, account deactivated). Opens the 'session' gap.
//   signed_in     a tablet (app 0.12+) reported, after accepting a sign-in, that it holds the session
//                 (POST /api/auth/tablet-session, with its installId). Closes the gap.
//   session_reset a tablet signed in while the agent's last tablet session never ended with a sign-out: the app's
//                 data was cleared or it was reinstalled (same device), or another / factory-reset tablet.
// Web logins never report a tablet session and never touch the log.
const SESSION_TYPES = ['signed_in', 'signed_out'];
const SIGNED_OUT_REASONS = ['code', 'password_changed', 'password_reset', 'deactivated'];
const RESET_REASONS = ['data_cleared', 'other_tablet'];
const GRACE_MS = 120000; // points recorded up to this long after a sign-out are its final upload, not tracking
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

const ms = (v) => (v instanceof Date ? v.getTime() : new Date(v).getTime());

// An installId / deviceId from a login or sign-out body, or null.
const cleanId = (v) => (typeof v === 'string' && ID_RE.test(v) ? v : null);

// Why this tablet login comes without a sign-out first, or null. `last` is the agent's latest signed_in /
// signed_out event (any age). The same install signing in again is not a reset: its tokens ran out (unused for
// 7+ days) or an earlier sign-in attempt didn't finish (another account's data, a lost response).
function resetReason(last, installId, deviceId) {
  if (!last || last.type !== 'signed_in' || !installId) return null;
  const d = last.detail || {};
  if (!d.installId || d.installId === installId) return null;
  if (d.deviceId && deviceId && d.deviceId !== deviceId) return 'other_tablet';
  return 'data_cleared';
}

// The open sign-out, or null: { signedOutAt, reason, issuedById, discarded }.
function openSession(last) {
  if (!last || last.type !== 'signed_out') return null;
  const d = last.detail || {};
  return {
    signedOutAt: new Date(ms(last.at)),
    reason: SIGNED_OUT_REASONS.includes(d.reason) ? d.reason : 'code',
    issuedById: Number.isInteger(d.issuedById) ? d.issuedById : null,
    discarded: d.discarded || null,
  };
}

// The live status given the agent's last session event. During work hours a signed-out agent is 'signed_out',
// even with points from the last 5 minutes (the final upload), unless a point came later than the grace: then
// another session is still tracking and the base status stands.
function liveStatus(base, last, lastPointAt, inHours) {
  const session = openSession(last);
  if (!session || !inHours) return { status: base, session };
  const p = lastPointAt === null || lastPointAt === undefined ? null : ms(lastPointAt);
  if (p !== null && p > session.signedOutAt.getTime() + GRACE_MS) return { status: base, session };
  return { status: 'signed_out', session };
}

// ---- storage (prisma passed in) ----------------------------------------------

function lastSessionEvent(db, agentId, before) {
  return db.deviceEvent.findFirst({
    where: { agentId, type: { in: SESSION_TYPES }, ...(before ? { at: { lt: before } } : {}) },
    orderBy: { at: 'desc' }, select: { type: true, at: true, detail: true },
  });
}

// A tablet (installId) holds the agent's session: note a reset when the last session never ended, then the
// sign-in. Nothing is written when this install's session is already the open one (a repeated report).
// Returns the reset reason or null.
async function recordSignIn(db, agentId, { installId, deviceId }, now = new Date()) {
  if (!installId) return null;
  const last = await lastSessionEvent(db, agentId);
  if (last && last.type === 'signed_in' && last.detail && last.detail.installId === installId) return null;
  const reason = resetReason(last, installId, deviceId);
  const data = [];
  if (reason) data.push({ agentId, type: 'session_reset', at: now, detail: { reason } });
  data.push({ agentId, type: 'signed_in', at: now, detail: { installId, ...(deviceId ? { deviceId } : {}) } });
  await db.deviceEvent.createMany({ data, skipDuplicates: true });
  return reason;
}

// The server revoked an agent's tokens (password changed/reset, deactivated). Logged only when a tablet session
// (0.12+) is open, so an agent who never used such a tablet gets no gap that nothing would close.
async function recordRevoked(db, agentId, reason, now = new Date()) {
  const last = await lastSessionEvent(db, agentId);
  if (!last || last.type !== 'signed_in') return false;
  await db.deviceEvent.createMany({ data: [{ agentId, type: 'signed_out', at: now, detail: { reason } }], skipDuplicates: true });
  return true;
}

module.exports = {
  SESSION_TYPES, SIGNED_OUT_REASONS, RESET_REASONS, GRACE_MS,
  cleanId, resetReason, openSession, liveStatus, lastSessionEvent, recordSignIn, recordRevoked,
};
