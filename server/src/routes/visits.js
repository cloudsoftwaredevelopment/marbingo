// Visit photo evidence. Contract: docs/visits-api.md.
const router = require('express').Router();
const { Prisma } = require('@prisma/client');
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, idParam } = require('../lib/http');
const { visitPhotoUpload } = require('../lib/upload');
const { upsertCustomers } = require('../lib/customerSync');
const { MAX_PHOTOS, isUuid, validateVisit, validatePhotoMeta, dayRange } = require('../lib/visits');
const { photoUrl, verify } = require('../lib/signedUrl');
const { absPath, saveVisitPhoto, removeFiles } = require('../lib/privateStore');

const MAX_BATCH = 100;
const PAGE_SIZE = 24;
const field = requireRole('MANAGER', 'AGENT');               // who takes visits (same as orders)
const office = requireRole('MANAGER', 'INVENTORY', 'CASHIER'); // who reviews them

router.param('id', idParam('Visit not found.'));

// --- signed file route (no Bearer: <img> can't send one; the signature is the credential) ---
router.get('/photos/:photoId/file', wrap(async (req, res) => {
  const id = Number(req.params.photoId);
  const v = req.query.v === 'thumb' ? 'thumb' : 'full';
  if (!Number.isInteger(id) || id < 1 || !verify(id, v, req.query.exp, req.query.sig)) {
    return fail(res, 403, 'This photo link has expired. Reload the page.');
  }
  const p = await prisma.visitPhoto.findUnique({ where: { id }, select: { path: true, thumbPath: true } });
  const rel = p && (v === 'thumb' ? p.thumbPath : p.path);
  if (!rel) return fail(res, 404, 'Photo not found.');
  res.set('Cache-Control', 'private, max-age=300');
  res.type('image/webp');
  res.sendFile(absPath(rel), (err) => { if (err && !res.headersSent) fail(res, 404, 'Photo not found.'); });
}));

router.use(authenticate);

const name = (u) => (u ? { id: u.id, firstName: u.firstName, lastName: u.lastName } : null);
const shapePhoto = (p, now) => ({
  id: p.id, clientUuid: p.clientUuid, takenAt: p.takenAt, lat: p.lat, lng: p.lng, accuracy: p.accuracy,
  width: p.width, height: p.height, deleted: !p.path,
  url: p.path ? photoUrl(p.id, 'full', now) : null,
  thumbUrl: p.thumbPath ? photoUrl(p.id, 'thumb', now) : null,
});
const visitInclude = {
  agent: { select: { id: true, firstName: true, lastName: true } },
  customer: { select: { id: true, clientUuid: true, name: true, address: true, lat: true, lng: true } },
};
const shapeVisit = (v) => ({
  id: v.id, clientUuid: v.clientUuid, startedAt: v.startedAt, day: v.day, receivedAt: v.receivedAt,
  lat: v.lat, lng: v.lng, accuracy: v.accuracy, expectedPhotos: v.expectedPhotos,
  agent: name(v.agent), customer: v.customer,
});
const notFound = (res) => res.status(404).json({ error: 'Visit not found.', code: 'visit_not_found' });

// Orders taken during these visits, keyed by visit clientUuid.
async function ordersFor(uuids) {
  if (!uuids.length) return new Map();
  const rows = await prisma.order.findMany({
    where: { visitClientUuid: { in: uuids } },
    select: { id: true, visitClientUuid: true, status: true, total: true, orderedAt: true },
    orderBy: { orderedAt: 'asc' },
  });
  const m = new Map();
  for (const o of rows) {
    const { visitClientUuid, ...rest } = o;
    if (!m.has(visitClientUuid)) m.set(visitClientUuid, []);
    m.get(visitClientUuid).push(rest);
  }
  return m;
}

