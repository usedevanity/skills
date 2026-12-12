// A pack is a scorecard pattern as data. Applying it writes through the registry like any other
// writer: a person defines, an agent or a tool proposes. Criteria are a separate act: a pack only
// suggests them, and they are written only when asked for.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export class PackError extends Error {}

/** A pack by name (one shipped beside this file) or by path. */
export function readPack(nameOrPath, shipped) {
  const path = existsSync(nameOrPath) ? nameOrPath : join(shipped, `${nameOrPath}.json`);
  if (!/^[a-z0-9-]+$/.test(nameOrPath) && !existsSync(nameOrPath)) throw new PackError(`${nameOrPath}: no such pack or file`);
  if (!existsSync(path)) throw new PackError(`${nameOrPath}: no such pack`);
  let pack;
  try {
    pack = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new PackError(`${path} is not JSON: ${e.message}`);
  }
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) throw new PackError(`${path} is not a pack`);
  for (const field of ['pack', 'scorecard', 'elements', 'measures', 'links']) if (pack[field] === undefined) throw new PackError(`${path}: a pack declares ${field}`);
  for (const field of ['elements', 'measures', 'links', 'criteria']) {
    if (pack[field] !== undefined && (!Array.isArray(pack[field]) || pack[field].some((x) => !x || typeof x !== 'object' || Array.isArray(x)))) throw new PackError(`${path}: ${field} must be a list of objects`);
  }
  for (const field of ['elements', 'measures', 'links']) {
    for (const [i, x] of pack[field].entries()) {
      if (typeof x.key !== 'string' || !x.key) throw new PackError(`${path}: ${field}[${i}] names no key`);
      if (x.kind !== undefined) throw new PackError(`${path}: ${field}[${i}] names a kind, which its list already says`);
    }
  }
  for (const [i, c] of (pack.criteria ?? []).entries()) if (c.kind !== undefined) throw new PackError(`${path}: criteria[${i}] names a kind, which its list already says`);
  for (const [i, c] of (pack.criteria ?? []).entries()) if (typeof c.measure !== 'string' || !c.measure) throw new PackError(`${path}: criteria[${i}] names no measure`);
  if (!pack.scorecard || typeof pack.scorecard !== 'object' || Array.isArray(pack.scorecard)) throw new PackError(`${path}: scorecard must be an object`);
  return pack;
}

/** The definition drafts a pack makes for one subject, in the order their references need. */
export function draftsOf(pack, { subject, scorecard, criteria = false }) {
  const card = scorecard ?? `${subject}.${pack.pack}`;
  const local = new Set(pack.elements.map((e) => e.key));
  const name = (k) => (local.has(k) ? `${card}.${k}` : k);
  const drafts = [{ kind: 'scorecard', key: card, subject, title: pack.scorecard.title, ...(pack.scorecard.cadence ? { cadence: pack.scorecard.cadence } : {}), ...(pack.scorecard.mission ? { mission: pack.scorecard.mission } : {}), note: `from pack ${pack.pack} version ${pack.version}` }];
  for (const e of pack.elements) drafts.push({ ...e, kind: 'element', key: name(e.key), scorecard: card, ...(e.parent ? { parent: name(e.parent) } : {}) });
  for (const m of pack.measures) drafts.push({ ...m, kind: 'measure' });
  for (const l of pack.links) drafts.push({ ...l, kind: 'link', key: `${card}.${l.key}`, from: name(l.from), to: name(l.to) });
  if (criteria) for (const c of pack.criteria ?? []) drafts.push({ ...c, kind: 'criterion', key: `${subject}.${c.measure}`, subject, note: `suggested by pack ${pack.pack} version ${pack.version}` });
  return drafts;
}

/**
 * Write a pack for a subject. A definition already in force is left as it is, so applying twice
 * changes nothing; a person writes definitions, anyone else writes proposals.
 */
export function applyPack(registry, pack, { subject, scorecard, criteria = false, by, now = () => new Date() }) {
  const s = registry.state();
  const subj = s.defs.get(subject);
  if (by.kind === 'human' && (!subj || subj.kind !== 'subject' || subj.head.retired)) throw new PackError(`${subject} is not a live subject: define it first, with who operates it`);
  const open = new Set([...s.proposals.values()].filter((p) => !p.closed).map((p) => `${p.record.proposes.kind}\u0000${p.record.proposes.key}`));
  const written = [];
  for (const draft of draftsOf(pack, { subject, scorecard, criteria })) {
    if (s.defs.has(draft.key)) continue;
    try {
      if (by.kind === 'human') written.push(registry.write(draft, by, now()));
      else if (!open.has(`${draft.kind}\u0000${draft.key}`)) written.push(registry.write({ kind: 'proposal', proposes: draft, rationale: `pack ${pack.pack} version ${pack.version}` }, by, now()));
    } catch (e) {
      // A registry only grows: what landed before the failure stays, and the caller is told what it is.
      if (!written.length) throw e;
      const what = (r) => (r.kind === 'proposal' ? `${r.id} proposes ${r.proposes.kind} ${r.proposes.key}` : `${r.id} ${r.kind} ${r.key}`);
      throw new PackError(`${draft.kind} ${draft.key}: ${e.message}\nalready written: ${written.map(what).join('; ')}`);
    }
  }
  return written;
}
