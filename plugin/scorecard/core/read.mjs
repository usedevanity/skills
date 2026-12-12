// What a reader sees. The default view of any node is the distribution of its children's statuses,
// worst first: a mean would let a met hide a missed.
import { distribution, evaluate, STATUSES } from './judge.mjs';
import { period } from './records.mjs';

const ZERO = Object.fromEntries(STATUSES.map((k) => [k, 0]));
const order = (status) => STATUSES.indexOf(status);
const live = (s, key) => {
  const d = s.defs.get(key);
  return d && !d.head.retired ? d.head : null;
};
const liveOf = (s, kind) => [...s.defs.values()].filter((d) => d.kind === kind && !d.head.retired).map((d) => d.head);

export class ReadError extends Error {}

/** A scorecard in one period: its elements as a tree, each measure judged, each node a distribution. */
export function readScorecard(s, key, { period: periodText, subject } = {}) {
  const card = live(s, key);
  if (!card || s.defs.get(key).kind !== 'scorecard') throw new ReadError(`${key} is not a live scorecard`);
  if (!period(periodText)) throw new ReadError(`${periodText} is not a period: 2026, 2026-Q4, 2026-12, 2026-W50 or 2026-12-12`);
  const who = subject ?? card.subject;
  const elements = liveOf(s, 'element').filter((e) => e.scorecard === key);
  const links = liveOf(s, 'link');
  const worst = [];
  // A node's distribution counts each verdict once, however many paths lead to it: a measure under
  // two objectives shows in both, and once in whatever holds them both.
  const held = new WeakMap();
  const evaluated = new Map();
  const tally = (verdicts) => {
    const d = { ...ZERO };
    for (const status of verdicts.values()) d[status] += 1;
    return d;
  };

  const measureNode = (m) => {
    let results = evaluated.get(m.key);
    if (!results) {
      results = evaluate(s, who, m.key, periodText);
      evaluated.set(m.key, results);
      for (const r of results) if (['missed', 'watch'].includes(r.status)) worst.push({ measure: m.key, ...r });
    }
    const out = {
      key: m.key,
      title: m.title,
      ...(m.unit ? { unit: m.unit } : {}),
      ...(m.direction ? { direction: m.direction } : {}),
      version: m.id,
      results,
      distribution: distribution(results),
    };
    held.set(out, new Map(results.map((r, i) => [`${m.key}\u0000${r.instance ?? ''}\u0000${r.instance === undefined ? i : ''}`, r.status])));
    return out;
  };

  const reached = new Set();
  const node = (e) => {
    reached.add(e.key);
    // An initiative is shown by what it supports, never as a child, so what sits under one is a root.
    const children = elements.filter((c) => c.parent === e.key && c.type !== 'initiative' && !reached.has(c.key)).sort((a, b) => (a.key < b.key ? -1 : 1)).map(node);
    const measures = [...new Set(links.filter((l) => l.type === 'measures' && l.to === e.key).map((l) => l.from))].map((k) => live(s, k)).filter(Boolean).sort((a, b) => (a.key < b.key ? -1 : 1)).map(measureNode);
    const initiatives = links.filter((l) => l.type === 'supports' && l.to === e.key).map((l) => live(s, l.from)).filter(Boolean).map((i) => ({ key: i.key, title: i.title, ...(i.owner ? { owner: i.owner } : {}) }));
    const verdicts = new Map();
    for (const x of [...children, ...measures]) for (const [id, status] of held.get(x)) verdicts.set(id, status);
    const out = {
      key: e.key,
      type: e.type,
      title: e.title,
      ...(e.owner ? { owner: e.owner } : {}),
      version: e.id,
      distribution: tally(verdicts),
      ...(measures.length ? { measures } : {}),
      ...(initiatives.length ? { initiatives } : {}),
      ...(children.length ? { children } : {}),
    };
    held.set(out, verdicts);
    return out;
  };

  // An element whose parent is retired, an initiative or in a cycle is still read, as a root that
  // says what it is detached from: a retired parent never hides a child's verdict.
  const placed = new Set(elements.filter((e) => e.type !== 'initiative').map((e) => e.key));
  const byKey = (a, b) => (a.key < b.key ? -1 : 1);
  const roots = [];
  for (const e of elements.filter((x) => x.type !== 'initiative' && (x.parent === undefined || !placed.has(x.parent))).sort(byKey)) if (!reached.has(e.key)) roots.push(node(e));
  for (const e of elements.filter((x) => x.type !== 'initiative').sort(byKey)) if (!reached.has(e.key)) roots.push(node(e));
  for (const r of roots) {
    const parent = elements.find((e) => e.key === r.key)?.parent;
    if (parent !== undefined) r.detached = parent;
  }
  const all = new Map();
  for (const r of roots) for (const [id, status] of held.get(r)) all.set(id, status);
  const total = tally(all);
  const keys = new Set([...elements.map((e) => e.key), ...links.filter((l) => l.type === 'measures' && elements.some((e) => e.key === l.to)).map((l) => l.from)]);
  const hypotheses = links
    .filter((l) => l.type === 'hypothesis' && (keys.has(l.from) || keys.has(l.to)))
    .map((l) => {
      // A review judged the arrow it saw; a version that redraws the arrow is declared again.
      const ARROW = ['from', 'to', 'sign', 'lag'];
      const seen = s.hypotheses.get(l.key);
      const then = seen && s.defs.get(l.key).versions.find((v) => v.id === seen.version);
      const reviewed = then && ARROW.every((f) => then[f] === l[f]) ? seen : undefined;
      return {
        key: l.key,
        from: l.from,
        to: l.to,
        sign: l.sign,
        ...(l.lag ? { lag: l.lag } : {}),
        status: reviewed?.status ?? l.status ?? 'declared',
        ...(reviewed ? { evidence: reviewed.evidence, review: reviewed.review } : {}),
        rationale: l.rationale,
      };
    });
  worst.sort((a, b) => order(a.status) - order(b.status));
  return {
    scorecard: { key, title: card.title, subject: who, ...(card.cadence ? { cadence: card.cadence } : {}), version: card.id },
    period: periodText,
    asOf: s.asOf,
    // Only the time up to the last record is settled: a merge may still add records after it.
    settled: s.last,
    distribution: total,
    worst,
    perspectives: roots,
    hypotheses,
    proposals: openProposals(s),
    ...(s.unreadable?.length ? { unreadable: s.unreadable } : {}),
    ...(s.rejected.length ? { rejected: s.rejected.map(({ record, reason }) => ({ id: record.id, kind: record.kind, reason })) } : {}),
  };
}

