import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiError } from '../lib/api';
import FilterPanel from './map/FilterPanel';
import MapView from './map/MapView';
import { Playback, Summary, Timeline, VisitsHere } from './map/Timeline';
import SignOutCodeDialog from './map/SignOutCodeDialog';
import DeviceLog, { DeviceAlerts } from './map/DeviceLog';
import { appendPointsToTrack, mergeFetchedTrack, mergeLiveList, mergePointsIntoAgents, staleTracking } from './map/liveMerge';
import { applyLabel } from './map/stopFold';
import { useLiveStream } from './map/useLiveStream';
import { agentName, fmtYmd, hasLoc, todayYmd } from './map/util';
import '../styles/forms.css';
import '../styles/map.css';

const list = (d, key) => (Array.isArray(d) ? d : d?.[key] || []);

// Query params for the current filters (shared by the filter effect and the live refreshes).
const trackParams = (x) => ({ agentId: x.agentId, date: x.date, from: x.timeFrom || undefined, to: x.timeTo || undefined });
function stopParamsOf(x) {
  const p = { agentId: x.agentId || undefined, from: x.date, to: x.date, timeFrom: x.timeFrom || undefined, timeTo: x.timeTo || undefined, minMinutes: x.minMinutes };
  if (x.customerId) p.customerId = x.customerId;
  else if (x.point) { p.near = `${x.point.lat},${x.point.lng}`; p.radius = x.radius; }
  return p;
}

