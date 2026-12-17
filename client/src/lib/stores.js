// Wording for store matches from the server (lib/storeMatch.js): { name: 'same'|'similar'|null, phone, distanceM }.

export function distanceText(m) {
  if (m == null) return null;
  return m < 1000 ? `${m} m apart` : `${(m / 1000).toFixed(1)} km apart`;
}

// "Same name · Same phone · 40 m apart"
export function matchReasons(r) {
  return [
    r.name === 'same' ? 'Same name' : r.name === 'similar' ? 'Similar name' : null,
    r.phone ? 'Same phone' : null,
    distanceText(r.distanceM),
  ].filter(Boolean).join(' · ');
}

export const personName = (p) => (p ? `${p.firstName} ${p.lastName}`.trim() : '—');
