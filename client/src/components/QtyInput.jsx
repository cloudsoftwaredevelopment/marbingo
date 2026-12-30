import { levelsOf } from '../lib/packaging';
import { unitPlural } from '../lib/format';

// A quantity typed as cases, inner boxes and pieces: one box per level the item has, so a piece-only item gets just one.
// value: { cs, ib, pc } as typed; lib/packaging joinQty turns it into pieces. `label` names the boxes for screen readers.
export default function QtyInput({ id, item, value, onChange, label, invalid = false, describedBy, firstRef, autoFocus = false, placeholder, onKeyDown }) {
  const levels = levelsOf(item);
  return (
    <div className="qty-levels" role={levels.length > 1 ? 'group' : undefined} aria-label={levels.length > 1 ? label : undefined}>
      {levels.map((l, i) => {
        const pieces = l.key === 'pc';
        const name = pieces ? unitPlural(item.unit) : l.name;
        return (
          <span key={l.key}>
            {levels.length > 1 && <span className="lv" aria-hidden="true">{pieces && item.unit !== 'pc' ? name : l.label}</span>}
            <input id={i === 0 ? id : undefined} ref={i === 0 ? firstRef : undefined} data-autofocus={autoFocus && i === 0 ? true : undefined}
              className={'input mono' + (invalid ? ' invalid' : '')} inputMode="numeric" autoComplete="off" placeholder={placeholder}
              aria-label={levels.length > 1 ? `${label}: ${name}` : label} aria-invalid={invalid} aria-describedby={describedBy}
              value={value?.[l.key] ?? ''} onChange={(e) => onChange({ ...value, [l.key]: e.target.value })} onKeyDown={onKeyDown} />
          </span>
        );
      })}
    </div>
  );
}
