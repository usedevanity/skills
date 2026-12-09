#!/usr/bin/env node
// The two declarations of a repository read against each other (FASE-C, C3), for the audit and
// init modes: `devanity.rules.json` says who may change a path and what judges the change,
// `balance.json` says what may import what. Each owns its own; this only shows where one speaks of
// a place and the other is silent, so nothing is copied by hand:
//   - a boundary declared from a place no path of the map covers;
//   - a path the map calls high-risk or core that no boundary is declared over;
//   - an invariant of the map that speaks of imports, which a boundary may already state.
// It reads the two files and nothing else, changes nothing, and exits 0 whatever it finds: these
// are observations for a mode to judge, never a gate.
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
  else if (argv[i] === '--root' && argv[i + 1]) root = resolve(argv[++i]);
  else usage(`unknown argument ${argv[i]}`);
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
    if (statSync(file).size > MAX_BYTES) return { state: 'unread', places: [] };
    const said = JSON.parse(readFileSync(file, 'utf8'));
    const list = said && typeof said === 'object' && !Array.isArray(said) ? (said.boundaries === undefined ? [] : said.boundaries) : null;
    if (!Array.isArray(list) || !list.every((b) => b && typeof b === 'object' && isPlace(b.from))) return { state: 'unread', places: [] };
    return { state: 'read', places: [...new Set(list.map((b) => b.from))].sort() };
  } catch (e) { return { state: 'unread', places: [] }; }
}

const loaded = rulesMod.loadRules(root);
const rulesState = !loaded.present ? 'none' : loaded.errors.length ? 'unread' : 'read';
const paths = rulesState === 'read' ? loaded.rules.paths : [];
const balance = boundaries();
const both = rulesState === 'read' && balance.state === 'read';

// Everything under a place, as a glob; the root is everything.
const under = (place) => (place === '.' ? '**' : `${place}/**`);
// A path of the map speaks of a place when some file may lie under both, or the place is one file it matches.
const speaksOf = (glob, place) => rulesMod.globsMeet(glob, under(place)) || (place !== '.' && rulesMod.globToRegExp(glob).test(place));

const unowned = both ? balance.places.filter((place) => place !== '.' && !paths.some((p) => speaksOf(p.glob, place))) : [];
const judged = paths.filter((p) => p.rule.tier === 'high-risk' || p.rule.core === true);
const unbounded = both
  ? judged.filter((p) => !balance.places.some((place) => speaksOf(p.glob, place)))
    .map((p) => ({ glob: p.glob, tier: p.rule.tier || loaded.rules.defaults.tier, core: p.rule.core === true }))
  : [];
const restated = rulesState === 'read'
  ? paths.flatMap((p) => (p.rule.invariants || []).map((inv) => rulesMod.invariantText(inv)).filter((t) => /\bimports?\b/i.test(t)).map((invariant) => ({ glob: p.glob, invariant })))
  : [];

if (json) {
  process.stdout.write(`${JSON.stringify({ rules: { state: rulesState, paths: paths.length }, balance: { state: balance.state, boundaries: balance.places.length }, unowned, unbounded, restated }, null, 2)}\n`);
  process.exit(0);
}
const clip = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').slice(0, 160);
const section = (title, rows) => (rows.length ? [`${title} (${rows.length}):`, ...rows.map((r) => `  ${clip(r)}`)] : [`${title}: none`]);
const out = [
  `${RULES_FILE}: ${rulesState}${rulesState === 'read' ? ` (${paths.length} path(s))` : ''}`,
  `${BALANCE_FILE}: ${balance.state}${balance.state === 'read' ? ` (${balance.places.length} place(s) a boundary is declared from)` : ''}`,
];
if (!both) out.push('compared: nothing (both files must be present and read whole)');
else {
  out.push(...section('boundary with no path of the map', unowned));
  out.push(...section('high-risk or core path with no boundary', unbounded.map((u) => `${u.glob}  ${u.core ? 'core' : u.tier}`)));
}
if (rulesState === 'read') out.push(...section('invariant that speaks of imports (a boundary may already state it)', restated.map((r) => `${r.glob}  ${r.invariant}`)));
process.stdout.write(`${out.join('\n')}\n`);
