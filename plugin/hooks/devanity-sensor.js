'use strict';
// The sensor: what a change opens, read from Balance's `compare` when it is built.
// Balance is optional (decision C-1): with none found the answer is `none`, and one that fails is
// `unavailable` with its reason. Nothing here blocks; the callers decide what a fact owes.
//
// Balance announces itself: its own hook writes `<config dir>/balance/compare.json`, naming its compare
// command and the node that runs it (`{ "compare": "<path>", "node": "<path>" }`). DEVANITY_BALANCE_COMPARE
// names a command directly. Nothing is searched for and nothing is built: an installed copy of this
// plugin knows no place where another one lives, and minutes of a build are no part of a hook.
// A field the comparison gains is optional here: one from an older Balance is still read.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rt = require('./devanity-runtime');
const rulesMod = require('./devanity-rules');

// The facts that count as the high-risk class (decision C-6): a closed list, each item entering with
// the replay that justifies it. The label is how a fact reads in a status line.
const SURFACES = {
  'software.surface.dependencies': 'dependency',
  'software.surface.listeners': 'listener',
  'software.surface.entry-points': 'entry point',
  'software.architecture.boundary-coverage': 'directory outside every boundary',
};
// A fact of this indicator is a directory and nothing else: it has a place and no name, and the
// root of the repository (`.`) is one of the places it may be.
const PLACES_ONLY = 'software.architecture.boundary-coverage';
const MAX_OUTPUT = 16 * 1024 * 1024;

const str = (v) => (typeof v === 'string' && v ? v : null);
function locate(env) {
  const named = env && env.DEVANITY_BALANCE_COMPARE;
  if (named) return { compare: named, node: process.execPath };
  try {
    const said = JSON.parse(fs.readFileSync(path.join(rt.configDir(), 'balance', 'compare.json'), 'utf8'));
    return str(said && said.compare) ? { compare: said.compare, node: str(said.node) || process.execPath } : null;
  } catch (e) { return null; }   // no announcement, or one that does not read: no sensor
}

