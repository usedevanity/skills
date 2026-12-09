#!/usr/bin/env node
// The two declarations of a repository read against each other (FASE-C, C3), for the audit and
// init modes: `devanity.rules.json` says who may change a path and what judges the change,
// `balance.json` says what may import what. Each owns its own; this only shows where one speaks of
// a place and the other is silent, so nothing is copied by hand:
//   - a boundary declared from a place no path of the map covers;
//   - a path the map calls high-risk or core that no boundary is declared over;
//   - an invariant of the map that speaks of imports, which a boundary may already state.
// It reads the two files and nothing else, changes nothing, and exits 0 whatever it finds: these
// are observations for a mode to judge, never a gate. A file that is no plain file, or too large, is
// unread; a comparison too large or too slow names nothing and says so (`compared: false`).
//   node declarations.mjs [--root <dir>] [--json]
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rulesMod = createRequire(import.meta.url)(join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'devanity-rules.js'));

const argv = process.argv.slice(2);
const usage = (why) => { process.stderr.write(`declarations: ${why}\nusage: node declarations.mjs [--root <dir>] [--json]\n`); process.exit(1); };
let root = process.cwd();
let json = false;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--json') json = true;
  else if (argv[i] === '--root') { if (!argv[i + 1] || argv[i + 1].startsWith('--')) usage('--root needs a directory'); root = resolve(argv[++i]); }
  else usage(`unknown argument ${String(argv[i]).replace(/[^\x20-\x7e]/g, '?').slice(0, 80)}`);
}

const BALANCE_FILE = 'balance.json';
const RULES_FILE = 'devanity.rules.json';
const MAX_BYTES = 1024 * 1024;
// A place as Balance writes one: a path from the root, or `.` for the root. Plain characters only,
// so what a file writes can be shown as it is.
const PLACE = /^[A-Za-z0-9@._~+-]+(\/[A-Za-z0-9@._~+-]+)*$/;
const isPlace = (p) => typeof p === 'string' && p.length <= 400 && PLACE.test(p) && !p.split('/').includes('..') && (p === '.' || !p.split('/').includes('.'));

// { state: 'none' | 'unread' | 'read', places: [from…] }: read whole or not at all, as Balance reads it.
function boundaries() {
  const file = join(root, BALANCE_FILE);
  if (!existsSync(file)) return { state: 'none', places: [] };
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return { state: 'unread', places: [] };   // a directory or a pipe is never opened
    const said = JSON.parse(readFileSync(file, 'utf8'));
    const list = said && typeof said === 'object' && !Array.isArray(said) ? (said.boundaries === undefined ? [] : said.boundaries) : null;
    if (!Array.isArray(list) || !list.every((b) => b && typeof b === 'object' && isPlace(b.from))) return { state: 'unread', places: [] };
    return { state: 'read', places: [...new Set(list.map((b) => b.from))].sort() };
  } catch (e) { return { state: 'unread', places: [] }; }
}

// A map that throws while it loads is a map that does not read.
// One past the size this script reads is left unread here; the hooks still load it.
let loaded;
try {
  const file = join(root, RULES_FILE);
  if (existsSync(file) && statSync(file).isFile() && statSync(file).size > MAX_BYTES * 4) throw new Error('too large to compare');
  loaded = rulesMod.loadRules(root);
} catch (e) { loaded = { present: true, errors: [String(e && e.message)], rules: { paths: [], defaults: {} } }; }
const rulesState = !loaded.present ? 'none' : loaded.errors.length ? 'unread' : 'read';
const paths = rulesState === 'read' ? loaded.rules.paths : [];
const balance = boundaries();
const both = rulesState === 'read' && balance.state === 'read';

