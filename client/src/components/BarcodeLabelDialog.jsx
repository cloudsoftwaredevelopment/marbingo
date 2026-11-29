import { useMemo, useState } from 'react';
import { useModal } from '../pages/Orders';
import { useAuth } from '../context/AuthContext';
import { peso } from '../lib/format';
import { barcodeFormat, barcodeSvg, labelCss, labelHtml, LAYOUTS, printLabels } from '../lib/barcode';
import '../styles/orders.css';

const PREF_KEY = 'mb_label_prefs';
function readPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
}
function writePrefs(p) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* storage unavailable: fine */ }
}

// Print sticker labels for one item: shop name, item name, price and the barcode of `sku`.
// price is centavos or null. `unsaved` shows a reminder that the code only scans once the item is saved.
export default function BarcodeLabelDialog({ sku, name, price, unsaved, onClose }) {
  const ref = useModal(onClose);
  const { settings } = useAuth();
  const prefs = useMemo(readPrefs, []);
  const [layout, setLayout] = useState(LAYOUTS[prefs.layout] ? prefs.layout : 'roll');
  const [copies, setCopies] = useState('1');
  const [showPrice, setShowPrice] = useState(prefs.showPrice !== false);
  const [busy, setBusy] = useState(false);

  const svg = useMemo(() => barcodeSvg(sku), [sku]);
  const n = Number(copies);
  const copiesOk = Number.isInteger(n) && n >= 1 && n <= 500;
  const label = { shop: settings?.shopName || 'Marbingo', name: name || 'Item', price: showPrice && price != null ? peso(price) : '', svg };
  const L = LAYOUTS[layout];

  async function print(e) {
    e.preventDefault();
    if (!svg || !copiesOk) return;
    writePrefs({ layout, showPrice });
    setBusy(true);
    try { await printLabels({ layout, copies: n, ...label }); } finally {
      setBusy(false);
      // The print frame took focus; bring it back so Escape/Tab keep working in the dialog.
      setTimeout(() => ref.current?.querySelector('button[type=submit]')?.focus(), 0);
    }
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="lbl-h" onSubmit={print} noValidate>
        <h2 id="lbl-h">Print barcode label</h2>
        {!svg ? (
          <div role="alert" className="banner-err">“{sku}” can’t be printed as a barcode. Use letters, digits and common symbols only, or generate a new code.</div>
        ) : (
          <div className="lbl-preview" aria-label={`Label preview for ${label.name}, barcode ${sku}`}>
            <style>{labelCss(L.w, L.h).replace(/\.(lbl|top|shop|price|name|bc)\b/g, '.lbl-preview .$1')}</style>
            <div className="lbl-scale" style={{ '--w': L.w, '--h': L.h }} dangerouslySetInnerHTML={{ __html: labelHtml(label) }} />
          </div>
        )}
        <p className="hint" style={{ margin: 0 }}>
          <span className="mono">{sku}</span> · {barcodeFormat(sku) === 'EAN13' ? 'EAN-13' : 'Code 128'}
          {unsaved && <> · <strong>Save the item</strong> so this code scans at the counter.</>}
        </p>
        <div className="grid-fit" style={{ '--min': '160px' }}>
          <div className="field">
            <label htmlFor="lbl-layout">Paper</label>
            <select id="lbl-layout" className="select" value={layout} onChange={(e) => setLayout(e.target.value)}>
              {Object.entries(LAYOUTS).map(([id, l]) => <option key={id} value={id}>{l.label}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="lbl-copies">Copies</label>
            <input id="lbl-copies" type="number" min="1" max="500" step="1" inputMode="numeric" className={'input mono' + (copiesOk ? '' : ' invalid')} value={copies} onChange={(e) => setCopies(e.target.value)} aria-invalid={!copiesOk} data-autofocus />
            {!copiesOk && <span className="err">Enter 1 to 500.</span>}
          </div>
        </div>
        {price != null && (
          <label className="check-row" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} /> Show the price on the label
          </label>
        )}
        <p className="hint" style={{ margin: 0 }}>In the print window, choose your label printer and set the paper size to match. Turn off headers and footers, and print at 100% scale.</p>
        <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          <button type="submit" className="btn btn-primary" disabled={!svg || !copiesOk || busy}>Print {copiesOk && n > 1 ? `${n} labels` : 'label'}</button>
        </div>
      </form>
    </div>
  );
}