// What the compare writes is data from another program: a fact is taken only when it reads as a
// name and as a place inside the repository, in the plain characters a package name and a path are
// written in. An allowed list, never a forbidden one: a control character, a blank that is not a
// space or a letter that only looks like another cannot be listed one by one. One fact that does
// not read makes the whole answer unavailable: half an answer would hide the other half.
// deferred: a path with a letter outside ASCII makes the sensor unavailable; revisit when one is met.
const NAME = /^[A-Za-z0-9@._~+/-]{1,200}$/;
// A name may also hold the star of a pattern an export is written with (`./features/*`); a place never.
const WRITTEN = /^[A-Za-z0-9@._~+/*-]{1,200}$/;
function place(p) {
  if (typeof p !== 'string' || !NAME.test(p) || p.startsWith('/') || p.includes('\\')) return null;
  return p.split('/').some((part) => part === '' || part === '.' || part === '..') ? null : p;
}

// { sensor: 'none' } | { sensor: 'unavailable', why }
// | { sensor: 'balance', added: [{ kind, name, path }], events: [{ indicator, label, path, name }] | null, unread, redeclared }
// `events` is null, with why in `unread`, when one does not read: the facts are read all the same.
// `base` is a commit; the directory is compared as it stands, uncommitted changes included. It
// never throws and never outlives `timeoutMs`: a compare that ignores the signal to end is killed.
function surface(root, base, env, timeoutMs) {
  const at = locate(env);
  if (!at) return { sensor: 'none' };
  try { return read(at, root, base, env, timeoutMs); } catch (e) {
    return { sensor: 'unavailable', why: String((e && e.code) || (e && e.name) || 'error') };
  }
}
function read(at, root, base, env, timeoutMs) {
  if (!fs.existsSync(at.compare)) return { sensor: 'unavailable', why: 'the compare command named is not there' };
  const options = { cwd: root, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_OUTPUT, env };
  const r = spawnSync(at.node, [at.compare, root, base], options);
  // Exit 1 is a failed verdict of Balance's own profile: the comparison is still written.
  const failed = r.error ? String(r.error.code || r.error.message) : (r.status !== 0 && r.status !== 1 ? `exit ${r.status}` : null);
  if (failed) return { sensor: 'unavailable', why: failed };
  let answer;
  try { answer = JSON.parse(r.stdout); } catch (e) { return { sensor: 'unavailable', why: 'the comparison is not JSON' }; }
  const deltas = answer && answer.deltas;
  if (!Array.isArray(deltas)) return { sensor: 'unavailable', why: 'the comparison holds no deltas' };
  const added = [];
  let events = [];
  // A comparison that says what any delta opens names its surfaces by that word, and an id then says
  // nothing; one that says it of none is an older Balance's, read by the ids it always had.
  // deferred: the ids stay for a Balance from before `opens`; drop SURFACES when none is in use.
  const said = deltas.some((d) => d && Object.prototype.hasOwnProperty.call(d, 'opens'));
  for (const d of deltas) {
    // An event that does not read leaves the events unread and nothing else: a place no rule allows
    // must not hide a surface the facts name.
    if (events && d && d.events !== undefined && !readEvents(d, events)) events = null;
    const kind = said ? opened(d) : legacy(d);
    if (kind === undefined) return { sensor: 'unavailable', why: 'what a delta opens does not read as a few lowercase words' };
    if (!kind) continue;
    if (!Array.isArray(d.added)) return { sensor: 'unavailable', why: 'a counted indicator holds no list of what was added' };
    for (const item of d.added) {
      const placeOnly = said ? !(item && Object.prototype.hasOwnProperty.call(item, 'name')) : d.indicator === PLACES_ONLY;
      const fact = placeOnly ? directory(kind, item) : named(kind, item);
      if (!fact) return { sensor: 'unavailable', why: 'a fact does not read as a name in a place of the repository' };
      added.push(fact);
    }
  }
  // Whether the head declares another profile or other boundaries: what Balance reads it by.
  const redeclared = Boolean(answer.judgement && answer.judgement.changed === true);
  return { sensor: 'balance', added, events, unread: events ? null : 'an event does not read as a label in a place of the repository', redeclared };
}
// The word a delta says its added items are, `null` where it says none, `undefined` where it does
// not read. The same plain words a label is written in.
const OPENS = /^[a-z][a-z ]{0,59}$/;
function opened(d) {
  if (!d || !Object.prototype.hasOwnProperty.call(d, 'opens')) return null;
  return typeof d.opens === 'string' && OPENS.test(d.opens) ? d.opens : undefined;
}
function legacy(d) {
  const known = d && typeof d.indicator === 'string' && Object.prototype.hasOwnProperty.call(SURFACES, d.indicator);
  return known ? SURFACES[d.indicator] : null;
}

// The events of a delta (M2, step 8): what a change did that only both commits show, for any
// indicator, never a verdict. An item with a line cites the event before it, in the code; one
// without is the event. Each is read as data as a fact is, the whole answer refused for one that
// does not read.
// The places an event names are directories, and routes write theirs with a group or a segment
// (`app/(main)/[id]`, `routes/$id`, `[p=fruit]`): brackets, `$` and `=` are added to the allowed
// letters, nothing else. What a
// citation names is never shown, so it is never read.
const LABEL = /^[a-z][a-z -]{0,59}$/;
const ROUTED = /^[A-Za-z0-9@._~+/()[\]$=-]{1,200}$/;
function routed(p) {
  if (p === '.') return p;
  if (typeof p !== 'string' || !ROUTED.test(p) || p.startsWith('/')) return null;
  return p.split('/').some((part) => part === '' || part === '.' || part === '..') ? null : p;
}
function readEvents(d, events) {
  if (!Array.isArray(d.events) || typeof d.indicator !== 'string' || !NAME.test(d.indicator)) return false;
  for (const item of d.events) {
    if (!item || typeof item !== 'object') return false;
    if (item.line !== undefined) {
      if (!Number.isInteger(item.line) || item.line < 1) return false;
      continue;
    }
    const name = item.name === undefined ? null : routed(item.name);
    if (!routed(item.path) || (item.name !== undefined && !name) || typeof item.label !== 'string' || !LABEL.test(item.label)) return false;
    events.push({ indicator: d.indicator, label: item.label, path: item.path, name });
  }
  return true;
}

function named(kind, item) {
  const reads = item && typeof item.name === 'string' && WRITTEN.test(item.name) && place(item.path);
  return reads ? { kind, name: item.name, path: item.path } : null;
}
// A name the compare may write beside a directory is never read, so it is never shown.
function directory(kind, item) {
  const reads = item && (item.path === '.' || place(item.path));
  return reads ? { kind, name: null, path: item.path, directory: true } : null;
}

// The facts no high-risk entry of the map already covers: those are the map's, and owe what it says.
// A directory is the map's only when one high-risk entry covers all of it: the entry that answers
// for a file under it must hold everything under it, and no entry of another tier may reach under
// it. An entry that names only some of its files, or a carve-out, leaves the directory owing on its
// own. Where the globs cannot be followed the directory owes: listed twice is cheap, dropped is not.
function covered(rules, f) {
  if (!f.directory) return rulesMod.ruleFor(rules, f.path).tier === 'high-risk';
  const root = f.path === '.';
  const all = root ? '**' : `${f.path}/**`;
  const rule = rulesMod.ruleFor(rules, root ? '_' : `${f.path}/_`);
  if (rule.tier !== 'high-risk') return false;
  if (rule.glob !== null && !rulesMod.globWithin(all, rule.glob)) return false;
  return !rules.paths.some((p) => (p.rule.tier || rules.defaults.tier) !== 'high-risk' && rulesMod.globsMeet(all, p.glob));
}
const outsideHighRisk = (rules, facts) => facts.filter((f) => !covered(rules, f));

// Each fact short, so that five of them stay a line.
const describe = (fact) => (fact.name === null
  ? `${fact.kind} ${rt.clip(fact.path, 60)}`
  : `${fact.kind} ${rt.clip(fact.name, 60)} in ${rt.clip(fact.path, 60)}`);

const describeEvent = (e) => (e.name === null
  ? `${e.label} ${rt.clip(e.path, 60)}`
  : `${e.label} ${rt.clip(e.path, 60)} → ${rt.clip(e.name, 60)}`);

module.exports = { locate, surface, describe, describeEvent, outsideHighRisk, SURFACES };
