// The registry on disk: one file per record, never rewritten. A file per record is what lets two
// branches add to the same registry and merge with no conflict, and what makes "append only" a
// property git can check.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { admit } from './authority.mjs';
import { DEFINITIONS, RecordError, seal, validate } from './records.mjs';
import { fold } from './state.mjs';

// Outside .devanity/, which holds what an agent never writes: an agent writes observations and
// proposals here, and admit() decides what each writer may add.
export const DEFAULT_DIR = '.scorecard';

export class RegistryError extends Error {}

/** Where a record lives under the registry: records/<year>/<month>/<id>.json. */
export const pathOf = (id) => join('records', id.slice(0, 4), id.slice(4, 6), `${id}.json`);

function parse(text, where) {
  let r;
  try {
    r = JSON.parse(text);
  } catch (e) {
    return { problem: `${where}: not JSON (${e.message})` };
  }
  return r && typeof r === 'object' && !Array.isArray(r) ? r : { problem: `${where}: not a record, which is a JSON object` };
}

/** Every record file under a registry directory, and every file that is not one. */
export function load(dir) {
  const records = [];
  const problems = [];
  const root = join(dir, 'records');
  let top;
  try {
    top = lstatSync(root);
  } catch (e) {
    if (e.code === 'ENOENT') return { records, problems };
    return { records, problems: [`records: unreadable (${e.code ?? e.message})`] };
  }
  if (top.isSymbolicLink()) return { records, problems: ['records: unreadable (a symbolic link, which a registry never follows)'] };
  const walk = (d) => {
    let names;
    try {
      names = readdirSync(d).sort();
    } catch (e) {
      problems.push(`${relative(dir, d).split(sep).join('/')}: unreadable (${e.code ?? e.message})`);
      return;
    }
    for (const name of names) {
      const path = join(d, name);
      const rel = relative(dir, path).split(sep).join('/');
      let text;
      try {
        // A link is never followed: one to /dev/zero or back to its own directory would never end.
        const kind = lstatSync(path);
        if (kind.isSymbolicLink()) {
          problems.push(`${rel}: unreadable (a symbolic link, which a record never is)`);
          continue;
        }
        if (kind.isDirectory()) {
          walk(path);
          continue;
        }
        if (!kind.isFile()) {
          problems.push(`${rel}: unreadable (not a file)`);
          continue;
        }
        text = readFileSync(path, 'utf8');
      } catch (e) {
        problems.push(`${rel}: unreadable (${e.code ?? e.message})`);
        continue;
      }
      {
        const r = parse(text, rel);
        if (r.problem) problems.push(r.problem);
        else if (typeof r.id !== 'string' || pathOf(r.id).split(sep).join('/') !== rel) problems.push(`${rel}: a record lives at ${typeof r.id === 'string' ? pathOf(r.id) : 'records/<year>/<month>/<id>.json'}`);
        else records.push(r);
      }
    }
  };
  walk(root);
  return { records, problems };
}

/** The records of a registry as a git revision holds them, read without touching the work tree. */
export function loadAt(dir, ref) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
  let prefix;
  try {
    prefix = git('rev-parse', '--show-prefix').trim();
    git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  } catch {
    throw new RegistryError(`${ref} is not a commit of the repository that holds ${dir}`);
  }
  const records = [];
  const problems = [];
  // -z: git otherwise quotes a name with a byte outside ASCII, and the quoted name names no file.
  const entries = git('ls-tree', '-r', '-z', '--full-name', ref, '--', 'records').split('\0').filter(Boolean);
  for (const entry of entries) {
    const tab = entry.indexOf('\t');
    const [mode] = entry.slice(0, tab).split(' ');
    const name = entry.slice(tab + 1);
    const rel = name.slice(prefix.length);
    // Read at a revision as on disk: a link or a submodule is never a record.
    if (mode !== '100644' && mode !== '100755') {
      problems.push(`${ref}:${rel}: unreadable (${mode === '120000' ? 'a symbolic link, which a record never is' : 'not a file'})`);
      continue;
    }
    let text;
    try {
      text = git('show', `${ref}:${name}`);
    } catch (e) {
      problems.push(`${ref}:${rel}: unreadable (${e.stderr?.trim() || e.message})`);
      continue;
    }
    const r = parse(text, `${ref}:${rel}`);
    if (r.problem) problems.push(r.problem);
    else if (typeof r.id !== 'string' || pathOf(r.id).split(sep).join('/') !== rel) problems.push(`${ref}:${rel}: a record lives at ${typeof r.id === 'string' ? pathOf(r.id).split(sep).join('/') : 'records/<year>/<month>/<id>.json'}`);
    else records.push(r);
  }
  return { records, problems };
}

