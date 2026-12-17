import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Circle, MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { Link } from 'react-router-dom';
import api from '../../lib/api';
import { agentIcon, dotIcon, letterIcon, stopIcon, storeIcon, trafficIcon } from './icons';
import { isTraffic, numberStops, trafficHeadline } from './stopFold';
import { sessionText } from './signOutCode';
import { RING, agentName, fmtDay, fmtDur, fmtTime, haversine, relTime, storeInitials } from './util';
import { shortVersion } from '../../lib/appVersion.js';

export const DEFAULT_CENTER = [9.3105, 123.3070]; // Dumaguete City

function Controller({ armed, onMapClick, focus, fit, registry, onUserPan }) {
  const map = useMap();
  useMapEvents({
    click: (e) => { if (armed) onMapClick(e.latlng.lat, e.latlng.lng); },
    dragstart: () => { if (onUserPan) onUserPan(); }
  });
  useEffect(() => { map.getContainer().style.cursor = armed ? 'crosshair' : ''; }, [armed, map]);
  useEffect(() => {
    if (!fit) return;
    if (fit.bounds && fit.bounds.length > 1) map.fitBounds(fit.bounds, { padding: [40, 40], maxZoom: 17 });
    else if (fit.bounds && fit.bounds.length === 1) map.setView(fit.bounds[0], 16);
  }, [fit, map]);
  useEffect(() => {
    if (!focus) return undefined;
    if (focus.bounds) map.flyToBounds(focus.bounds, { padding: [60, 60], maxZoom: 17, duration: 0.6 });
    else map.flyTo(focus.pos, Math.max(map.getZoom(), 16), { duration: 0.6 });
    const t = setTimeout(() => { const m = registry.current[focus.key]; if (m) m.openPopup(); }, 700);
    return () => clearTimeout(t);
  }, [focus, map, registry]);
  return null;
}

