const jwt = require('jsonwebtoken');
const prisma = require('../db');
const { noteAppVersion } = require('../lib/appVersion');

// Verifies the Bearer access token and loads the user onto req.user.
async function authenticate(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not signed in.' });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.active) return res.status(401).json({ error: 'Account not available.' });
    if ((payload.tv || 0) !== user.tokenVersion) return res.status(401).json({ error: 'Session expired.' });
    req.user = user;
    req.tokenExp = payload.exp ? payload.exp * 1000 : null;
    req.tokenTv = payload.tv || 0;
    // Tablet app 0.16+ names its build on every call: keep the user's latest (never blocks or fails the request).
    if (req.headers['x-app-version-code']) noteAppVersion(prisma, user, req.headers).catch(() => {});
    next();
  } catch {
    res.status(401).json({ error: 'Session expired.' });
  }
}

// Usage: requireRole('MANAGER', 'INVENTORY')
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'You do not have access to this.' });
    }
    next();
  };
}

module.exports = { authenticate, requireRole };
