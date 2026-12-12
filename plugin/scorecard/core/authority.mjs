// Who may write what, and what a record may refer to. One function decides it for the writer, the
// reader and `verify` alike, so a record written around the writer still never counts.
import { DEFINITIONS } from './records.mjs';

const live = (s, key) => {
  const d = s.defs.get(key);
  return d && !d.head.retired ? d : null;
};

const NUMERIC = ['ratio', 'interval'];

/** Why a value does not fit a measure's scale, or null when it does. */
export function misfit(measure, value) {
  if (NUMERIC.includes(measure.scale)) return typeof value === 'number' ? null : `${measure.key} takes a number`;
  if (measure.scale === 'boolean') return typeof value === 'boolean' ? null : `${measure.key} takes true or false`;
  return measure.levels.includes(value) ? null : `${measure.key} takes one of its levels: ${measure.levels.join(', ')}`;
}

/**
 * Whoever is measured never sets the bar, and the bar is the criterion and the measure it reads:
 * an operator of a subject neither writes nor retires a criterion of it, nor versions or retires a
 * measure a live criterion of it judges by.
 */
function operatorProblem(r, s) {
  const who = `${r.by.kind}:${r.by.id}`;
  // Operating a subject is operating every subject beneath it.
  const operates = (subject) => {
    const seen = new Set();
    for (let k = subject; k && !seen.has(k); k = s.defs.get(k)?.head.parent) {
      seen.add(k);
      if ((s.defs.get(k)?.head.operators ?? []).includes(who)) return true;
    }
    return false;
  };
  if (r.kind === 'subject' && s.defs.get(r.key)?.kind === 'subject' && operates(r.key)) return `${who} operates ${r.key}, and whoever is measured never rewrites who operates it`;
  // Nor does anyone make themselves its operator once it stands: a bar they set before would then judge them.
  if (r.kind === 'subject' && s.defs.get(r.key)?.kind === 'subject' && ((r.operators ?? []).includes(who) || (r.parent !== undefined && operates(r.parent)))) return `${who} would operate ${r.key}, and who operates a subject that stands is named by someone else`;
  if (r.kind === 'judgment' && operates(r.subject)) return `${who} operates ${r.subject}, and whoever is measured never judges itself`;
  if (r.kind === 'criterion' && operates(r.subject)) return `${who} operates ${r.subject}, and whoever is measured never sets the bar that judges it`;
  if (r.kind === 'measure') {
    for (const [pair, keys] of s.criteria) {
      const [subject, measure] = pair.split('\u0000');
      if (measure !== r.key || !operates(subject)) continue;
      const judging = keys.find((k) => live(s, k));
      if (judging) return `${who} operates ${subject}, which criterion ${judging} judges by ${r.key}, and whoever is measured never sets the bar that judges it`;
    }
  }
  return null;
}

function criterionProblem(r, s) {
  const subject = live(s, r.subject);
  if (!subject || subject.kind !== 'subject') return `subject ${r.subject} is not a live subject`;
  const measure = live(s, r.measure);
  if (!measure || measure.kind !== 'measure') return `measure ${r.measure} is not a live measure`;
  for (const other of s.criteria.get(`${r.subject}\u0000${r.measure}`) ?? []) {
    if (other !== r.key && live(s, other)) return `criterion ${other} already judges ${r.measure} for ${r.subject}; version it or retire it first`;
  }
  const m = measure.head;
  return rulesMisfit(m, r.rules);
}

/** Why a criterion's rules cannot read a measure version, or null when they can. */
export function rulesMisfit(m, rules) {
  for (const [i, rule] of rules.entries()) {
    if (m.scale === 'nominal' && !['eq', 'ne', 'in'].includes(rule.op)) return `rules[${i}]: a nominal scale has no order; use eq, ne or in`;
    if (m.scale === 'boolean' && !['eq', 'ne'].includes(rule.op)) return `rules[${i}]: a boolean takes eq or ne`;
    for (const v of rule.op === 'in' ? rule.value : [rule.value]) {
      const why = misfit(m, v);
      if (why) return `rules[${i}]: ${why}`;
    }
  }
  return null;
}

