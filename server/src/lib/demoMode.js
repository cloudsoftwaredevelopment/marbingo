// DEMO_MODE=1: the public demo server (made-up data, reset every night). Google's reviewers share its login, so nothing
// there may change accounts or passwords, or the next reviewer could not sign in.
const BLOCKED = [
  ['PUT', /^\/api\/profile(\/password)?\/?$/i],
  ['POST', /^\/api\/profile\/photo\/?$/i],
  ['POST', /^\/api\/users\/?$/i],
  ['PUT', /^\/api\/users\/[^/]+\/?$/i],
];

const isBlocked = (method, path) => BLOCKED.some(([m, re]) => m === method && re.test(path));

function demoMode(req, res, next) {
  if (isBlocked(req.method, req.path)) return res.status(403).json({ error: 'Accounts cannot be changed in the demo.' });
  next();
}

module.exports = { demoMode, isBlocked };
