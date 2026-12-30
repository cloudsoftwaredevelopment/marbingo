import { useEffect, useRef, useState } from 'react';
import { axisTicks, labelledPoints, stackLayers } from '../lib/stackedChart';

const H = 220, TOP = 10, BOTTOM = 26, LEFT = 56, RIGHT = 14;

// Stacked line graph, drawn by hand (the app has no chart library).
// series: [{ key, label, color, values }], bottom layer first. points: [{ tick, label, current }]. fmt/fmtAxis: number → text.
export default function StackedAreaChart({ title, points, series, fmt, fmtAxis, minStep = 1 }) {
  const box = useRef(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState(null);
  const [said, setSaid] = useState(''); // spoken only while moving with the keyboard

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { setAt(null); setSaid(''); }, [points]);

  const n = points.length;
  const totals = points.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  const ticks = axisTicks(Math.max(...totals), minStep);
  const top = ticks.at(-1);
  const w = Math.max(0, width - LEFT - RIGHT);
  const x = (i) => LEFT + (n > 1 ? (i / (n - 1)) * w : w / 2);
  const y = (v) => TOP + (1 - v / top) * (H - TOP - BOTTOM);
  const layers = stackLayers(series.map((s) => s.values));
  const line = (l, side) => l.map((p, i) => `${x(i).toFixed(1)},${y(p[side]).toFixed(1)}`);
  const when = (i) => points[i].label + (points[i].current ? ' (so far)' : '');

  function onMove(e) {
    const px = e.clientX - box.current.getBoundingClientRect().left - LEFT;
    setAt(Math.min(n - 1, Math.max(0, Math.round((px / (w || 1)) * (n - 1)))));
  }
  function onKey(e) {
    const from = at ?? n;
    const next = { ArrowLeft: from - 1, ArrowRight: at === null ? n - 1 : from + 1, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    const i = Math.min(n - 1, Math.max(0, next));
    setAt(i);
    setSaid(`${when(i)}: ${fmt(totals[i])}. ${series.map((s) => `${s.label} ${fmt(s.values[i])}`).join(', ')}.`);
  }

  return (
    <div ref={box} className="area-chart" role="group" tabIndex={0} aria-label={`${title}. Use the left and right arrow keys to read each point.`}
      onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setAt(null)} onKeyDown={onKey} onBlur={() => { setAt(null); setSaid(''); }}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={LEFT} x2={width - RIGHT} y1={y(t)} y2={y(t)} className="grid" />
              <text x={LEFT - 8} y={y(t) + 4} textAnchor="end">{fmtAxis(t)}</text>
            </g>
          ))}
          {labelledPoints(n, w).map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === n - 1 ? 'end' : 'middle'} dx={i === n - 1 ? RIGHT : 0}>{points[i].tick}</text>)}
          {layers.map((l, k) => <polygon key={series[k].key} points={[...line(l, 'hi'), ...line(l, 'lo').reverse()].join(' ')} fill={series[k].color} fillOpacity=".28" />)}
          {/* Top layer first, so where a layer is empty the line of the layer under it is the one you see. */}
          {layers.map((l, k) => <polyline key={series[k].key} points={line(l, 'hi').join(' ')} fill="none" stroke={series[k].color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />).reverse()}
          {at !== null && (
            <g>
              <line x1={x(at)} x2={x(at)} y1={TOP} y2={H - BOTTOM} className="cross" />
              {layers.map((l, k) => (series[k].values[at] > 0 ? <circle key={series[k].key} cx={x(at)} cy={y(l[at].hi)} r="4" fill={series[k].color} className="dot" /> : null))}
            </g>
          )}
        </svg>
      )}
      {at !== null && (
        <div className="chart-tip" style={x(at) > width / 2 ? { right: width - x(at) + 10 } : { left: x(at) + 10 }}>
          <span className="when">{when(at)}</span>
          <span className="sum">{fmt(totals[at])}</span>
          {[...series].reverse().map((s) => (
            <span key={s.key} className="row"><i style={{ background: s.color }} /><b>{fmt(s.values[at])}</b> {s.label}</span>
          ))}
        </div>
      )}
      <span className="sr-only" role="status">{said}</span>
    </div>
  );
}