/** A registry directory: read it at any instant, write to it only what its state admits. */
export function openRegistry(dir = DEFAULT_DIR) {
  const registry = {
    dir,
    load: () => load(dir),
    // A file that cannot be read, or a record that is not well formed, is never counted, and a
    // reader is told so rather than shown a scorecard that silently lacks it.
    state(asOf) {
      const { records, problems } = load(dir);
      const s = fold(records.filter((r) => validate(r).length === 0), asOf);
      for (const r of records) {
        const why = validate(r);
        if (why.length && (!asOf || typeof r.at !== 'string' || r.at <= asOf)) problems.push(`${pathOf(r.id)}: ${why.join('; ')}`);
      }
      s.unreadable = problems;
      return s;
    },
    /**
     * Seal a draft as `by` and add it. A definition that names no `supersedes` supersedes the version
     * in force; an observation item that names no `definition` is read by the measure in force.
     */
    write(draft, by, now = new Date()) {
      const loaded = load(dir);
      // A write lands only where a read would find it: never through a records path a read refuses.
      const root = loaded.problems.find((p) => p.startsWith('records: '));
      if (root) throw new RegistryError(`${dir} cannot be written: ${root}`);
      const all = loaded.records.filter((r) => validate(r).length === 0);
      const s = fold(all);
      const d = { ...draft };
      if (DEFINITIONS.includes(d.kind) && d.supersedes === undefined) d.supersedes = s.defs.get(d.key)?.head.id ?? null;
      if (d.kind === 'review' && Array.isArray(d.hypotheses)) {
        d.hypotheses = d.hypotheses.map((h) => (h && h.version === undefined && s.defs.get(h.link) ? { ...h, version: s.defs.get(h.link).head.id } : h));
      }
      if (d.kind === 'observation' && Array.isArray(d.items)) {
        d.items = d.items.map((i) => (i && i.definition === undefined && s.defs.get(i.measure) ? { ...i, definition: s.defs.get(i.measure).head.id } : i));
      }
      // Two writes in the same millisecond would sort by their random suffix, not by the order they
      // were made; a clock a moment behind the last record is nudged past it instead.
      const last = all.reduce((m, r) => (r.at > m ? r.at : m), '');
      let when = now;
      if (last && when.toISOString() <= last && Date.parse(last) - when.getTime() < 1000) when = new Date(Date.parse(last) + 1);
      let record;
      try {
        record = seal(d, by, when);
      } catch (e) {
        if (e instanceof RecordError) throw new RegistryError(e.message);
        throw e;
      }
      if (record.at < last) throw new RegistryError(`the clock reads ${record.at}, before the last record (${last}); a record never lands in the past`);
      const reason = admit(record, s);
      if (reason) throw new RegistryError(reason);
      const path = join(dir, pathOf(record.id));
      // Every directory on the way is the registry's own, or the record would land where no read finds it.
      for (const part of ['records', join('records', record.id.slice(0, 4)), join('records', record.id.slice(0, 4), record.id.slice(4, 6))]) {
        let st;
        try {
          st = lstatSync(join(dir, part));
        } catch (e) {
          if (e.code === 'ENOENT') break;
          throw new RegistryError(`${part.split(sep).join('/')} cannot be read (${e.code ?? e.message})`);
        }
        if (!st.isDirectory()) throw new RegistryError(`${part.split(sep).join('/')} is not a directory a registry owns`);
      }
      try {
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
      } catch (e) {
        throw new RegistryError(`${path} cannot be written (${e.code ?? e.message})`);
      }
      return record;
    },
    /** Accept a proposal as `by`: what it proposes becomes the definition in force now. */
    accept(id, by, now = new Date()) {
      const p = registry.state().proposals.get(id);
      if (!p) throw new RegistryError(`${id} is no proposal`);
      // Accepting is defining now: the version in force now is the one superseded.
      const proposed = { ...p.record.proposes, accepts: id };
      delete proposed.supersedes;
      return registry.write(proposed, by, now);
    },
  };
  return registry;
}
