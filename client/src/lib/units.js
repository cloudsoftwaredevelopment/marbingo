import { useEffect, useState } from 'react';
import api from './api';
import { getUnits, setUnits } from './format';

// One shared fetch of GET /api/units; every mounted useUnits() re-renders when it (re)loads.
let pending = null;
const subscribers = new Set();

export function loadUnits(force = false) {
  if (!pending || force) {
    pending = api.get('/units')
      .then((r) => { const list = setUnits(r.data); subscribers.forEach((fn) => fn(list)); return list; })
      .catch((e) => { pending = null; throw e; });
  }
  return pending;
}

// Units as { id, label, plural, active }, including inactive ones (items may still use them).
export function useUnits() {
  const [list, setList] = useState(getUnits);
  useEffect(() => {
    subscribers.add(setList);
    loadUnits().catch(() => {});
    return () => { subscribers.delete(setList); };
  }, []);
  return list;
}
