// One-off after the stop_kind migration: rebuilds every stored agent-day's stops so each one gets a
// traffic score, a place and its labels. Safe to run again (it only recomputes from raw points).
// Agent-days whose raw points were already purged (older than 365 days) are left as they are.
//   cd server && node scripts/backfill-stop-kinds.js
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const prisma = require('../src/db');
const { parseIso, startOfDay } = require('../src/lib/periods');
const { recomputeAgentDay } = require('../src/lib/stopRecompute');

async function main() {
  const days = await prisma.agentStop.groupBy({ by: ['agentId', 'day'], orderBy: [{ day: 'asc' }, { agentId: 'asc' }] });
  let done = 0;
  let kept = 0;
  let traffic = 0;
  for (const { agentId, day } of days) {
    const lo = startOfDay(parseIso(day));
    const points = await prisma.locationPoint.count({ where: { agentId, recordedAt: { gte: lo, lt: new Date(lo.getTime() + 86400000) } } });
    if (!points) { kept++; continue; }
    const r = await recomputeAgentDay(prisma, agentId, day);
    traffic += r.total - r.count;
    done++;
  }
  console.log(`agent-days rebuilt: ${done}, kept (no raw points left): ${kept}, traffic stops: ${traffic}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
