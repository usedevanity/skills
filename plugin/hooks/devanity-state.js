// The state that lives in the tree (FASE-C, C4): what was settled, where a session with no memory
// and a fresh clone can read it. One file per record under `.devanity/<kind>/`, named by the hash
// of what the record is about, so two branches that settle different things never touch the same
// file and the same thing settled twice is one file.
//   closed/   a finding a measured proof closed, by its Key
//   decided/  a question a human answered, by its axis and rule
// Written by hooks only (the guard keeps tool calls out, see PROTECTED in devanity-rules.js), and
// every write leaves `{kind: 'state_write', path, sha}` in the local ledger, so the Stop can tell a
// hook's record from one edited behind the guard. A record states; it never authorizes: nothing
// here is read by the guard, and no field of it is a permission.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const ledger = require('./devanity-ledger');

const DIR = '.devanity';
const KINDS = ['closed', 'decided'];
const FILES_MAX = 2000;            // records read per kind
const BYTES_MAX = 16 * 1024;       // one record
const FIELD_MAX = 400;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
// Text a record may carry: one printable line.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const plain = (v) => typeof v === 'string' && v.length > 0 && v.length <= FIELD_MAX && !CONTROL.test(v);
// A finding's Key: one printable line of four parts or more, none empty (path:symbol:loop:failure).
const isKey = (v) => plain(v) && v.split(':').length >= 4 && v.split(':').every((part) => part.trim());

// What a record is about, per kind, and the fields it must carry to read.
const SHAPE = {
  closed: { identity: (r) => String(r.key).toLowerCase(),   // a Key as written, case aside: its spaces are part of it
              required: ['key', 'closed'], optional: ['head', 'check', 'probes'] },
  decided: {
    identity: (r) => `${norm(r.axis)}\u0000${norm(r.rule)}`,
    required: ['axis', 'rule', 'chosen', 'status', 'decided'], optional: ['id', 'question', 'principle'],
  },
};
const relFor = (kind, record) => `${DIR}/${kind}/${sha256(SHAPE[kind].identity(record)).slice(0, 24)}.json`;

// The record a kind reads, or null. Written, an optional field that is not one printable line is
// dropped; read (`whole`), it leaves the record out, as a closed record whose key is not a Key does.
function shaped(kind, raw, whole = false) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = SHAPE[kind];
  if (!s.required.every((k) => plain(raw[k]))) return null;
  if (whole && (s.optional.some((k) => raw[k] !== undefined && !plain(raw[k])) || (kind === 'closed' && !isKey(raw.key)))) return null;
  const out = {};
  for (const k of [...s.required, ...s.optional]) if (plain(raw[k])) out[k] = raw[k];
  return out;
}

// A real directory at each step, made when absent: a link put in the way is never followed, so a
// hook's write cannot land outside the tree.
function ownDir(root, kind) {
  let dir = root;
  for (const part of [DIR, kind]) {
    dir = path.join(dir, part);
    let st = null;
    try { st = fs.lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!st) fs.mkdirSync(dir);
    else if (!st.isDirectory()) throw new Error(`${part} is not a directory`);
  }
  return dir;
}