function referencesProblem(r, s) {
  const is = (key, kind, type) => {
    const d = live(s, key);
    return d && d.kind === kind && (type === undefined || d.head.type === type) ? d : null;
  };
  const acyclic = (start) => {
    const seen = new Set([r.key]);
    for (let k = start; k; k = s.defs.get(k)?.head.parent) {
      if (seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  };
  switch (r.kind) {
    case 'subject':
      if (r.parent !== undefined && !is(r.parent, 'subject')) return `parent ${r.parent} is not a live subject`;
      if (r.parent !== undefined && !acyclic(r.parent)) return `parent ${r.parent} would make ${r.key} its own ancestor`;
      return null;
    case 'scorecard':
      return is(r.subject, 'subject') ? null : `subject ${r.subject} is not a live subject`;
    case 'element': {
      if (!is(r.scorecard, 'scorecard')) return `scorecard ${r.scorecard} is not a live scorecard`;
      if (r.parent === undefined) return null;
      const parent = is(r.parent, 'element');
      if (!parent || parent.head.scorecard !== r.scorecard) return `parent ${r.parent} is not a live element of ${r.scorecard}`;
      return acyclic(r.parent) ? null : `parent ${r.parent} would make ${r.key} its own ancestor`;
    }
    case 'link': {
      const from = live(s, r.from);
      const to = live(s, r.to);
      if (!from) return `from ${r.from} is not a live definition`;
      if (!to) return `to ${r.to} is not a live definition`;
      const objective = (d) => d.kind === 'element' && d.head.type === 'objective';
      const ok = {
        measures: from.kind === 'measure' && objective(to),
        supports: from.kind === 'element' && from.head.type === 'initiative' && objective(to),
        cascades: objective(from) && objective(to) && from.head.scorecard !== to.head.scorecard,
        hypothesis: (from.kind === 'measure' || objective(from)) && (to.kind === 'measure' || objective(to)),
      }[r.type];
      const shape = {
        measures: 'a measure to an objective',
        supports: 'an initiative to an objective',
        cascades: 'an objective to an objective of another scorecard',
        hypothesis: 'a measure or an objective to a measure or an objective',
      }[r.type];
      if (!ok) return `a ${r.type} link runs from ${shape}`;
      // One arrow, one link: a second would count the same verdict twice.
      for (const d of s.defs.values()) {
        if (d.kind === 'link' && d.head.key !== r.key && !d.head.retired && d.head.type === r.type && d.head.from === r.from && d.head.to === r.to) return `${d.head.key} already links ${r.from} to ${r.to}`;
      }
      return null;
    }
    case 'criterion':
      return criterionProblem(r, s);
    default:
      return null;
  }
}

/** Why the registry, as it stands, refuses this record; null when it admits it. */
export function admit(r, s) {
  if (DEFINITIONS.includes(r.kind)) {
    if (r.by.kind !== 'human') return `only a person defines a ${r.kind}; an ${r.by.kind} proposes it`;
    const existing = s.defs.get(r.key);
    if (existing && existing.kind !== r.kind) return `key ${r.key} names a ${existing.kind}`;
    const head = existing?.head ?? null;
    if (head?.retired) return `key ${r.key} was retired, and a key is never reused`;
    if ((r.supersedes ?? null) !== (head?.id ?? null)) {
      return head ? `supersedes must name ${head.id}, the version of ${r.key} in force` : `key ${r.key} has no version to supersede`;
    }
    // A key names one thing: what a definition is of never moves between its versions, or a new
    // version of one subject's criterion could judge another, or carry a bar out from under it.
    const identity = { criterion: ['subject', 'measure'], element: ['scorecard', 'type'], scorecard: ['subject'], link: ['type'] }[r.kind] ?? [];
    if (head && identity.some((f) => r[f] !== head[f])) {
      if (r.kind === 'criterion') return `${r.key} judges ${head.measure} for ${head.subject}, and a key names one thing`;
      const f = identity.find((x) => r[x] !== head[x]);
      return `${r.key} belongs to ${head[f]}, and a key names one thing`;
    }
    if (r.accepts !== undefined) {
      const p = s.proposals.get(r.accepts);
      if (!p) return `accepts ${r.accepts}, which is no proposal`;
      if (p.closed) return `proposal ${r.accepts} was already ${p.closed.how}`;
      if (p.record.proposes.kind !== r.kind || p.record.proposes.key !== r.key) return `proposal ${r.accepts} proposes ${p.record.proposes.kind} ${p.record.proposes.key}`;
    }
    return operatorProblem(r, s) ?? (r.retired ? null : referencesProblem(r, s));
  }
  switch (r.kind) {
    case 'observation': {
      const subject = live(s, r.subject);
      if (!subject || subject.kind !== 'subject') return `subject ${r.subject} is not a live subject`;
      if (r.by.kind === 'agent' && (r.origin === 'attested' || r.items.some((i) => i.origin === 'attested'))) return 'an agent never attests: attested is what someone else signed';
      for (const [i, item] of r.items.entries()) {
        const m = live(s, item.measure);
        if (!m || m.kind !== 'measure') return `items[${i}]: measure ${item.measure} is not a live measure`;
        const version = item.definition ? m.versions.find((v) => v.id === item.definition) : m.head;
        if (!version) return `items[${i}]: ${item.definition} is no version of ${item.measure}`;
        if (item.value !== undefined) {
          const why = misfit(version, item.value);
          if (why) return `items[${i}]: ${why}`;
        }
      }
      return null;
    }
    case 'judgment': {
      if (r.by.kind !== 'human') return 'only a person judges; a rule judges by itself';
      const own = operatorProblem(r, s);
      if (own) return own;
      const subject = live(s, r.subject);
      if (!subject || subject.kind !== 'subject') return `subject ${r.subject} is not a live subject`;
      const m = live(s, r.measure);
      return m && m.kind === 'measure' ? null : `measure ${r.measure} is not a live measure`;
    }
    case 'review': {
      if (r.by.kind !== 'human') return 'only people hold a review';
      const card = live(s, r.scorecard);
      if (!card || card.kind !== 'scorecard') return `scorecard ${r.scorecard} is not a live scorecard`;
      for (const h of r.hypotheses ?? []) {
        const l = live(s, h.link);
        if (!l || l.kind !== 'link' || l.head.type !== 'hypothesis') return `${h.link} is not a live hypothesis`;
        if (h.version !== l.head.id) return `${h.link} is at ${l.head.id}; a review judges the version in force`;
      }
      for (const d of r.decisions) {
        if (d.action !== 'decline') continue;
        for (const ref of d.refs ?? []) {
          const p = s.proposals.get(ref);
          if (!p) return `decline names ${ref}, which is no proposal`;
          if (p.closed) return `proposal ${ref} was already ${p.closed.how}`;
        }
      }
      return null;
    }
    case 'proposal':
      return null;
    default:
      return `kind ${r.kind} is unknown`;
  }
}
