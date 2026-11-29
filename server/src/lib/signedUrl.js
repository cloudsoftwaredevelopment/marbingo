// Short-lived signed URLs for private files (visit photos). <img> tags can't send a Bearer token, so
// the list/detail APIs hand out URLs whose signature is the credential. Key derived from JWT_SECRET.
const crypto = require('crypto');

const TTL_S = 3600;
const key = () => crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev-secret').update('media-url').digest();
const mac = (id, variant, exp) => crypto.createHmac('sha256', key()).update(`${id}.${variant}.${exp}`).digest('base64url');

// Query string fields { v, exp, sig } for photo `id`.
function sign(id, variant, now = Date.now(), ttl = TTL_S) {
  const exp = Math.floor(now / 1000) + ttl;
  return { v: variant, exp, sig: mac(id, variant, exp) };
}

function verify(id, variant, exp, sig, now = Date.now()) {
  const e = Number(exp);
  if (!Number.isInteger(e) || e < Math.floor(now / 1000) || typeof sig !== 'string') return false;
  const want = Buffer.from(mac(id, variant, e));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const photoUrl = (id, variant, now) => {
  const s = sign(id, variant, now);
  return `/api/visits/photos/${id}/file?v=${s.v}&exp=${s.exp}&sig=${s.sig}`;
};

module.exports = { sign, verify, photoUrl, TTL_S };
