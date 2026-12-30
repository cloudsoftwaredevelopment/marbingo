// Pure maths for the stacked graph (components/StackedAreaChart.jsx).

// Round axis steps: 1, 2 or 5 times a power of ten, never smaller than minStep. → [0, step, … ] ending at or above max.
export function axisTicks(max, minStep = 1, target = 4) {
  const raw = Math.max(max, minStep) / target;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(minStep, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw));
  const out = [0];
  while (out.at(-1) < max || out.length < 2) out.push(out.at(-1) + step);
  return out;
}

// series: arrays of numbers, bottom layer first → each layer's { lo, hi } per point.
export function stackLayers(series) {
  const base = (series[0] || []).map(() => 0);
  return series.map((vals) => vals.map((v, i) => { const lo = base[i]; base[i] += v; return { lo, hi: base[i] }; }));
}

// Which date labels to print so they never touch: every nth, counted back from the newest.
export function labelledPoints(count, width, minGap = 58) {
  const every = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(width / minGap))));
  return Array.from({ length: count }, (_, i) => i).filter((i) => (count - 1 - i) % every === 0);
}
