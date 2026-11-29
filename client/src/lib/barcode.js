import JsBarcode from 'jsbarcode';

// Same rule as server/src/lib/barcode.js. Generated codes are in-store EAN-13s ("200…").
export function isEan13(code) {
  if (!/^\d{13}$/.test(code || '')) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

// Valid EAN-13s print as EAN-13 (what shop scanners expect); anything else as Code 128.
export const barcodeFormat = (code) => (isEan13(code) ? 'EAN13' : 'CODE128');

// Barcode as SVG markup that scales to its box, or null if the code can't be encoded (e.g. non-ASCII).
export function barcodeSvg(code) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  let ok = true;
  try {
    JsBarcode(svg, code, {
      format: barcodeFormat(code), width: 2, height: 60, margin: 6, fontSize: 16,
      font: 'Arial, Helvetica, sans-serif', textMargin: 2, background: '#ffffff', lineColor: '#000000',
      valid: (v) => { ok = v; }
    });
  } catch { ok = false; }
  if (!ok) return null;
  const w = svg.getAttribute('width'), h = svg.getAttribute('height');
  svg.setAttribute('viewBox', `0 0 ${parseFloat(w)} ${parseFloat(h)}`);
  svg.removeAttribute('width'); svg.removeAttribute('height'); svg.removeAttribute('style');
  return svg.outerHTML;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Layouts. "roll": one label per page for a thermal label printer. "a4": 21 per A4 sheet (63.5 × 38.1 mm,
// the common 3 × 7 sticker sheet) with light cut lines, which also works on plain paper.
export const LAYOUTS = {
  roll: { label: 'Label printer, 50 × 30 mm', page: '@page { size: 50mm 30mm; margin: 0; }', sheet: '', w: 50, h: 30 },
  a4: {
    label: 'A4 sheet, 21 labels (63.5 × 38.1 mm)',
    page: '@page { size: A4; margin: 0; }',
    sheet: '.sheet { display: grid; grid-template-columns: repeat(3, 63.5mm); grid-auto-rows: 38.1mm; column-gap: 2.5mm; padding: 15.1mm 7.2mm 0; } .lbl { outline: 0.2mm dashed #bbb; outline-offset: -0.1mm; } .lbl:nth-child(21n) { break-after: page; }',
    w: 63.5, h: 38.1
  }
};

// One label's inner HTML. price is preformatted text or ''.
export const labelHtml = ({ shop, name, price, svg }) => `
  <div class="lbl">
    <div class="top"><span class="shop">${esc(shop)}</span>${price ? `<span class="price">${esc(price)}</span>` : ''}</div>
    <div class="name">${esc(name)}</div>
    <div class="bc">${svg}</div>
  </div>`;

export const labelCss = (w, h) => `
  .lbl { box-sizing: border-box; width: ${w}mm; height: ${h}mm; padding: 1.5mm 2mm 1mm; display: flex; flex-direction: column; overflow: hidden; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; break-inside: avoid; }
  .top { display: flex; justify-content: space-between; align-items: baseline; gap: 2mm; }
  .shop { font-size: 6.5pt; text-transform: uppercase; letter-spacing: .03em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .price { font-size: 10pt; font-weight: 700; white-space: nowrap; }
  .name { font-size: 8pt; font-weight: 700; line-height: 1.15; max-height: 2.3em; overflow: hidden; overflow-wrap: anywhere; margin-top: .4mm; }
  .bc { flex: 1; min-height: 0; display: flex; align-items: flex-end; justify-content: center; }
  .bc svg { width: 100%; height: 100%; }`;

// Prints `copies` labels through a hidden iframe (no pop-up to block). Resolves when the dialog was opened.
export function printLabels({ layout, copies, ...label }) {
  const L = LAYOUTS[layout] || LAYOUTS.roll;
  const one = labelHtml(label);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(label.name)} label</title><style>
    ${L.page}
    html, body { margin: 0; padding: 0; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    ${labelCss(L.w, L.h)}
    ${layout === 'roll' ? '.lbl { break-after: page; } .lbl:last-child { break-after: auto; }' : L.sheet}
  </style></head><body><div class="sheet">${Array.from({ length: copies }, () => one).join('')}</div></body></html>`;

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open(); doc.write(html); doc.close();
  const win = frame.contentWindow;
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup);
  setTimeout(cleanup, 60000); // fallback for browsers without afterprint
  return new Promise((resolve) => setTimeout(() => { win.focus(); win.print(); resolve(); }, 100));
}
