// What the Devanity ledger holds of one period, as one batch of observations. The ledger counts;
// this divides its counts, exactly, and carries the results. A proof's status is the
// agent's word, or the oracle's where it judged the proof; a share that may mix the two is held as
// `claimed`, the weaker. The rest is what the hooks recorded of the session, `extracted`.
import { ProviderError } from './balance.mjs';

const SOURCE = /^devanity:([a-z0-9._-]+)@(\d+)$/;
const VERSION = 1;

// A share that may hold the agent's word about its own work is a saying, read or not.
const CLAIMED = new Set(['proofs.verified-share']);

// Recorded exactly: a rounded quotient can cross the bar that judges it.
const share = (part, whole, none) => (whole > 0 ? { value: part / whole } : { missing: none });

// Every signal is version 1: a change in what one counts is a new version, and a new measure.
const SIGNALS = {
  'proofs.verified-share': (s) => share(s.proofs.verified, s.proofs.verified + s.proofs.not_verified, 'no proof in the period was VERIFIED or NOT_VERIFIED'),
  'proofs.false-ready': (s) => ({ value: s.proofs.false_ready }),
  'decisions.pending': (s) => ({ value: s.decisions.pending }),
  'attention.acts-per-change': (s) => {
    const a = s.acts_per_change;
    return a.closed_changes > 0 ? { value: (a.decide + a.accept + a.allow + a.go) / a.closed_changes } : { missing: 'no change was closed in the period' };
  },
  'attention.grants-repeated': (s) => ({ value: s.grants_repeated.length }),
  'judgment.recommendation-matched': (s) => share(s.recommendation.matched, s.recommendation.scored, 'no recommendation was scored in the period'),
  'scope.coverage': (s) => share(s.cost.in_scope, s.cost.scoped_files, 'no change in the period declared a scope that a changed file met or missed'),
};

/**
 * The observation draft the ledger's numbers over a period make for the measures of a registry
 * that name Devanity. `stats` is the ledger's `stats` over the window; `held` is false when the
 * period begins before the 90 days the ledger is read over.
 */
export function observationsFromLedger(stats, state, { subject, period, window, held }) {
  const items = [];
  for (const d of state.defs.values()) {
    if (d.kind !== 'measure' || d.head.retired) continue;
    const m = SOURCE.exec(d.head.source ?? '');
    if (!m || !Object.hasOwn(SIGNALS, m[1])) continue;
    const item = { measure: d.head.key, ...(CLAIMED.has(m[1]) ? { origin: 'claimed' } : {}) };
    if (Number(m[2]) !== VERSION) item.missing = `the ledger gives ${m[1]} at version ${VERSION}; ${d.head.key} is defined on version ${m[2]}`;
    else if (!held) item.missing = `the ledger is read over ${stats.window_days} days, and ${period} begins before them`;
    else Object.assign(item, SIGNALS[m[1]](stats));
    items.push(item);
  }
  if (items.length === 0) throw new ProviderError('no measure of the registry names a ledger signal; apply the agent-governance pack, or define a measure whose source is devanity:<signal>@1');
  return { kind: 'observation', subject, period, activity: { name: 'devanity-ledger', version: String(VERSION), input: window }, origin: 'extracted', items };
}
