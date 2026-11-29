// In-store barcodes. Generated codes are EAN-13 in the "200" prefix (GS1 reserves 20-29 for in-store use, so
// they never collide with manufacturer barcodes): "200" + 9-digit serial + check digit. They are all digits so
// the web POS scan lookup (digits-only) and the tablets' camera scanner (EAN-13) both work.

const PREFIX = '200';
const INTERNAL_RE = /^200\d{10}$/;

// EAN-13 check digit for the first 12 digits.
function ean13CheckDigit(d12) {
  if (!/^\d{12}$/.test(d12)) throw new Error('need 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

const isEan13 = (code) => /^\d{13}$/.test(code || '') && ean13CheckDigit(code.slice(0, 12)) === code[12];

// The code after `last` (the highest existing internal code, or null for the first one).
function nextInternalEan(last) {
  const serial = last && INTERNAL_RE.test(last) ? Number(last.slice(3, 12)) + 1 : 1;
  if (serial > 999999999) throw new Error('Internal barcode range is full.');
  const d12 = PREFIX + String(serial).padStart(9, '0');
  return d12 + ean13CheckDigit(d12);
}

module.exports = { ean13CheckDigit, isEan13, nextInternalEan, INTERNAL_RE };