// --- tablet: upload visits (offline queue) ---
router.post('/batch', field, wrap(async (req, res) => {
  const b = req.body || {};
  const visits = Array.isArray(b.visits) ? b.visits : [];
  const customers = Array.isArray(b.customers) ? b.customers : [];
  if (visits.length > MAX_BATCH) return fail(res, 400, `Send at most ${MAX_BATCH} visits at a time.`);

  const saved = await upsertCustomers(customers, req.user);
  const customerIds = new Map(saved.map((c) => [c.clientUuid, c.id]));
  const results = [];
  for (const raw of visits) {
    const clientUuid = raw && typeof raw.clientUuid === 'string' ? raw.clientUuid : '';
    const r = validateVisit(raw);
    if (r.error) { results.push({ clientUuid, ok: false, error: r.error }); continue; }

    const existing = await prisma.visit.findUnique({ where: { clientUuid } });
    if (existing) {
      if (existing.agentId !== req.user.id) { results.push({ clientUuid, ok: false, error: 'That visit id belongs to another agent.' }); continue; }
      // Replays are otherwise ignored, but a photo taken after the first push raises the expected count.
      if (r.data.expectedPhotos > existing.expectedPhotos) {
        await prisma.visit.update({ where: { id: existing.id }, data: { expectedPhotos: r.data.expectedPhotos } });
      }
      results.push({ clientUuid, ok: true, visit: { id: existing.id } });
      continue;
    }
    let customerId = r.customerClientUuid ? customerIds.get(r.customerClientUuid) : null;
    if (!customerId && r.customerClientUuid) customerId = (await prisma.customer.findUnique({ where: { clientUuid: r.customerClientUuid } }))?.id;
    if (!customerId && r.customerId) customerId = (await prisma.customer.findUnique({ where: { id: r.customerId } }))?.id;
    if (!customerId) { results.push({ clientUuid, ok: false, error: 'Unknown store.' }); continue; }
    try {
      const v = await prisma.visit.create({ data: { ...r.data, agentId: req.user.id, customerId } });
      results.push({ clientUuid, ok: true, visit: { id: v.id } });
    } catch (e) {
      if (e.code !== 'P2002') throw e;
      const dup = await prisma.visit.findUnique({ where: { clientUuid } });
      results.push(dup && dup.agentId === req.user.id ? { clientUuid, ok: true, visit: { id: dup.id } } : { clientUuid, ok: false, error: 'That visit id belongs to another agent.' });
    }
  }
  res.json({ customers: saved, results });
}));

// --- tablet: upload one photo (multipart, field "photo" + text fields) ---
router.post('/:clientUuid/photos', field, visitPhotoUpload.single('photo'), wrap(async (req, res) => {
  const visit = isUuid(req.params.clientUuid) ? await prisma.visit.findUnique({ where: { clientUuid: req.params.clientUuid } }) : null;
  if (!visit || visit.agentId !== req.user.id) return notFound(res);
  const { fields, data } = validatePhotoMeta(req.body);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the photo details.', fields);

  const existing = await prisma.visitPhoto.findUnique({ where: { clientUuid: data.clientUuid } });
  if (existing) {
    if (existing.visitId !== visit.id) return fail(res, 400, 'That photo id belongs to another visit.');
    return res.json({ photo: { id: existing.id, clientUuid: existing.clientUuid } });
  }
  if (!req.file) return fail(res, 400, 'Attach the photo.', { photo: 'Attach the photo.' });
  if ((await prisma.visitPhoto.count({ where: { visitId: visit.id } })) >= MAX_PHOTOS) {
    return res.status(409).json({ error: `A visit has at most ${MAX_PHOTOS} photos.`, code: 'photo_limit' });
  }

  let stored;
  try {
    stored = await saveVisitPhoto(req.file.buffer, data.clientUuid, data.takenAt);
  } catch (e) {
    return fail(res, 400, 'That file is not a readable image.', { photo: 'That file is not a readable image.' });
  }
  try {
    const p = await prisma.visitPhoto.create({ data: { ...data, ...stored, visitId: visit.id } });
    res.status(201).json({ photo: { id: p.id, clientUuid: p.clientUuid } });
  } catch (e) {
    removeFiles([stored.path, stored.thumbPath]);
    if (e.code !== 'P2002') throw e;
    const dup = await prisma.visitPhoto.findUnique({ where: { clientUuid: data.clientUuid } });
    if (!dup || dup.visitId !== visit.id) return fail(res, 400, 'That photo id belongs to another visit.');
    res.json({ photo: { id: dup.id, clientUuid: dup.clientUuid } });
  }
}));

