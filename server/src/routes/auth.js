const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../db');
const { authenticate } = require('../middleware/auth');
const { fail, wrap, publicUser } = require('../lib/http');
const C = require('../lib/signOutCode');
const S = require('../lib/session');
const { hub } = require('../lib/liveHub');
const { loginLimit, waitText } = require('../lib/loginLimit');

function tokens(user) {
  return {
    accessToken: jwt.sign({ sub: user.id, role: user.role, tv: user.tokenVersion }, process.env.JWT_SECRET, { expiresIn: '8h' }),
    refreshToken: jwt.sign({ sub: user.id, tv: user.tokenVersion }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' })
  };
}

// Too many wrong passwords (lib/loginLimit.js): 429 + Retry-After, even for the right password until the wait is over.
const tooMany = (res, ms) => res.set('Retry-After', String(Math.ceil(ms / 1000))).status(429).json({ error: waitText(ms) });

router.post('/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const waiting = loginLimit.blockedFor(email, req.ip);
  if (waiting) return tooMany(res, waiting);
  const undo = loginLimit.count(email, req.ip);
  let user;
  let ok;
  try {
    user = email ? await prisma.user.findUnique({ where: { email } }) : null;
    ok = user && user.active && (await bcrypt.compare(password, user.passwordHash));
  } catch (e) {
    undo(); // our fault, not a wrong password
    throw e;
  }
  if (!ok) {
    const ms = loginLimit.blockedFor(email, req.ip);
    if (ms) {
      console.warn(`login blocked for ${Math.ceil(ms / 60000)} min: ${user ? `user ${user.id}` : 'unknown account'}, from ${req.ip}`);
      return tooMany(res, ms);
    }
    const left = loginLimit.triesLeft(email, req.ip);
    return fail(res, 401, `Email or password is incorrect.${left <= 2 ? ` ${left} ${left === 1 ? 'try' : 'tries'} left.` : ''}`);
  }
  undo();
  // A tablet app older than 0.12 (OkHttp, no installId) could sign out without a manager's code: agents must update.
  // Browsers (the web back office) are not affected.
  if (user.role === 'AGENT' && !S.cleanId(req.body.installId) && /^okhttp\//i.test(req.get('user-agent') || '')) {
    return fail(res, 426, 'This version of the Marbingo Field app is too old. Update the app to sign in.');
  }
  res.json({ ...tokens(user), user: publicUser(user) });
}));

// The tablet app (0.12+) reports that it now holds the agent's session, once per sign-in (and once after updating
// to 0.12 while signed in). It calls this only after it accepted the session, so a sign-in the app refused is never
// logged. Writes signed_in, plus session_reset when the last session never ended (lib/session.js).
router.post('/tablet-session', authenticate, wrap(async (req, res) => {
  if (req.user.role !== 'AGENT') return res.json({ ok: true, reset: null });
  const installId = S.cleanId(req.body.installId);
  if (!installId) return fail(res, 400, 'installId is required.', { installId: 'installId is required.' });
  const reset = await S.recordSignIn(prisma, req.user.id, { installId, deviceId: S.cleanId(req.body.deviceId) });
  res.json({ ok: true, reset });
  try { hub.publish('device', { agentId: req.user.id }); } catch (e) { console.error('live publish failed', e); }
}));

// ---- sign-out (tablet app) -------------------------------------------------
// Agents need a one-time code from a manager (docs/tracking-api.md "Sign-out codes"). Errors are 403 with
// { error, reason: 'wrong' | 'locked' | 'no_code', remaining? }; the tablet stays signed in.

const REFUSE = {
  no_code: 'No valid sign-out code. Ask your manager for a new one.',
  locked: 'Too many wrong tries. Ask your manager for a new code.',
};
const refuse = (res, reason, remaining) => res.status(403).json(reason === 'wrong'
  ? { error: `Wrong code. ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.`, reason, remaining }
  : { error: REFUSE[reason], reason });

router.post('/sign-out', authenticate, wrap(async (req, res) => {
  if (req.user.role !== 'AGENT') return res.json({ ok: true, signedOutAt: new Date() });
  const agentId = req.user.id;
  const code = C.normalizeInput(req.body.code);
  if (!code) return fail(res, 400, 'Enter the 6-digit code from your manager.', { code: 'Enter the 6-digit code from your manager.' });
  const now = new Date();

  const latest = await prisma.signOutCode.findFirst({ where: { agentId }, orderBy: { createdAt: 'desc' } });
  const status = latest ? C.codeStatus(latest, now) : null;
  if (status !== 'active') {
    // The tablet didn't get our answer and asks again: the code it used a moment ago still counts, but only while
    // that sign-out is still the agent's last session event (not after signing in again).
    if (status === 'used' && now - latest.usedAt < C.RETRY_MS && C.codeMatches(latest.codeHash, code, agentId)) {
      const last = await S.lastSessionEvent(prisma, agentId);
      if (last && last.type === 'signed_out' && last.detail && last.detail.codeId === latest.id) {
        return res.json({ ok: true, signedOutAt: latest.usedAt });
      }
    }
    return refuse(res, status === 'locked' ? 'locked' : 'no_code');
  }

  // Count the try before comparing, so parallel guesses can't get past the limit.
  const counted = await prisma.signOutCode.updateMany({
    where: { id: latest.id, usedAt: null, revokedAt: null, attempts: { lt: C.MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) return refuse(res, 'no_code');
  const row = await prisma.signOutCode.findUnique({ where: { id: latest.id } });
  if (!C.codeMatches(row.codeHash, code, agentId)) {
    const remaining = C.MAX_ATTEMPTS - row.attempts;
    if (remaining > 0) return refuse(res, 'wrong', remaining);
    await prisma.signOutCode.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: now } });
    return refuse(res, 'locked');
  }
  // A code from someone who is no longer an active manager doesn't count.
  const issuer = await prisma.user.findUnique({ where: { id: row.issuedById }, select: { active: true, role: true } });
  if (!issuer || !issuer.active || issuer.role !== 'MANAGER') {
    await prisma.signOutCode.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: now } });
    return refuse(res, 'no_code');
  }

  const installId = S.cleanId(req.body.installId);
  const discarded = C.sanitizeDiscarded(req.body.discarded);
  const used = await prisma.$transaction(async (tx) => {
    const r = await tx.signOutCode.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: now } });
    if (r.count !== 1) return false;
    await tx.deviceEvent.create({
      data: {
        agentId, type: 'signed_out', at: now,
        detail: { reason: 'code', codeId: row.id, issuedById: row.issuedById, ...(installId ? { installId } : {}), ...(discarded ? { discarded } : {}) },
      },
    });
    return true;
  });
  if (!used) return refuse(res, 'no_code');
  res.json({ ok: true, signedOutAt: now });
  try { hub.publish('device', { agentId }); } catch (e) { console.error('live publish failed', e); }
}));

router.post('/refresh', wrap(async (req, res) => {
  try {
    const payload = jwt.verify(String(req.body.refreshToken || ''), process.env.JWT_REFRESH_SECRET);
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.active) return fail(res, 401, 'Account not available.');
    if ((payload.tv || 0) !== user.tokenVersion) return fail(res, 401, 'Session expired.');
    res.json(tokens(user));
  } catch {
    fail(res, 401, 'Session expired.');
  }
}));

router.get('/me', authenticate, (req, res) => res.json({ user: publicUser(req.user) }));

module.exports = router;
module.exports.tokens = tokens;