export default function EcosystemMap() {
  const [sp] = useSearchParams();
  const [f, setF] = useState(() => ({
    agentId: sp.get('agentId') || '', date: todayYmd(), timeFrom: '', timeTo: '',
    customerId: sp.get('customerId') || '', point: null, radius: 300, minMinutes: 3
  }));
  const set = useCallback((p) => setF((x) => ({ ...x, ...p })), []);
  const [layers, setLayers] = useState({ stores: true, agents: true, route: true, stops: true });
  const [agents, setAgents] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [unplaced, setUnplaced] = useState([]);
  const [track, setTrack] = useState(null);
  const [stops, setStops] = useState([]);
  const [deviceLog, setDeviceLog] = useState(null);
  const [codeFor, setCodeFor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [armed, setArmed] = useState(null); // {kind:'point'} | {kind:'place', id, name}
  const [movingId, setMovingId] = useState(null);
  const [focus, setFocus] = useState(null);
  const [fit, setFit] = useState(null);
  const [playPos, setPlayPos] = useState(null);
  const [fitted, setFitted] = useState(false);

  const [follow, setFollow] = useState(true);
  useEffect(() => { setFollow(true); }, [f.agentId]);
  const onUserPan = useCallback(() => setFollow(false), []);

  // Refs let the stream handlers read current state without re-subscribing.
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const fRef = useRef(f);
  fRef.current = f;

  const loadLive = useCallback(() => {
    if (document.hidden) return Promise.resolve(null);
    return api.get('/tracking/live')
      .then((r) => { const next = list(r.data, 'agents'); setAgents((prev) => mergeLiveList(prev, next)); return next; })
      .catch((e) => { setError(apiError(e).message); return null; });
  }, []);

  // Re-reads today's track without touching loading/fit, so the manager's pan and zoom stay.
  const trackBusy = useRef(false);
  const quietTrackRefresh = useCallback(() => {
    const x = fRef.current;
    if (!x.agentId || x.date !== todayYmd() || trackBusy.current) return;
    trackBusy.current = true;
    api.get('/tracking/track', { params: trackParams(x) })
      .then((r) => {
        const cur = fRef.current;
        if (cur.agentId === x.agentId && cur.date === x.date && cur.timeFrom === x.timeFrom && cur.timeTo === x.timeTo) setTrack((prev) => mergeFetchedTrack(prev, r.data));
      })
      .catch(() => {})
      .finally(() => { trackBusy.current = false; });
  }, []);

  // Points arrive in bursts; apply them in one pass every 250 ms.
  const buffer = useRef([]);
  const trackRef = useRef(track);
  trackRef.current = track;
  const flushTimer = useRef(null);
  const lastUnknownLoad = useRef(0);
  const unknownIds = useRef(new Set());
  const deviceTimer = useRef(null);
  const lastBigRefresh = useRef(0);
  const connectedOnce = useRef(false);

  // At most one stops reload per 15 s, with a trailing run so the last change of a burst isn't missed.
  const stopsTimer = useRef(null);
  const stopsLast = useRef(0);
  const reloadStops = useCallback(() => {
    stopsTimer.current = null;
    stopsLast.current = Date.now();
    const params = stopParamsOf(fRef.current);
    api.get('/tracking/stops', { params })
      .then((r) => { if (JSON.stringify(stopParamsOf(fRef.current)) === JSON.stringify(params)) setStops(list(r.data, 'stops')); })
      .catch(() => {});
  }, []);
  const reloadStopsSoon = useCallback(() => {
    if (stopsTimer.current) return;
    stopsTimer.current = setTimeout(reloadStops, Math.max(0, 15000 - (Date.now() - stopsLast.current)));
  }, [reloadStops]);

  const flushPoints = useCallback(() => {
    flushTimer.current = null;
    const batch = buffer.current;
    buffer.current = [];
    const x = fRef.current;
    const today = todayYmd();
    let refresh = false;
    let mine = false;
    for (const p of batch) {
      const known = agentsRef.current.some((a) => a.agent.id === p.agentId);
      if (!known && !unknownIds.current.has(p.agentId) && Date.now() - lastUnknownLoad.current > 60000) {
        lastUnknownLoad.current = Date.now();
        loadLive().then((next) => { if (next && !next.some((a) => a.agent.id === p.agentId)) unknownIds.current.add(p.agentId); });
      }
      setAgents((prev) => mergePointsIntoAgents(prev, p.agentId, p.points, Date.parse(p.serverTime) || Date.now()).agents);
      setTrack((t) => appendPointsToTrack(t, p.agentId, p.points, { date: x.date, timeFrom: x.timeFrom, timeTo: x.timeTo, today }));
      if (String(p.agentId) === String(x.agentId)) { mine = true; refresh = refresh || p.more; }
    }
    // A long session piles up local points: swap in the server's thinned track, at most once a minute.
    const big = mine && (trackRef.current?.points?.length || 0) > 3000 && Date.now() - lastBigRefresh.current > 60000;
    if (big) lastBigRefresh.current = Date.now();
    if (refresh || big) quietTrackRefresh();
  }, [loadLive, quietTrackRefresh]);

  const onEvent = useCallback(({ event, data }) => {
    if (event === 'ready') {
      // Catch up on anything missed while disconnected (the first connect follows the page's own load).
      loadLive();
      quietTrackRefresh();
      if (connectedOnce.current) reloadStopsSoon();
      connectedOnce.current = true;
      return;
    }
    if (event === 'points') {
      if (!data || !Array.isArray(data.points)) return;
      buffer.current.push(data);
      if (!flushTimer.current) flushTimer.current = setTimeout(flushPoints, 250);
      return;
    }
    if (event === 'device') {
      clearTimeout(deviceTimer.current);
      deviceTimer.current = setTimeout(loadLive, 2000);
      return;
    }
    if (event === 'stops') {
      if (!data) return;
      if (data.day === todayYmd()) setAgents((prev) => prev.map((a) => (a.agent.id === data.agentId ? { ...a, todayStops: data.count } : a)));
      const x = fRef.current;
      if ((!x.agentId || String(x.agentId) === String(data.agentId)) && data.day === x.date) reloadStopsSoon();
    }
  }, [loadLive, quietTrackRefresh, flushPoints, reloadStopsSoon]);

  const live = useLiveStream({ onEvent });
  useEffect(() => () => { clearTimeout(flushTimer.current); clearTimeout(deviceTimer.current); clearTimeout(stopsTimer.current); }, []);

  // Live agents: load now and when the tab comes back. A (re)connect reloads them through 'ready'.
  useEffect(() => {
    loadLive();
    document.addEventListener('visibilitychange', loadLive);
    return () => document.removeEventListener('visibilitychange', loadLive);
  }, [loadLive]);
  // Safety-net poll, slower while the stream is healthy.
  useEffect(() => {
    const t = setInterval(loadLive, live === 'live' ? 60000 : 30000);
    return () => clearInterval(t);
  }, [live, loadLive]);

  // Big tracks and missed points: re-sync every 5 min while live.
  useEffect(() => {
    if (live !== 'live') return undefined;
    const t = setInterval(quietTrackRefresh, 300000);
    return () => clearInterval(t);
  }, [live, quietTrackRefresh]);

  // A "tracking" agent with an old last point means we missed something: ask the server.
  useEffect(() => {
    let lastKick = 0;
    const t = setInterval(() => {
      if (Date.now() - lastKick < 30000 || !staleTracking(agentsRef.current, Date.now())) return;
      lastKick = Date.now();
      loadLive();
    }, 15000);
    return () => clearInterval(t);
  }, [loadLive]);

  const loadStores = useCallback(() => {
    api.get('/customers').then((r) => setCustomers(list(r.data, 'customers'))).catch((e) => setError(apiError(e).message));
    api.get('/customers', { params: { located: 0 } }).then((r) => setUnplaced(list(r.data, 'customers'))).catch(() => {});
  }, []);
  useEffect(loadStores, [loadStores]);

  const located = useMemo(() => customers.filter(hasLoc), [customers]);
  const agentIndex = useMemo(() => Object.fromEntries(agents.map((a, i) => [a.agent.id, i])), [agents]);
  const agent = agents.find((a) => String(a.agent.id) === String(f.agentId))?.agent;

  // Initial fit: the selected store from the URL, else every store.
  useEffect(() => {
    if (fitted || !customers.length) return;
    setFitted(true);
    const c = customers.find((x) => String(x.id) === String(f.customerId));
    if (c && hasLoc(c)) setFocus({ key: 'store-' + c.id, pos: [c.lat, c.lng] });
    else if (located.length) setFit({ bounds: located.map((x) => [x.lat, x.lng]) });
  }, [customers, located, fitted, f.customerId]);

  // Route + stops for the current filters.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    const trackReq = f.agentId ? api.get('/tracking/track', { params: trackParams(f) }) : Promise.resolve({ data: null });
    const stopParams = stopParamsOf(f);
    Promise.all([trackReq, api.get('/tracking/stops', { params: stopParams })])
      .then(([t, s]) => {
        if (!live) return;
        // Same agent and day without a time clip: keep live points that arrived while this loaded.
        setTrack((prev) => (f.timeFrom || f.timeTo ? t.data : mergeFetchedTrack(prev, t.data)));
        setStops(list(s.data, 'stops'));
        const r = t.data?.route;
        if (r && r.length) setFit({ bounds: r });
      })
      .catch((e) => { if (live) { setError(apiError(e).message); setTrack(null); setStops([]); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [f.agentId, f.date, f.timeFrom, f.timeTo, f.customerId, f.point, f.radius, f.minMinutes]);

  // Device log for the selected agent-day; refreshed with the live list so open gaps keep growing.
  useEffect(() => {
    setDeviceLog(null);
    if (!f.agentId) return undefined;
    let live = true;
    const load = () => {
      if (document.hidden) return;
      api.get('/tracking/device-log', { params: { agentId: f.agentId, date: f.date } })
        .then((r) => { if (live) setDeviceLog(r.data); })
        .catch(() => { if (live) setDeviceLog(null); });
    };
    load();
    const t = f.date === todayYmd() ? setInterval(load, 60000) : null;
    return () => { live = false; if (t) clearInterval(t); };
  }, [f.agentId, f.date]);

  const flash = (m) => { setToast(m); setTimeout(() => setToast(''), 4000); };

  // A manager corrects the traffic guess. Shown at once; the server's rebuilt stop replaces it.
  const onLabel = useCallback((stop, label) => {
    setStops((prev) => prev.map((x) => (x.id === stop.id ? applyLabel(x, label) : x)));
    const x = fRef.current;
    api.post(`/tracking/stops/${stop.id}/label`, { kind: label })
      .then((r) => {
        setStops((prev) => prev.map((s) => (s.id === stop.id ? r.data : s)));
        // The server rebuilt the whole agent-day, so every stop has a new id: reload now, not in 15 s.
        clearTimeout(stopsTimer.current);
        reloadStops();
        setToast(label === 'traffic' ? 'Marked as traffic.' : label === 'stop' ? 'Marked as a real stop.' : 'Correction removed.');
        setTimeout(() => setToast(''), 4000);
        if (x.agentId) {
          api.get('/tracking/track', { params: trackParams(x) })
            .then((t) => { if (JSON.stringify(trackParams(fRef.current)) === JSON.stringify(trackParams(x))) setTrack((prev) => mergeFetchedTrack(prev, t.data)); })
            .catch(() => {});
        }
      })
      .catch((e) => {
        setStops((prev) => prev.map((s) => (s.id === stop.id ? stop : s)));
        setError(apiError(e).message);
      });
  }, [reloadStops]);

  async function onMapClick(lat, lng) {
    const a = armed;
    setArmed(null);
    if (!a) return;
    if (a.kind === 'point') { set({ point: { lat, lng }, customerId: '' }); return; }
    try {
      await api.put(`/customers/${a.id}/location`, { lat, lng });
      flash(`${a.name} placed on the map.`);
      loadStores();
      setFocus({ key: 'store-' + a.id, pos: [lat, lng] });
    } catch (e) { setError(apiError(e).message); }
  }

  const onMoved = useCallback(async (c, marker) => {
    const { lat, lng } = marker.getLatLng();
    try {
      await api.put(`/customers/${c.id}/location`, { lat, lng });
      flash(`${c.name} pin moved.`);
      setMovingId(null);
      loadStores();
    } catch (e) {
      marker.setLatLng([c.lat, c.lng]);
      setError(apiError(e).message);
    }
  }, [loadStores]);

  const toggleMove = useCallback((id) => setMovingId((m) => (m === id ? null : id)), []);
  const doFocus = (x) => setFocus({ ...x, n: Date.now() });
  const clearPoint = () => set({ point: null });
  const toggleLayer = (k) => setLayers((l) => ({ ...l, [k]: !l[k] }));

  const single = !!f.agentId;
  const hasFilter = !!(f.customerId || f.point);
  const empty = !loading && !error && single && !stops.length && !(track?.points?.length);
  const liveState = live === 'live' ? 'live' : live === 'paused' || live === 'stopped' ? 'paused' : 'reconnecting';
  const liveLabel = { live: 'Live', reconnecting: 'Reconnecting…', paused: 'Paused' }[liveState]; // the dot is CSS
  const canFollow = single && f.date === todayYmd();
  const mapStores = f.customerId ? located : located;

  return (
    <div className="page-col mp-page">
      <header className="page-head">
        <p className="eyebrow">Field sales</p>
        <div className="mp-titlebar">
          <h1 className="page-title">Ecosystem Map</h1>
          <span role="status" className={'mp-live ' + liveState}><span className="mp-live-dot" aria-hidden="true" />{liveLabel}</span>
          {canFollow && <button type="button" className="mp-follow" aria-pressed={follow} onClick={() => setFollow((v) => !v)}>Follow</button>}
        </div>
      </header>
      {toast && <div role="status" className="banner-ok"><span>{toast}</span></div>}
      {error && <div role="alert" className="banner-err">{error}</div>}
      {armed && (
        <div role="status" className="banner-ok">
          <span>{armed.kind === 'point' ? 'Click the map to set the point.' : `Click the map to place ${armed.name}.`}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setArmed(null)}>Cancel</button>
        </div>
      )}

      <div className="mp-layout">
        <div className="mp-panel">
          <FilterPanel f={f} set={set} agents={agents} stores={located} layers={layers} toggleLayer={toggleLayer} armed={armed} setArmed={setArmed} onClearPoint={clearPoint} />
          <div aria-live="polite" className="mp-status">
            {loading && <p className="hint">Loading…</p>}
            {empty && <p className="empty card">No GPS data for {agentName(agent) || 'this agent'} on {fmtYmd(f.date)}.</p>}
            {!loading && !single && !stops.length && !error && <p className="hint">No stops found for {fmtYmd(f.date)} with these filters.</p>}
            {single && track && track.snapped === false && <p className="hint">Showing raw GPS trail (road snapping unavailable)</p>}
          </div>
          {!single && <DeviceAlerts agents={agents} onPick={(id) => set({ agentId: String(id) })} />}
          {single && track && <Summary track={track} />}
          {single && agent && (
            <div className="mp-row">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCodeFor(agent)}>Sign-out code</button>
            </div>
          )}
          {single && <DeviceLog log={deviceLog} />}
          {single && track && <Playback track={track} onPos={setPlayPos} resetKey={[f.agentId, f.date, f.timeFrom, f.timeTo].join('|')} />}
          {single && <Timeline stops={stops} track={track} onFocus={doFocus} />}
          {!single && hasFilter && <VisitsHere stops={stops} />}
          {unplaced.length > 0 && (
            <section className="card mp-unplaced" aria-label="Unplaced stores">
              <h3 className="h2" style={{ fontSize: 16, marginBottom: 4 }}>Unplaced stores</h3>
              <p className="hint" style={{ margin: '0 0 8px' }}>{unplaced.length} without a location.</p>
              <ul className="mp-list">
                {unplaced.map((c) => (
                  <li key={c.id} className="mp-row" style={{ justifyContent: 'space-between' }}>
                    <span>{c.name}</span>
                    <button type="button" className="btn btn-secondary btn-sm" aria-pressed={armed?.id === c.id} onClick={() => setArmed({ kind: 'place', id: c.id, name: c.name })}>Place on map</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="mp-mapbox">
          <MapView stores={mapStores} agents={agents} selectedAgent={f.agentId} track={single ? track : null} stops={stops}
            layers={layers} armed={!!armed} onMapClick={onMapClick} point={f.point} radius={f.radius} movingId={movingId}
            onMoveRequest={toggleMove} onMoved={onMoved} focus={focus} fit={fit} play={single ? playPos : null} agentIndex={agentIndex} follow={follow && canFollow} onUserPan={onUserPan} onLabel={onLabel} />
        </div>
      </div>
      {codeFor && <SignOutCodeDialog agent={codeFor} onClose={() => setCodeFor(null)} />}
    </div>
  );
}
