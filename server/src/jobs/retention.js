// Daily purge of raw GPS points, device events and visit photo files older than 365 days
// (agent_stops and visit rows are kept).
const prisma = require('../db');
const { removeFiles } = require('../lib/privateStore');
const { retentionCutoff } = require('../lib/visits');
const { manilaParts } = require('../lib/tracking');

const KEEP_MS = 365 * 86400000;

async function run() {
  const cutoff = new Date(Date.now() - KEEP_MS);
  const points = await prisma.locationPoint.deleteMany({ where: { recordedAt: { lt: cutoff } } });
  const events = await prisma.deviceEvent.deleteMany({ where: { at: { lt: cutoff } } });
  const cache = await prisma.trackCache.deleteMany({ where: { day: { lt: manilaParts(cutoff).day } } });
  const photos = await purgeVisitPhotos(retentionCutoff());
  console.log(`retention: deleted ${points.count} location points, ${events.count} device events, ${cache.count} track cache rows, ${photos} visit photo files`);
}

// Files first, then the row, so a crash part-way just retries the same rows next time.
async function purgeVisitPhotos(cutoff, batch = 500) {
  let total = 0;
  for (;;) {
    const rows = await prisma.visitPhoto.findMany({
      where: { takenAt: { lt: cutoff }, deletedAt: null }, select: { id: true, path: true, thumbPath: true }, take: batch,
    });
    if (!rows.length) return total;
    for (const r of rows) removeFiles([r.path, r.thumbPath]);
    await prisma.visitPhoto.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { deletedAt: new Date(), path: null, thumbPath: null } });
    total += rows.length;
    if (rows.length < batch) return total;
  }
}

function start() {
  const go = () => run().catch((e) => console.error('retention failed', e));
  go();
  setInterval(go, 86400000).unref();
}

module.exports = { start, run, purgeVisitPhotos };
