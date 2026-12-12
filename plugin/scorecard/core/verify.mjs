// What CI asks of a registry: every record well formed and admitted, and nothing the base held
// changed, removed or written into its past.
import { validate } from './records.mjs';
import { fold } from './state.mjs';

/** Every problem with a registry's records, given the records of the base it must only add to. */
export function verify(records, { base } = {}) {
  const problems = [];
  const seen = new Map();
  const sound = [];
  for (const r of records) {
    const id = typeof r?.id === 'string' ? r.id : '(no id)';
    const errors = validate(r);
    if (errors.length) problems.push(`${id}: ${errors.join('; ')}`);
    if (seen.has(id)) problems.push(`${id}: written twice`);
    seen.set(id, r);
    if (!errors.length) sound.push(r);
  }
  for (const { record, reason } of fold(sound).rejected) problems.push(`${record.id}: not admitted: ${reason}`);
  if (base) {
    let last = '';
    for (const b of base) {
      if (typeof b?.at === 'string' && b.at > last) last = b.at;
      const now = seen.get(b?.id);
      if (!now) problems.push(`${b?.id}: removed, and a registry only grows`);
      else if (now.digest !== b.digest) problems.push(`${b.id}: changed after it was written`);
    }
    const before = new Set(base.map((b) => b?.id));
    // Not after is refused, the same instant included: a record from another branch at the base's
    // last instant would change a read as of that instant, which is settled.
    for (const r of sound) if (!before.has(r.id) && r.at <= last) problems.push(`${r.id}: written at ${r.at}, not after the base's last record (${last})`);
  }
  return problems;
}