// Everything under a place, as a glob; the root is everything.
const under = (place) => (place === '.' ? '**' : `${place}/**`);
// A glob is read segment by segment when the shared reading follows it and no segment holds more
// wildcards than a match stays quick with. Any other, and a place too deep to follow, is read by its
// literal start: the two can only meet when one start is the start of the other. That reading may
// say two meet that do not; it never says a glob covers what its own text rules out.
const quick = (glob) => rulesMod.globFollowed(glob) && glob.split('/').every((seg) => (seg.match(/[*?]/g) || []).length <= 2);
const literalStart = (glob) => glob.slice(0, glob.search(/[*?]|$/));   // a bracket or a brace is a character of the name, as the map reads it
// A path of the map speaks of a place when some file may lie under both, or the place is one file it matches.
// Whether a followed glob matches one path, segment by segment: `**` before a `/` is no directory
// or more, at the end one name or more, as the map's own expression reads it. Each pair of
// positions is judged once, so the time is the product of the two lengths, never of the ways a
// wildcard could be spread across segments.
const segmentRe = new Map();
const segmentOf = (seg) => { if (!segmentRe.has(seg)) segmentRe.set(seg, rulesMod.globToRegExp(seg)); return segmentRe.get(seg); };
function matchesFile(glob, file) {
  const g = glob.split('/'); const p = file.split('/');
  const seen = new Map();
  const at = (i, j) => {
    const key = i * (p.length + 1) + j;
    if (seen.has(key)) return seen.get(key);
    let ok;
    if (i === g.length) ok = j === p.length;
    else if (g[i] === '**') ok = i === g.length - 1 ? j < p.length : (at(i + 1, j) || (j < p.length && at(i, j + 1)));
    else ok = j < p.length && segmentOf(g[i]).test(p[j]) && at(i + 1, j + 1);
    seen.set(key, ok);
    return ok;
  };
  return at(0, 0);
}
function speaksOf(glob, place) {
  if (quick(glob) && rulesMod.globFollowed(under(place))) return rulesMod.globsMeet(glob, under(place)) || (place !== '.' && matchesFile(glob, place));
  const g = literalStart(glob); const p = place === '.' ? '' : `${place}/`;
  return p.startsWith(g) || g.startsWith(p);
}

// Whole or not at all: past a number of pairs, or past the time a mode can wait, nothing is named.
const PAIRS_MAX = 250000; const TIME_MS = 4000;
const started = Date.now();
let stopped = both && paths.length * balance.places.length > PAIRS_MAX ? `${paths.length} path(s) against ${balance.places.length} place(s) is more than is compared here` : null;
const late = () => { if (!stopped && Date.now() - started > TIME_MS) stopped = `it did not finish in ${TIME_MS / 1000} s`; return Boolean(stopped); };
const judged = paths.filter((p) => p.rule.tier === 'high-risk' || p.rule.core === true);
let unowned = []; let unbounded = [];
if (both && !stopped) {
  try {
    unowned = balance.places.filter((place) => !late() && place !== '.' && !paths.some((p) => speaksOf(p.glob, place)));
    unbounded = judged.filter((p) => !late() && !balance.places.some((place) => speaksOf(p.glob, place)))
      .map((p) => ({ glob: p.glob, tier: p.rule.tier || loaded.rules.defaults.tier, core: p.rule.core === true }));
  } catch (e) { stopped = 'a path of the map could not be compared'; }
  if (stopped) { unowned = []; unbounded = []; }
}
const compared = both && !stopped;
const restated = rulesState === 'read'
  ? paths.flatMap((p) => (p.rule.invariants || []).map((inv) => rulesMod.invariantText(inv)).filter((t) => /\bimports?\b/i.test(t)).map((invariant) => ({ glob: p.glob, invariant })))
  : [];

// Written and left to drain: an exit right after a write cuts what a pipe had not yet taken.
if (json) {
  process.stdout.write(`${JSON.stringify({ rules: { state: rulesState, paths: paths.length }, balance: { state: balance.state, boundaries: balance.places.length }, compared, ...(stopped ? { stopped } : {}), unowned, unbounded, restated }, null, 2)}\n`);
} else {
  const clip = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').slice(0, 160);
  const section = (title, rows) => (rows.length ? [`${title} (${rows.length}):`, ...rows.map((r) => `  ${clip(r)}`)] : [`${title}: none`]);
  const out = [
    `${RULES_FILE}: ${rulesState}${rulesState === 'read' ? ` (${paths.length} path(s))` : ''}`,
    `${BALANCE_FILE}: ${balance.state}${balance.state === 'read' ? ` (${balance.places.length} place(s) a boundary is declared from)` : ''}`,
  ];
  if (!both) out.push('compared: nothing (both files must be present and read whole)');
  else if (stopped) out.push(`compared: nothing (${stopped})`);
  else {
    out.push(...section('boundary with no path of the map', unowned));
    out.push(...section('high-risk or core path with no boundary', unbounded.map((u) => `${u.glob}  ${u.core ? 'core' : u.tier}`)));
  }
  if (rulesState === 'read') out.push(...section('invariant that speaks of imports (a boundary may already state it)', restated.map((r) => `${r.glob}  ${r.invariant}`)));
  process.stdout.write(`${out.join('\n')}\n`);
}