function StorePopup({ c }) {
  const [v, setV] = useState(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let live = true;
    api.get('/tracking/visits', { params: { customerId: c.id } }).then((r) => { if (live) setV(r.data); }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [c.id]);
  const list = Array.isArray(v) ? v : v?.visits || v?.items || [];
  const sum = v?.summary;
  return (
    <div className="mp-pop">
      <strong>{c.name}</strong>
      {c.ownerName && <span>Owner: {c.ownerName}</span>}
      {c.address && <span>{c.address}</span>}
      <span className="muted">Location: {c.locationSource === 'gps' ? 'from agent GPS' : c.locationSource === 'manual' ? 'placed manually' : 'unknown'}{c.locationAccuracy != null ? ` (±${Math.round(c.locationAccuracy)} m)` : ''}</span>
      <div className="mp-pop-sec">
        <b>Visits</b>
        {err ? <span className="muted">Could not load visits.</span> : !v ? <span className="muted">Loading…</span> : (
          <>
            <span>{sum?.visits ?? list.length} total · last {sum?.lastVisitAt ? fmtDay(sum.lastVisitAt) : 'never'} · {fmtDur(sum?.totalS || 0)} on site</span>
            {list.slice(0, 5).map((s) => (
              <span key={s.id} className="mp-pop-row">{fmtDay(s.startedAt)} {fmtTime(s.startedAt)} · {agentName(s.agent)} · {fmtDur(s.durationS)}</span>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

const StoreMarker = memo(function StoreMarker({ c, moving, onMoveRequest, onMoved, registry }) {
  const [open, setOpen] = useState(false);
  const pos = useMemo(() => [c.lat, c.lng], [c.lat, c.lng]);
  const icon = useMemo(() => storeIcon(storeInitials(c.name), moving), [c.name, moving]);
  const handlers = useMemo(() => ({
    popupopen: () => setOpen(true),
    popupclose: () => setOpen(false),
    dragend: (e) => onMoved(c, e.target)
  }), [c, onMoved]);
  return (
    <Marker position={pos} icon={icon} draggable={moving} eventHandlers={handlers} ref={(m) => { registry.current['store-' + c.id] = m; }} keyboard>
      <Tooltip direction="right">{c.name}</Tooltip>
      <Popup minWidth={230}>
        {open && <StorePopup c={c} />}
        <button type="button" className="btn btn-secondary btn-sm mp-pop-btn" onClick={() => onMoveRequest(c.id)}>{moving ? 'Drag the pin, then done' : 'Move pin'}</button>
      </Popup>
    </Marker>
  );
});

// Keeps the selected agent on screen as their position changes.
function FollowAgent({ follow, agent }) {
  const map = useMap();
  const lat = agent?.last?.lat;
  const lng = agent?.last?.lng;
  useEffect(() => {
    if (follow && lat != null && lng != null) map.panInside([lat, lng], { padding: [80, 80] });
  }, [follow, lat, lng, map]);
  return null;
}

const GLIDE_MS = 800;

function AgentMarker({ a, selected, registry }) {
  // The Marker prop stays at the first position; later moves glide the Leaflet marker directly.
  const [start] = useState(() => [a.last.lat, a.last.lng]);
  const markerRef = useRef(null);
  const raf = useRef(0);
  const [now, setNow] = useState(Date.now());
  const initials = ((a.agent.firstName || '')[0] || '') + ((a.agent.lastName || '')[0] || '');
  const icon = useMemo(() => agentIcon(initials, a.status), [initials, a.status]);
  const label = { tracking: 'Tracking', signal_lost: 'Signal lost', signed_out: 'Signed out' }[a.status] || a.status;
  const { lat, lng } = a.last;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const m = markerRef.current;
    if (!m) return undefined;
    const from = m.getLatLng();
    if (from.lat === lat && from.lng === lng) return undefined;
    cancelAnimationFrame(raf.current);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || haversine([from.lat, from.lng], [lat, lng]) > 1000) { m.setLatLng([lat, lng]); return undefined; }
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / GLIDE_MS);
      m.setLatLng([from.lat + (lat - from.lat) * k, from.lng + (lng - from.lng) * k]);
      if (k < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [lat, lng]);

  return (
    <Marker position={start} icon={icon} zIndexOffset={selected ? 1000 : 500} ref={(m) => { markerRef.current = m; registry.current['agent-' + a.agent.id] = m; }}>
      <Tooltip direction="right">{agentName(a.agent)}</Tooltip>
      <Popup>
        <div className="mp-pop">
          <strong>{agentName(a.agent)}</strong>
          <span>{label}</span>
          {a.status === 'signed_out' && a.session && <span>{sessionText(a.session)}</span>}
          <span>Last seen {relTime(a.last.recordedAt, now)} ({fmtTime(a.last.recordedAt)})</span>
          {a.last.speed != null && <span>Speed {(a.last.speed * 3.6).toFixed(0)} km/h</span>}
          {a.last.battery != null && <span>Battery {Math.round(a.last.battery)}%</span>}
          <span>Today: {a.todayStops ?? 0} stops · {((a.todayDistanceM || 0) / 1000).toFixed(1)} km</span>
          {a.app !== undefined && (
            <span>{a.app ? `App v${shortVersion(a.app)}${a.app.device ? ' · ' + a.app.device : ''}` : 'App version not reported (0.15 or older)'}</span>
          )}
        </div>
      </Popup>
    </Marker>
  );
}

function TrafficVerdict({ s, onLabel }) {
  const headline = trafficHeadline(s);
  if (!headline) return null;
  const reasons = (s.reasons || []).filter((r) => r.code !== 'manager_label');
  return (
    <div className="mp-verdict">
      <span className={'mp-verdict-head' + (isTraffic(s) ? ' traffic' : '')}>{headline}</span>
      {reasons.length > 0 && (
        <ul className="mp-reasons">{reasons.slice(0, 5).map((r) => <li key={r.code}>{r.text}</li>)}</ul>
      )}
      {onLabel && (
        s.label ? (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onLabel(s, null)}>Undo the correction</button>
        ) : (
          <div className="mp-row">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onLabel(s, 'traffic')}>This was traffic</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onLabel(s, 'stop')}>This was a real stop</button>
          </div>
        )
      )}
    </div>
  );
}

const StopMarker = memo(function StopMarker({ s, n, ringColor, registry, onLabel }) {
  const pos = useMemo(() => [s.lat, s.lng], [s.lat, s.lng]);
  const traffic = isTraffic(s);
  const size = Math.round(Math.min(40, Math.max(24, 18 + Math.sqrt(s.durationS / 60) * 3.2)));
  const icon = useMemo(() => (traffic ? trafficIcon(ringColor) : stopIcon(n, size, ringColor, !s.customer)), [traffic, n, size, ringColor, s.customer]);
  return (
    <Marker position={pos} icon={icon} zIndexOffset={traffic ? 100 : 200} ref={(m) => { registry.current['stop-' + s.id] = m; }}>
      <Popup>
        <div className="mp-pop">
          <strong>{traffic ? 'Likely stuck in traffic' : s.customer ? s.customer.name : 'Unlisted place'}</strong>
          <span>{agentName(s.agent)}</span>
          <span>{fmtTime(s.startedAt)} – {fmtTime(s.endedAt)}</span>
          <span>{fmtDur(s.durationS)}</span>
          {s.customer && s.agent && <Link to={`/visits?agentId=${s.agent.id}&customerId=${s.customer.id}&from=${s.day}&to=${s.day}`}>Visit photos</Link>}
          <TrafficVerdict s={s} onLabel={onLabel} />
        </div>
      </Popup>
    </Marker>
  );
});

const RouteLine = memo(function RouteLine({ route }) {
  const segs = useMemo(() => {
    const N = Math.min(5, Math.max(1, Math.floor(route.length / 2)));
    const size = Math.ceil((route.length - 1) / N);
    const out = [];
    for (let i = 0; i < N; i++) {
      const part = route.slice(i * size, Math.min(route.length, (i + 1) * size + 1));
      if (part.length > 1) out.push({ part, o: 0.35 + (0.65 * (i + 1)) / N });
    }
    return out;
  }, [route]);
  return segs.map((s, i) => <Polyline key={i} positions={s.part} pathOptions={{ color: '#1E5B43', weight: 5, opacity: s.o, lineJoin: 'round' }} />);
});

export default function MapView(props) {
  const { stores, agents, selectedAgent, track, stops, layers, armed, onMapClick, point, radius, movingId, onMoveRequest, onMoved, focus, fit, play, agentIndex, follow, onUserPan, onLabel } = props;
  const registry = useRef({});
  const route = track?.route || [];
  const numbered = useMemo(() => numberStops(stops), [stops]);
  const startIcon = useMemo(() => letterIcon('S', 'start'), []);
  const endIcon = useMemo(() => letterIcon('E', 'end'), []);
  const playIcon = useMemo(() => dotIcon(), []);
  const followed = follow && selectedAgent ? agents.find((a) => String(a.agent.id) === String(selectedAgent)) : null;
  const showAgents = layers.agents ? agents.filter((a) => a.last) : [];

  return (
    <MapContainer center={DEFAULT_CENTER} zoom={14} className="mp-map" aria-label="Map of store locations and field agent positions" scrollWheelZoom>
      <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap contributors" maxZoom={19} />
      <Controller armed={armed} onMapClick={onMapClick} focus={focus} fit={fit} registry={registry} onUserPan={onUserPan} />
      <FollowAgent follow={!!followed} agent={followed} />
      {point && <Circle center={[point.lat, point.lng]} radius={radius} pathOptions={{ color: '#1E5B43', weight: 2, fillColor: '#1E5B43', fillOpacity: 0.12 }} />}
      {point && <Marker position={[point.lat, point.lng]} icon={letterIcon('+', 'pt')} interactive={false} />}
      {layers.route && route.length > 1 && <RouteLine route={route} />}
      {layers.route && route.length > 1 && <Marker position={route[0]} icon={startIcon} interactive={false} />}
      {layers.route && route.length > 1 && !(layers.agents && selectedAgent) && <Marker position={route[route.length - 1]} icon={endIcon} interactive={false} />}
      {layers.route && play && <Marker position={play} icon={playIcon} interactive={false} zIndexOffset={900} />}
      {layers.stores && stores.map((c) => (
        <StoreMarker key={c.id} c={c} moving={movingId === c.id} onMoveRequest={onMoveRequest} onMoved={onMoved} registry={registry} />
      ))}
      {layers.stops && numbered.map(({ s, n }) => (
        <StopMarker key={s.id} s={s} n={n} ringColor={selectedAgent ? null : RING[(agentIndex[s.agent.id] || 0) % RING.length]} registry={registry} onLabel={onLabel} />
      ))}
      {showAgents.map((a) => <AgentMarker key={a.agent.id} a={a} selected={String(a.agent.id) === String(selectedAgent)} registry={registry} />)}
    </MapContainer>
  );
}