/** The open proposals: what someone without authority asked a person to define. */
export function openProposals(s) {
  return [...s.proposals.values()].filter((p) => !p.closed).map(({ record }) => ({ id: record.id, by: record.by, proposes: record.proposes, rationale: record.rationale }));
}

/** A subject's measure over every period it was observed or judged in, oldest first. */
export function series(s, subject, measureKey) {
  if (!live(s, measureKey) || s.defs.get(measureKey).kind !== 'measure') throw new ReadError(`${measureKey} is not a live measure`);
  const periods = new Set();
  for (const o of s.observations) if (o.subject === subject && o.items.some((i) => i.measure === measureKey)) periods.add(o.period);
  for (const j of s.judgments) if (j.subject === subject && j.measure === measureKey) periods.add(j.period);
  return [...periods]
    .sort((a, b) => period(a).start - period(b).start || period(a).end - period(b).end)
    .map((p) => ({ period: p, results: evaluate(s, subject, measureKey, p) }));
}

/** Every version of a definition, oldest first, with who wrote each and what it accepted. */
export function history(s, key) {
  const d = s.defs.get(key);
  if (!d) throw new ReadError(`${key} names no definition`);
  return { key, kind: d.kind, versions: d.versions };
}

/** Records of the state filtered by kind and by the keys they name. */
export function list(s, { kind, subject, scorecard, measure } = {}) {
  const defs = [...s.defs.values()].map((d) => d.head);
  const events = [...s.observations, ...s.judgments, ...s.reviews, ...[...s.proposals.values()].map((p) => p.record)];
  return [...defs, ...events]
    .filter((r) => (kind ? r.kind === kind : true))
    .filter((r) => (subject ? r.subject === subject || (r.kind === 'subject' && r.key === subject) : true))
    .filter((r) => (scorecard ? r.scorecard === scorecard || (r.kind === 'scorecard' && r.key === scorecard) : true))
    .filter((r) => (measure ? r.measure === measure || (r.kind === 'measure' && r.key === measure) || (r.items ?? []).some((i) => i.measure === measure) : true))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}
