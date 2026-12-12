// The registry as it stood at an instant: every record up to it, replayed in order. Nothing is
// stored but the records, so any past instant reads exactly as it read then.
import { admit } from './authority.mjs';
import { DEFINITIONS } from './records.mjs';

function empty(asOf) {
  return {
    asOf,
    defs: new Map(), // key -> { kind, versions: [record], head: record }
    criteria: new Map(), // subject \0 measure -> [criterion key]
    observations: [],
    judgments: [],
    reviews: [],
    proposals: new Map(), // id -> { record, closed?: { how, by } }
    hypotheses: new Map(), // link key -> { status, evidence, review }
    rejected: [], // { record, reason }: written, never counted
    unreadable: [], // files a registry holds that are no record it can count
    last: null, // the instant of the last record read: the past up to it is settled
  };
}

function apply(r, s) {
  if (DEFINITIONS.includes(r.kind)) {
    const d = s.defs.get(r.key) ?? { kind: r.kind, versions: [], head: null };
    d.versions.push(r);
    d.head = r;
    s.defs.set(r.key, d);
    if (r.kind === 'criterion') {
      const pair = `${r.subject}\u0000${r.measure}`;
      const keys = s.criteria.get(pair) ?? [];
      if (!keys.includes(r.key)) keys.push(r.key);
      s.criteria.set(pair, keys);
    }
    if (r.accepts) s.proposals.get(r.accepts).closed = { how: 'accepted', by: r.id };
    return;
  }
  switch (r.kind) {
    case 'observation':
      s.observations.push(r);
      break;
    case 'judgment':
      s.judgments.push(r);
      break;
    case 'review':
      s.reviews.push(r);
      for (const h of r.hypotheses ?? []) s.hypotheses.set(h.link, { status: h.status, evidence: h.evidence, review: r.id, version: s.defs.get(h.link).head.id });
      for (const d of r.decisions) {
        if (d.action === 'decline') for (const ref of d.refs ?? []) s.proposals.get(ref).closed = { how: 'declined', by: r.id };
      }
      break;
    case 'proposal':
      s.proposals.set(r.id, { record: r });
      break;
  }
}

/** The state at `asOf` (an ISO instant; the end of time when absent) of records already validated. */
export function fold(records, asOf) {
  const s = empty(asOf ?? null);
  const sorted = [...records].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const r of sorted) {
    if (asOf && r.at > asOf) break;
    s.last = r.at;
    const reason = admit(r, s);
    if (reason) s.rejected.push({ record: r, reason });
    else apply(r, s);
  }
  return s;
}

/** The version of a definition in force at an instant (exclusive), or null. */
export function versionBefore(s, key, instant) {
  const d = s.defs.get(key);
  if (!d) return null;
  let found = null;
  for (const v of d.versions) {
    if (v.at < instant) found = v;
    else break;
  }
  return found && !found.retired ? found : null;
}
