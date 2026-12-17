const router = require('express').Router();
const { wrap } = require('../lib/http');
const { readManifest } = require('../lib/appVersion');

// downloads/latest.json is written by scripts/release-apk.sh. Public (no auth) so a signed-out or
// expired tablet can still update itself.
router.get('/latest', wrap(async (req, res) => {
  const m = await readManifest();
  if (!m) return res.status(204).end();
  res.set('Cache-Control', 'no-store');
  res.json({
    versionCode: m.versionCode, versionName: m.versionName, url: m.url, sha256: m.sha256, size: m.size,
    minVersionCode: m.minVersionCode || 0, notes: m.notes || '', publishedAt: m.publishedAt,
  });
}));

module.exports = router;
