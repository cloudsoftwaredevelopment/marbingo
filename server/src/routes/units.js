const router = require('express').Router();
const prisma = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { fail, wrap, idParam } = require('../lib/http');
const { parseUnit } = require('../lib/units');

router.param('id', idParam('Unit not found.'));
router.use(authenticate);
const manager = requireRole('MANAGER');

async function itemCounts() {
  const rows = await prisma.item.groupBy({ by: ['unit'], _count: { _all: true } });
  return new Map(rows.map((r) => [r.unit, r._count._all]));
}

// All units, inactive included (existing items may still use them, so clients need their labels).
// ?counts=1 adds itemCount (Admin screen).
router.get('/', wrap(async (req, res) => {
  const rows = await prisma.unit.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
  if (req.query.counts !== '1') return res.json(rows);
  const counts = await itemCounts();
  res.json(rows.map((u) => ({ ...u, itemCount: counts.get(u.code) || 0 })));
}));

// 409s when another unit already has this code or (case-insensitive) name.
async function taken(res, { code, name }, exceptId) {
  if (code) {
    const other = await prisma.unit.findUnique({ where: { code } });
    if (other && other.id !== exceptId) {
      const msg = `The code "${code}" is already used by ${other.name}.`;
      fail(res, 409, msg, { code: msg });
      return true;
    }
  }
  if (name) {
    const other = await prisma.unit.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
    if (other && other.id !== exceptId) {
      const msg = `"${other.name}" already exists.`;
      fail(res, 409, msg, { name: msg });
      return true;
    }
  }
  return false;
}

router.post('/', manager, wrap(async (req, res) => {
  const { fields, data } = parseUnit(req.body, false);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  if (await taken(res, data)) return;
  const last = await prisma.unit.aggregate({ _max: { sort: true } });
  const created = await prisma.unit.create({ data: { ...data, active: true, sort: (last._max.sort || 0) + 1 } });
  res.status(201).json(created);
}));

// Rename / change plural / (de)activate. The code cannot change: items store it.
router.put('/:id', manager, wrap(async (req, res) => {
  const id = req.id;
  const unit = await prisma.unit.findUnique({ where: { id } });
  if (!unit) return fail(res, 404, 'Unit not found.');
  if (req.body?.code !== undefined && String(req.body.code).trim().toLowerCase() !== unit.code) {
    return fail(res, 400, 'A unit code cannot be changed. Add a new unit instead.', { code: 'A unit code cannot be changed.' });
  }
  const { fields, data } = parseUnit(req.body, true);
  if (Object.keys(fields).length) return fail(res, 400, 'Check the highlighted fields.', fields);
  if (data.name && (await taken(res, { name: data.name }, id))) return;
  res.json(await prisma.unit.update({ where: { id }, data }));
}));

router.delete('/:id', manager, wrap(async (req, res) => {
  const id = req.id;
  const unit = await prisma.unit.findUnique({ where: { id } });
  if (!unit) return fail(res, 404, 'Unit not found.');
  const n = await prisma.item.count({ where: { unit: unit.code } });
  if (n) return fail(res, 409, `In use by ${n} item${n === 1 ? '' : 's'} — deactivate it instead.`);
  await prisma.unit.delete({ where: { id } });
  res.json({ ok: true });
}));

module.exports = router;