// --- web: list + detail ---
router.get('/', office, wrap(async (req, res) => {
  const q = req.query;
  const range = dayRange(q);
  if (range.error) return fail(res, 400, range.error);
  const page = Math.max(1, Number.parseInt(q.page, 10) || 1);
  const conds = [Prisma.sql`v.day >= ${range.from}`, Prisma.sql`v.day <= ${range.to}`];
  if (q.agentId) conds.push(Prisma.sql`v.agent_id = ${Number(q.agentId) || -1}`);
  if (q.customerId) conds.push(Prisma.sql`v.customer_id = ${Number(q.customerId) || -1}`);
  const hasOrder = Prisma.sql`EXISTS (SELECT 1 FROM orders o WHERE o.visit_client_uuid = v.client_uuid)`;
  if (q.hasOrder === '1') conds.push(hasOrder);
  if (q.hasOrder === '0') conds.push(Prisma.sql`NOT ${hasOrder}`);
  const where = Prisma.join(conds, ' AND ');
  const [{ n }] = await prisma.$queryRaw`SELECT COUNT(*)::int AS n FROM visits v WHERE ${where}`;
  const ids = (await prisma.$queryRaw`SELECT v.id FROM visits v WHERE ${where} ORDER BY v.started_at DESC, v.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`).map((r) => r.id);

  const rows = await prisma.visit.findMany({
    where: { id: { in: ids } },
    include: { ...visitInclude, photos: { orderBy: [{ takenAt: 'asc' }, { id: 'asc' }] } },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const orders = await ordersFor(rows.map((r) => r.clientUuid));
  const now = Date.now();
  res.json({
    page, pageSize: PAGE_SIZE, total: n, from: range.from, to: range.to,
    visits: ids.map((id) => byId.get(id)).filter(Boolean).map((v) => ({
      ...shapeVisit(v),
      photoCount: v.photos.length,
      photos: v.photos.map((p) => shapePhoto(p, now)),
      orders: orders.get(v.clientUuid) || [],
    })),
  });
}));

// Filter choices for the Visits page: agents and stores that have visits (Cashiers can't list users/stores).
router.get('/options', office, wrap(async (req, res) => {
  const [agents, stores] = await Promise.all([
    prisma.user.findMany({ where: { visits: { some: {} } }, select: { id: true, firstName: true, lastName: true }, orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }] }),
    prisma.customer.findMany({ where: { visits: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  res.json({ agents, stores });
}));

router.get('/:id', office, wrap(async (req, res) => {
  const v = await prisma.visit.findUnique({
    where: { id: req.id },
    include: { ...visitInclude, photos: { orderBy: [{ takenAt: 'asc' }, { id: 'asc' }] } },
  });
  if (!v) return fail(res, 404, 'Visit not found.');
  // Nearest GPS stop by the same agent that day (display only; stops are recomputed and have no stable id).
  const stops = await prisma.agentStop.findMany({ where: { agentId: v.agentId, day: v.day }, select: { startedAt: true, endedAt: true, durationS: true, customerId: true } });
  const t = v.startedAt.getTime();
  const dist = (s) => (t < s.startedAt.getTime() ? s.startedAt.getTime() - t : t > s.endedAt.getTime() ? t - s.endedAt.getTime() : 0);
  const near = stops.filter((s) => dist(s) <= 30 * 60000).sort((a, b) => dist(a) - dist(b))[0] || null;
  const now = Date.now();
  res.json({
    visit: {
      ...shapeVisit(v),
      photoCount: v.photos.length,
      photos: v.photos.map((p) => shapePhoto(p, now)),
      orders: (await ordersFor([v.clientUuid])).get(v.clientUuid) || [],
      stop: near && { startedAt: near.startedAt, endedAt: near.endedAt, durationS: near.durationS, atThisStore: near.customerId === v.customerId },
    },
  });
}));

module.exports = router;
