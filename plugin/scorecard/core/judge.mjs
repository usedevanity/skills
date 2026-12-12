// A verdict is a pure function of an observed value and the criterion in force before the period
// began. It is computed on every read and never stored, so it cannot drift from what it judges.
import { misfit, rulesMisfit } from './authority.mjs';
import { period } from './records.mjs';
import { versionBefore } from './state.mjs';

export const STATUSES = ['missed', 'watch', 'absent', 'unjudged', 'not-measurable', 'not-applicable', 'met'];

function rank(measure, v) {
  return measure.scale === 'ordinal' ? measure.levels.indexOf(v) : v;
}

/** Whether `value` stands in relation `op` to `target`, levels compared by their declared order. */
export function holds(op, value, target, measure) {
  if (op === 'in') return target.includes(value);
  if (op === 'eq') return value === target;
  if (op === 'ne') return value !== target;
  const a = rank(measure, value);
  const b = rank(measure, target);
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  return { lt: a < b, le: a <= b, gt: a > b, ge: a >= b }[op];
}

/** The status the first rule that holds gives, or the criterion's `else`. */
export function verdict(criterion, value, measure) {
  for (const rule of criterion.rules) if (holds(rule.op, value, rule.value, measure)) return rule.status;
  return criterion.else;
}

/** The criterion that judges a subject's measure in a period: the last fixed before it began. */
export function criterionFor(s, subject, measure, periodText) {
  const start = period(periodText).start.toISOString();
  let best = null;
  let later = null;
  for (const key of s.criteria.get(`${subject}\u0000${measure}`) ?? []) {
    const v = versionBefore(s, key, start);
    if (v && (!best || v.at > best.at)) best = v;
    const after = s.defs.get(key).versions.find((x) => x.at >= start && !x.retired);
    if (after && (!later || after.at < later.at)) later = after;
  }
  return { criterion: best, later };
}

/**
 * Every instance of a subject's measure in a period, judged: the latest observation of each
 * instance, the rule's verdict, and a person's judgment beside it when one was given.
 */
export function evaluate(s, subject, measureKey, periodText) {
  const latest = new Map();
  for (const o of s.observations) {
    if (o.subject !== subject || o.period !== periodText) continue;
    for (const item of o.items) if (item.measure === measureKey) latest.set(item.instance ?? '', { item, observation: o });
  }
  const judged = new Map();
  for (const j of s.judgments) {
    if (j.subject === subject && j.measure === measureKey && j.period === periodText) judged.set(j.instance ?? '', j);
  }
  const { criterion, later } = criterionFor(s, subject, measureKey, periodText);
  // A period is read by the measure as it stood when the period began, as it is by the criterion:
  // re-versioning a measure mid-period never changes how that period reads.
  const measure = versionBefore(s, measureKey, period(periodText).start.toISOString());
  // What a measure means, as against how it is titled or described.
  const MEANING = ['method', 'scale', 'unit', 'direction', 'levels', 'formula', 'source'];
  const sameMeaning = (a, b) => MEANING.every((f) => JSON.stringify(a?.[f]) === JSON.stringify(b?.[f]));
  // A bar is read in the meaning it was fixed for: a bar in minutes never judges hours.
  const fixedFor = criterion && s.defs.get(measureKey)?.versions.filter((v) => v.id < criterion.id).at(-1);
  const drifted = criterion && measure && fixedFor && !sameMeaning(fixedFor, measure);
  const lost = criterion && measure && criterion.rules.flatMap((r) => (r.op === 'in' ? r.value : [r.value])).find((v) => misfit(measure, v));
  const unread = criterion && measure && rulesMisfit(measure, criterion.rules);
  const unfit = !criterion ? null : !measure ? `${measureKey} was defined after ${periodText} began` : lost !== undefined ? `criterion ${criterion.id} names ${lost}, which ${measureKey} no longer has` : unread ? `criterion ${criterion.id} cannot read ${measureKey} as it stood when ${periodText} began: ${unread}` : drifted ? `criterion ${criterion.id} was fixed for ${measureKey} before it changed its meaning; a person fixes the bar again` : null;
  const results = [];
  for (const [instance, { item, observation }] of [...latest].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const r = {
      ...(instance ? { instance } : {}),
      origin: item.origin ?? observation.origin,
      by: observation.by,
      observation: observation.id,
      activity: observation.activity,
    };
    if (item.missing !== undefined) Object.assign(r, { status: 'not-measurable', missing: item.missing });
    else if (item.notApplicable !== undefined) Object.assign(r, { status: 'not-applicable', reason: item.notApplicable });
    else {
      r.value = item.value;
      // An item that names no version was admitted under the version in force when it was written.
      const versions = s.defs.get(measureKey).versions;
      const observedUnder = item.definition ? versions.find((v) => v.id === item.definition) : versions.filter((v) => v.id < observation.id).at(-1);
      const why = unfit ?? (criterion && observedUnder && !sameMeaning(observedUnder, measure) ? `${item.value} was observed under a version of ${measureKey} that changed its meaning after ${periodText} began` : null) ?? (criterion && misfit(measure, item.value) ? `${item.value} does not fit ${measureKey} as it stood when ${periodText} began` : null);
      if (why) Object.assign(r, { status: 'unjudged', note: why });
      else if (criterion) Object.assign(r, { status: verdict(criterion, item.value, measure), source: 'rule', criterion: criterion.id });
      else Object.assign(r, { status: 'unjudged', note: later ? `criterion ${later.id} was fixed after ${periodText} began, so it judges only the periods after it` : 'no criterion judges this measure for this subject' });
    }
    const j = judged.get(instance);
    if (j) {
      if (r.status !== undefined && r.source === 'rule') r.rule = r.status;
      Object.assign(r, { status: j.status, source: 'judgment', judgment: { id: j.id, by: j.by, reason: j.reason } });
    }
    results.push(r);
  }
  for (const [instance, j] of judged) {
    if (latest.has(instance)) continue;
    results.push({ ...(instance ? { instance } : {}), status: j.status, source: 'judgment', judgment: { id: j.id, by: j.by, reason: j.reason } });
  }
  if (results.length === 0) results.push({ status: 'absent', note: `no observation of ${measureKey} for ${subject} in ${periodText}` });
  return results;
}

/** How many results stand in each status. */
export function distribution(results) {
  const d = Object.fromEntries(STATUSES.map((k) => [k, 0]));
  for (const r of results) d[r.status] += 1;
  return d;
}

export function add(a, b) {
  const d = { ...a };
  for (const k of STATUSES) d[k] += b[k];
  return d;
}

/**
 * The one aggregation the registry offers, and only when a reader asks for a single verdict: any
 * miss fails, any watch warns, and only a whole set of met passes. Nothing compensates for a miss.
 */
export function floor(d) {
  if (d.missed > 0) return 'missed';
  if (d.watch > 0) return 'watch';
  if (d.met > 0 && d.absent + d.unjudged + d['not-measurable'] === 0) return 'met';
  return 'unjudged';
}
