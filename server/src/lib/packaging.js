// Pure rules for how an item is packed: by the piece only, by the case (CS), or by the case with inner boxes (IB).
// Stock, orders and prices stay in base units (pieces); sizes here are pieces too. No DB.
const { toCentavos } = require('./http');

const MAX_PCS = 99999; // the tablets' quantity limit

// null when blank, NaN when it is not a whole number of at least 2.
function size(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 2 && n <= MAX_PCS ? n : NaN;
}

// raw: { casePcs, innerPcs, casePrice, innerPrice }; prices are pesos for the whole case or inner box, and optional.
// null = piece only. → { fields, casePcs, innerPcs, prices: { CS, IB } (centavos or null), warnings }
function parsePackaging(raw) {
  const none = { fields: {}, casePcs: null, innerPcs: null, prices: { CS: null, IB: null }, warnings: [] };
  if (raw === null) return none;
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ...none, fields: { packaging: 'Packaging could not be read.' } };

  const fields = {};
  const casePcs = size(raw.casePcs);
  const innerPcs = size(raw.innerPcs);
  const whole = `Enter a whole number from 2 to ${MAX_PCS}.`;
  if (Number.isNaN(casePcs)) fields.casePcs = whole;
  if (Number.isNaN(innerPcs)) fields.innerPcs = whole;
  if (!fields.casePcs && !fields.innerPcs && innerPcs !== null) {
    if (casePcs === null) fields.casePcs = 'Enter how many are in a case.';
    else if (casePcs <= innerPcs || casePcs % innerPcs) fields.innerPcs = 'A case must hold 2 or more full inner boxes.';
  }

  const prices = { CS: null, IB: null };
  for (const [code, key, pcs] of [['CS', 'casePrice', casePcs], ['IB', 'innerPrice', innerPcs]]) {
    if (pcs === null) continue; // no such level, so no price
    const c = toCentavos(typeof raw[key] === 'string' ? raw[key].trim() : raw[key]);
    if (c !== null && !(c > 0)) fields[key] = 'Enter a price above 0, or leave it blank.';
    else prices[code] = c;
  }
  if (Object.keys(fields).length) return { ...none, fields };

  const warnings = [];
  const inners = innerPcs ? casePcs / innerPcs : 0;
  if (prices.CS && prices.IB && prices.CS >= inners * prices.IB) warnings.push(`The case is not cheaper than buying ${inners} inner boxes.`);
  return { fields, casePcs, innerPcs, prices, warnings };
}

// The priced levels as pack rows for validatePacks ({ packTypeId, size, price in pesos }). Sizes always come from the packaging.
function packagingPacks(pg, types) {
  const idOf = {};
  for (const t of types) if (t.code) idOf[t.code] = t.id;
  return [['CS', pg.casePcs], ['IB', pg.innerPcs]]
    .filter(([code]) => pg.prices[code] !== null)
    .map(([code, pcs]) => ({ packTypeId: idOf[code], size: pcs, price: pg.prices[code] / 100 }));
}

module.exports = { MAX_PCS, parsePackaging, packagingPacks };