// Writes one record; true when it is on disk. Never throws: a state that cannot be written leaves
// `{kind: 'state_error'}` and stops nothing.
function write(root, kind, record, sid) {
  try {
    const rec = shaped(kind, record);
    if (!rec) {   // a field missing, or not one printable line: nothing is stored, and that is said
      ledger.append(root, 'events', { kind: 'state_skip', state: kind, reason: 'a required field is missing or not one printable line' }, sid || null);
      return false;
    }
    const rel = relFor(kind, rec);
    const dir = ownDir(root, kind);
    const file = path.join(root, rel);
    let st = null;
    try { st = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (st && !st.isFile()) throw new Error('the record is not a file');
    const text = `${JSON.stringify(rec, null, 2)}\n`;
    const tmp = path.join(dir, `.${path.basename(rel)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    fs.renameSync(tmp, file);
    ledger.append(root, 'events', { kind: 'state_write', path: rel, sha: sha256(text) }, sid || null);
    return true;
  } catch (e) {
    ledger.append(root, 'events', { kind: 'state_error', state: kind, reason: String(e && e.message).slice(0, 160) }, sid || null);
    return false;
  }
}

// Every record of a kind that reads, each with its `file`. A file that is no plain file, too large,
// not JSON, or not the shape is left out; nothing is thrown.
function read(root, kind) {
  const out = [];
  if (!KINDS.includes(kind)) return out;
  const dir = path.join(root, DIR, kind);
  let names;
  try {
    if (!fs.lstatSync(path.join(root, DIR)).isDirectory() || !fs.lstatSync(dir).isDirectory()) return out;
    names = fs.readdirSync(dir).filter((x) => /^[0-9a-f]{24}\.json$/.test(x)).sort().slice(0, FILES_MAX);
  } catch (e) { return out; }
  for (const name of names) {
    try {
      const file = path.join(dir, name);
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > BYTES_MAX) continue;
      const rec = shaped(kind, JSON.parse(fs.readFileSync(file, 'utf8')), true);
      // A record lives under the name of what it is about: one moved or renamed says nothing.
      if (rec && relFor(kind, rec) === `${DIR}/${kind}/${name}`) out.push({ ...rec, file: `${DIR}/${kind}/${name}` });
    } catch (e) { /* unreadable: left out */ }
  }
  return out;
}

// The commit that brought a record into the tree, short; null while it is not committed.
// In a shallow clone a record older than the history fetched shows as added by the boundary commit:
// then the commit is said not to be in this clone.
const SHALLOW = 'not in this shallow clone';
function commitOf(root, rel) {
  // A record HEAD does not hold is not committed, whatever commit once added that path.
  if (spawnSync('git', ['cat-file', '-e', `HEAD:${rel}`], { cwd: root, encoding: 'utf8', timeout: 3000 }).status !== 0) return null;
  // A record a merge brought is found on the first-parent line, where the merge itself added it.
  const added = (more) => spawnSync('git', ['log', '-1', '--format=%H %h', '--diff-filter=A', ...more, '--', rel],
    { cwd: root, encoding: 'utf8', timeout: 3000 });
  let r = added([]);
  if (r.status === 0 && !r.stdout.trim()) r = added(['-m', '--first-parent']);
  const [full, sha] = r.status === 0 ? r.stdout.trim().split(' ') : [];
  if (!/^[0-9a-f]{4,64}$/.test(sha || '')) return null;
  const file = spawnSync('git', ['rev-parse', '--git-path', 'shallow'], { cwd: root, encoding: 'utf8', timeout: 3000 }).stdout.trim();
  let bounds = '';
  try { bounds = file ? fs.readFileSync(path.resolve(root, file), 'utf8') : ''; } catch (e) { /* not shallow */ }
  return bounds.split('\n').includes(full) ? SHALLOW : sha;
}

// Whether a path is a record this module's hooks wrote as it now stands: its content is one a
// `state_write` for that path recorded.
// Any content a hook wrote there, not only the latest: worktrees share one ledger, and another
// session's write of the same record must not make this one foreign.
const wroteAs = (rel, text, events) => rel.startsWith(`${DIR}/`) && Buffer.byteLength(text) <= BYTES_MAX
  && events.some((e) => e.kind === 'state_write' && e.path === rel && e.sha === sha256(text));
function isOwn(root, rel, events) {
  if (!rel.startsWith(`${DIR}/`)) return false;
  try {
    const file = path.join(root, rel);
    const st = fs.lstatSync(file);
    return st.isFile() && st.size <= BYTES_MAX && wroteAs(rel, fs.readFileSync(file, 'utf8'), events || ledger.read(root, 'events'));
  } catch (e) { return false; }
}

const isState = (rel) => typeof rel === 'string' && (rel === DIR || rel.startsWith(`${DIR}/`));

module.exports = { DIR, KINDS, SHALLOW, commitOf, isKey, isOwn, isState, plain, read, write, wroteAs };
