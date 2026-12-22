// A series read as a process: an individuals chart (XmR) with natural process limits, the mean
// ± 2.66 times the mean moving range (Wheeler). A signal says the process changed; inside the limits
// a value is routine variation, and reading a rise or a fall into it is reading noise. A reading, never
// a criterion: the limits come from the series, so a criterion on them would let it set its own bar.
import { ReadError, series } from './core/index.mjs';

const MIN = 6;
const RUN = 8;

/** For each instance of a subject's measure, its chart and the points that signal a change. */
export function signals(s, subject, measureKey) {
  const rows = series(s, subject, measureKey);
  const measure = s.defs.get(measureKey).head;
  if (!['ratio', 'interval'].includes(measure.scale)) throw new ReadError(`${measureKey} is ${measure.scale}: a process chart reads a ratio or interval measure`);
  const byInstance = new Map();
  for (const { period, results } of rows) {
    for (const r of results) if (typeof r.value === 'number') byInstance.set(r.instance ?? '', [...(byInstance.get(r.instance ?? '') ?? []), { period, value: r.value }]);
  }
  return [...byInstance].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([instance, points]) => chart(instance, points, measure.direction));
}

function chart(instance, points, direction) {
  const head = { ...(instance ? { instance } : {}), values: points.length };
  if (points.length < MIN) return { ...head, signals: [], note: `fewer than ${MIN} values: no limits yet` };
  const xs = points.map((p) => p.value);
  // Summed in units of the largest magnitude, each term at most 1 (2 for a range), so the center
  // never passes the largest double; a range of opposite extremes, and the limits, may.
  const scale = Math.max(...xs.map(Math.abs)) || 1;
  const center = (xs.reduce((a, x) => a + x / scale, 0) / xs.length) * scale;
  const mr = (xs.slice(1).reduce((a, x, i) => a + Math.abs(x / scale - xs[i] / scale), 0) / (xs.length - 1)) * scale;
  const upper = center + 2.66 * mr;
  const lower = center - 2.66 * mr;
  if (![upper, lower].every(Number.isFinite)) return { ...head, signals: [], note: 'the values are too far apart to chart in double precision' };
  // A sum in floating point misses an exact mean by a few ulps; a difference within a billionth
  // of the series' own magnitude is no side, whatever that magnitude is.
  const tol = 1e-9 * scale;
  const reading = (side) => (direction === 'up' ? (side === 'above' ? 'better' : 'worse') : direction === 'down' ? (side === 'above' ? 'worse' : 'better') : undefined);
  const sig = (p, rule, side) => ({ period: p.period, value: p.value, rule, side, ...(reading(side) ? { reading: reading(side) } : {}) });
  const out = [];
  let run = { side: null, length: 0 };
  for (const p of points) {
    const side = p.value - center > tol ? 'above' : center - p.value > tol ? 'below' : null;
    run = side && side === run.side ? { side, length: run.length + 1 } : { side, length: side ? 1 : 0 };
    if (p.value - upper > tol || lower - p.value > tol) out.push(sig(p, 'beyond', p.value > upper ? 'above' : 'below'));
    if (run.length === RUN) out.push(sig(p, 'run', side));
  }
  return { ...head, center, lower, upper, signals: out };
}
