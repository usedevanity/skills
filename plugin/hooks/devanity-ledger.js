#!/usr/bin/env node
'use strict';
// devanity — the local ledger: append-only JSONL under <git-common-dir>/devanity/,
// so it is shared by every worktree and subagent of one repository and can never be committed.
// Without git the ledger is disabled (every write is a no-op that reports false) and the guards
// then record nothing and block nothing.
//
// Kinds: contracts · decisions · proofs · events. Records carry ts and session_id; a
// concurrent writer (parallel subagents) appends whole lines with O_APPEND; readers tolerate a torn
// last line. Also a read-only CLI: `node hooks/devanity-ledger.js stats|prune [--cwd <p>] [--json]`.

const fs = require('fs');
const path = require('path');
const rulesMod = require('./devanity-rules');
const rt = require('./devanity-runtime');
const { spawnSync } = require('child_process');

const KINDS = ['contracts', 'decisions', 'proofs', 'events'];
const RETENTION_DAYS = 90;

// Contract lifecycle: the phases a `devanity-contract:` block may declare, the two that
// close a change, and how long an unclosed change stays "open" before an abandoned session stops
// pinning the next one to its phase.
const CONTRACT_PHASES = ['FRAME', 'INSPECT', 'PROVE', 'EXECUTE', 'VERIFY', 'ASSURE', 'DONE', 'ABANDONED'];
const CLOSED_PHASES = ['DONE', 'ABANDONED'];
const CONTRACT_TTL_MS = 24 * 3600000;

// The repository's common git dir for `cwd` (worktrees share it), or null outside git. Found once
// per directory in a hook's run, an answer of none included: a command naming many guarded paths asks
// for each of them, and a git that does not answer is waited on once.
const commonDirs = new Map();
function gitCommonDir(cwd) {
  const key = cwd || process.cwd();
  if (!commonDirs.has(key)) commonDirs.set(key, findCommonDir(key));
  return commonDirs.get(key);
}

function findCommonDir(cwd) {
  try {
    const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 3000 });
    if (r.status !== 0) return null;
    const out = r.stdout.trim();
    if (!out) return null;
    return path.resolve(cwd || process.cwd(), out);
  } catch (e) {
    return null;
  }
}

function ledgerDir(cwd) {
  const common = gitCommonDir(cwd);
  return common ? path.join(common, 'devanity') : null;
}

function fileFor(dir, kind) {
  if (!KINDS.includes(kind)) throw new Error(`unknown ledger kind: ${kind}`);
  return path.join(dir, `${kind}.jsonl`);
}

// Appends one record. Returns true when written, false when the ledger is unavailable.
function append(cwd, kind, record, sessionId) {
  const dir = ledgerDir(cwd);
  if (!dir) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), session_id: sessionId || null, ...record }) + '\n';
    fs.appendFileSync(fileFor(dir, kind), line, { flag: 'a' });
    return true;
  } catch (e) {
    return false;
  }
}

// Every parseable record of a kind, oldest first; a torn last line is skipped, never thrown.
function read(cwd, kind) {
  const dir = ledgerDir(cwd);
  if (!dir) return [];
  let text;
  // a ledger is a regular file: anything else (a fifo, a device) is never waited on
  try { const f = fileFor(dir, kind); if (!fs.statSync(f).isFile()) return []; text = fs.readFileSync(f, 'utf8'); } catch (e) { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object' && !Array.isArray(r)) out.push(r); } catch (e) { /* torn or foreign line */ }
  }
  return out;
}

// The date a record carries: its `ts` only when written as `toISOString` writes it (as `append`
// stamps it, unless the record brings its own), never what a lenient parser makes of other
// text (`Date.parse('x 2026-11-20')` is a date). NaN when it carries none.
function writtenAt(r) {
  const t = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN;
  return Number.isNaN(t) || new Date(t).toISOString() !== r.ts ? NaN : t;
}

// Records of a kind folded by id: the latest record per id wins field by field. Given a `now`,
// only records dated at or before it enter, whenever they were written (the ledger is local and
// unsigned); without one, every record does, as live.
function latestById(cwd, kind, now = Infinity) {
  const byId = new Map();
  for (const r of read(cwd, kind)) if (r && r.id && (now === Infinity || writtenAt(r) <= now)) byId.set(r.id, { ...(byId.get(r.id) || {}), ...r });
  return [...byId.values()];
}

// Decisions are records {id, path?, kind: reversible|irreversible|human, status: pending|decided,
// by: agent-default|human, chosen?}. The latest record per id wins.
function decisions(cwd, now) {
  return latestById(cwd, 'decisions', now);
}

function pendingDecisions(cwd) {
  return decisions(cwd).filter((d) => d.status === 'pending');
}

// A human decision that authorizes edits under `rel` in this repository: status decided, by
// human, its path (a glob or a prefix) covers rel, and it is still in scope: younger than
// DECISION_TTL_MS and, when given for a change, that change still open (or `--standing`). The guard
// never widens this.
const DECISION_TTL_MS = 24 * 3600 * 1000;
function inScope(d, open, now = Date.now(), capped = true) {
  if (d.standing === true) return true;             // `/devanity allow <glob> --standing`: a human said for good
  // Given for a change: while it is open and never past 24 h after it was typed (G-013, P-005); a
  // session that keeps the change open by declaring phases never extends what a human granted.
  if (d.contract && !open.has(d.contract)) return false;
  if (d.contract && !capped) return true;   // the ceiling a change was approved with: while it is open
  const t = Date.parse(d.ts || '');
  return Number.isFinite(t) && now - t <= DECISION_TTL_MS;
}
// The human decisions that authorize right now: decided, by a human, in scope. One given for a
// change dies with it: an id closed and declared again is a new opening, and nothing a human said
// before the close comes back with it. `capped: false` keeps a grant past its 24 h while its change is
// open: the scope it approved stays the write ceiling though it no longer authorizes (G-013).
function inForce(cwd, { capped = true } = {}) {
  const open = new Set(openContracts(cwd).map((c) => c.id));
  // When each change last ended: a closing phase, or 24 h with no new phase (it expired, and an id
  // declared again after that is a new opening).
  const closed = new Map(); const last = new Map();
  for (const r of read(cwd, 'contracts')) {
    if (!r || !r.id || typeof r.ts !== 'string') continue;
    const prev = Date.parse(last.get(r.id) || '');
    if (Number.isFinite(prev) && Date.parse(r.ts) - prev > CONTRACT_TTL_MS) closed.set(r.id, new Date(prev + CONTRACT_TTL_MS).toISOString());
    if (isClosed(r)) closed.set(r.id, r.ts);
    last.set(r.id, r.ts);
  }
  return decisions(cwd).filter((d) => d.status === 'decided' && d.by === 'human' && inScope(d, open, Date.now(), capped)
    && !(d.contract && d.standing !== true && closed.has(d.contract) && closed.get(d.contract) >= String(d.ts || '')));   // ISO timestamps: text order is time order
}
function humanDecisionFor(cwd, rel, globToRegExp) {
  // A record with no usable path (a hand-edited line) authorizes nothing and breaks nothing: a throw
  // here would switch the guard off for every path and empty the pending list.
  if (typeof rel !== 'string' || !rel) return null;
  const covers = (g) => typeof g === 'string' && g !== '' && ((globToRegExp && globToRegExp(g).test(rel)) || rel === g || rel.startsWith(g.replace(/\/?$/, '/')));
  let approved = null;
  for (const d of inForce(cwd)) {
    if (covers(d.path)) return d;   // typed for the path: it comes before a scope that merely covers it
    // `/devanity go`: the scope of a change, approved whole (`paths`). It never reaches the rules
    // file or the ledger, and the guard keeps a role's boundary and a held area under it (`go`).
    if (!approved && Array.isArray(d.paths) && d.paths.some(covers) && !rulesMod.PROTECTED.some((p) => p.re.test(rel))) approved = { ...d, go: true };
  }
  return approved;
}
// The approval `/devanity go` recorded for a change, while it stands: the scope as the human saw it.
function approval(cwd, contractId) {
  return inForce(cwd).find((d) => Array.isArray(d.paths) && d.contract === contractId) || null;
}

// A permission and a question are different things to owe: a permission is a request to write
// somewhere (a path and nothing to choose), a question has options. Records written by the guard and
// by `/devanity allow` say `act: 'grant'`; older ones are read by their shape.
function isGrant(d) {
  return d.act === 'grant' || (typeof d.path === 'string' && d.path !== '' && !d.question);
}
// What a human owes this repository: the questions to answer, and the permissions still asked.
// A request is one file that asked (`path`), under the area it was blocked for (`scope`: its map
// entry, else the file). While pending it is listed whenever no human decision in scope covers
// that file, so a grant that lapses or is refused brings it back; the file is tested against the
// human's glob, never the area's text. A request answered by id is closed: its file is queued
// again at the next block. A human reads requests by area: `areas` groups them.
const isTestQuestion = (d) => d.by === 'agent' && d.decide_kind === 'scope' && typeof d.path === 'string' && /^T-/.test(String(d.id));
function owed(cwd, globToRegExp) {
  const pending = pendingDecisions(cwd);
  // A scope approved with `go` never lifts a role's boundary or a held area: those requests stay asked.
  const grants = pending.filter((d) => { if (!isGrant(d)) return false; const h = humanDecisionFor(cwd, d.path, globToRegExp); return !h || (h.go && (d.why === 'role' || d.why === 'held')); });
  const byArea = new Map();
  for (const d of grants) {
    const area = (typeof d.scope === 'string' && d.scope) || (typeof d.path === 'string' && d.path) || '?';
    byArea.set(area, [...(byArea.get(area) || []), d]);
  }
  return {
    // A frozen-test question is a permission asked as a question: a human grant over its path answered it.
    questions: pending.filter((d) => !isGrant(d) && !(isTestQuestion(d) && humanDecisionFor(cwd, d.path, globToRegExp))),
    areas: [...byArea].map(([area, requests]) => ({ area, requests })),
  };
}

// Contracts are records {id, phase, intent, scope, forbidden?, proof?, pending?}, a compact
// projection of the Change Contract (skills/devanity/reference/change.schema.json). The latest
// record per id wins; `ts` is then the time of the latest phase declaration.
function contracts(cwd, now) {
  return latestById(cwd, 'contracts', now);
}

function contractAge(c, now) {
  const t = c.ts ? Date.parse(c.ts) : NaN;
  return Number.isNaN(t) ? Infinity : now - t;
}

function isClosed(c) {
  return CLOSED_PHASES.includes(String(c.phase || '').toUpperCase());
}

// Unclosed contracts declared within the last 24 h, newest first.
function openContracts(cwd, now = Date.now()) {
  // newest first; two declared in the same millisecond, the later written first
  const written = new Map();
  read(cwd, 'contracts').forEach((r, k) => { if (r && r.id) written.set(r.id, k); });
  return contracts(cwd)
    .filter((c) => !isClosed(c) && contractAge(c, now) <= CONTRACT_TTL_MS)
    .sort((a, b) => contractAge(a, now) - contractAge(b, now) || written.get(b.id) - written.get(a.id));
}

// The one open contract the next session continues from (the most recently declared), or null.
function openContract(cwd, now = Date.now()) {
  return openContracts(cwd, now)[0] || null;
}

// Unclosed contracts older than 24 h: no longer injected, reported by `stats` as expired.
function expiredContracts(cwd, now = Date.now()) {
  return contracts(cwd).filter((c) => !isClosed(c) && contractAge(c, now) > CONTRACT_TTL_MS);
}

// Drops records older than RETENTION_DAYS from every kind. Best effort; never throws.
function prune(cwd, now = Date.now()) {
  const dir = ledgerDir(cwd);
  if (!dir) return false;
  const cutoff = now - RETENTION_DAYS * 86400000;
  let tmp = null;
  try {
    for (const kind of KINDS) {
      const file = fileFor(dir, kind);
      if (!fs.existsSync(file)) continue;
      const kept = read(cwd, kind).filter((r) => !r.ts || Date.parse(r.ts) >= cutoff);
      // Rewrite through a temp file and a rename, so a prune that dies mid-write loses nothing.
      // deferred: a hook that appends between the read and the rename loses its line (no lock);
      // revisit if prune ever runs automatically rather than by hand.
      tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, kept.map((r) => JSON.stringify(r)).join('\n') + (kept.length ? '\n' : ''));
      fs.renameSync(tmp, file);
      tmp = null;
    }
    return true;
  } catch (e) {
    if (tmp) try { fs.unlinkSync(tmp); } catch (_) { /* already gone */ }
    return false;
  }
}

// ---------------------------------------------------------------- option labels

// A [DECIDE] block's `options:` line is `<label> → consequence · <label> → consequence`; the label
// is the id a human answers with and the one the recommendation names. `labelOf` maps free text
// (an answer, a recommendation) onto one of those labels: the whole text, or its first word when
// exactly one label starts with it. Null when nothing matches or the match is ambiguous.
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!?,;:]+$/, '').trim();
const firstWord = (s) => norm(s).split(/[\s,:;.!?]+/)[0] || '';
// Options as written, one entry each: separated by `·`, or by ` | ` (the other way people write a
// choice; a `|` with no spaces around it stays inside its option).
function optionEntries(options) {
  // an entry with no label names nothing a human could answer with: it takes no number
  return String(options || '').split(/·|\s\|\s/).map((o) => o.replace(/\s+/g, ' ').trim()).filter((o) => norm(o.split('→')[0]));
}
function optionLabels(options) {
  return optionEntries(options).map((o) => norm(o.split('→')[0])).filter(Boolean);
}
function labelOf(options, text) {
  const labels = optionLabels(options);
  const t = norm(text);
  if (!labels.length || !t) return null;
  const exact = labels.find((l) => l === t);
  if (exact) return exact;
  const w = firstWord(t);
  // A `<…>` word is a template slot, never the start of a label: such a label is named only whole,
  // then the recommendation's suffix (`, p=0.5`); the longest label named wins.
  if (/^<[^>]*>$/.test(w)) return labels.filter((l) => t === l || (t.startsWith(l) && /^[\s,;:.!?]/.test(t.slice(l.length)))).sort((a, b) => b.length - a.length)[0] || null;
  const byWord = labels.filter((l) => firstWord(l) === w);
  return byWord.length === 1 ? byWord[0] : null;
}

// ---------------------------------------------------------------- stats

// The repository's numbers over the retention window. Read-only; null outside git. Given a
// `window` ({ since }), they are those of the records dated in [max(since, now − 90 days), now],
// whenever written (the ledger is local and unsigned), but for the acts on a change closed in it,
// which are those of its opening however early (`actsPerOpening`); none undated or dated after it. Areas are named by the map in the checkout, as live.
function stats(cwd, now = Date.now(), window) {
  const dir = ledgerDir(cwd);
  if (!dir) return null;
  const cutoff = Math.max(now - RETENTION_DAYS * 86400000, window?.since ?? -Infinity);
  const asOf = window ? now : Infinity;
  const inWindow = window ? (r) => writtenAt(r) >= cutoff && writtenAt(r) <= now : (r) => !r.ts || Date.parse(r.ts) >= cutoff;
  const count = (list, pred) => list.filter(pred).length;
  const dec = decisions(cwd, asOf).filter(inWindow);
  const proofs = read(cwd, 'proofs').filter(inWindow);
  const events = read(cwd, 'events').filter(inWindow);
  const all = contracts(cwd, asOf).filter(inWindow);
  const live = (c) => !isClosed(c);
  const open = all.filter((c) => live(c) && contractAge(c, now) <= CONTRACT_TTL_MS);
  const expired = all.filter((c) => live(c) && contractAge(c, now) > CONTRACT_TTL_MS);
  const phase = (c) => String(c.phase || '').toUpperCase();
  return {
    ledger: dir,
    window_days: RETENTION_DAYS,
    decisions: {
      pending: count(dec, (d) => d.status === 'pending'),
      decided_human: count(dec, (d) => d.status === 'decided' && d.by === 'human'),
      decided_agent_default: count(dec, (d) => d.status === 'decided' && d.by === 'agent-default'),
    },
    proofs: {
      verified: count(proofs, (p) => /^VERIFIED\b/i.test(String(p.status || ''))),
      not_verified: count(proofs, (p) => /^NOT_VERIFIED\b/i.test(String(p.status || ''))),
      false_ready: count(events, (e) => e.kind === 'false_ready'),
    },
    contracts: {
      open: open.length,
      done: count(all, (c) => phase(c) === 'DONE'),
      abandoned: count(all, (c) => phase(c) === 'ABANDONED'),
      expired: expired.length,
    },
    events: {
      blocked: count(events, (e) => e.kind === 'blocked'),
      would_block: count(events, (e) => e.kind === 'would_block'),
    },
    // Human acts by kind: an answer (`decide`, `accept`), a permission (`allow`), a launch (`go`).
    acts: {
      decide: count(dec, (d) => d.by === 'human' && d.status === 'decided' && !isGrant(d)),
      allow: count(dec, (d) => d.by === 'human' && d.status === 'decided' && isGrant(d) && !Array.isArray(d.paths)),
      go: count(dec, (d) => d.by === 'human' && d.status === 'decided' && Array.isArray(d.paths)),
    },
    // The FASE-B §9 signals, from what was recorded one by one (a record per id folds repeats away):
    // acts per closed change, from the typed turns, every act on a change closed in a window however
    // early; and the areas granted again and again, from the grants (debt proposes `--standing` or an oracle).
    acts_per_change: window ? actsPerOpening(cwd, cutoff, now) : actsPerChange(events, all),
    grants_repeated: grantsRepeated(cwd, read(cwd, 'decisions').filter(inWindow)),
    scope_untouched: scopeUntouched(proofs),
    attention: attention(events, open),
    recommendation: recommendation(dec),
    principles: principles(cwd, dec),
    cost: cost(proofs),
  };
}

// What a change costs here (A3.1): the latest proof per contract carries the diff's files, lines
// and map areas; the medians say what an intent costs in this repository.
function cost(proofs) {
  const last = new Map();
  for (const p of proofs) if (p && typeof p.files === 'number') last.set(p.contract || 'adhoc', p);
  const rows = [...last.values()];
  const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  // Scope coverage (A0.5): over the changes that declared a scope, the share of changed paths it covered.
  const scoped = rows.filter((r) => typeof r.in_scope === 'number');
  const inScope = scoped.reduce((n, r) => n + r.in_scope, 0);
  const scopedFiles = scoped.reduce((n, r) => n + r.in_scope + (r.out_of_scope || 0), 0);
  return {
    changes: rows.length, median_files: median(rows.map((r) => r.files)), median_lines: median(rows.map((r) => r.lines)), median_areas: median(rows.map((r) => (Array.isArray(r.areas) ? r.areas.length : 0))),
    scoped_changes: scoped.length, scoped_files: scopedFiles, in_scope: inScope, scope_coverage: scopedFiles ? Math.round((inScope / scopedFiles) * 100) / 100 : null,
  };
}

// Principle candidates (A2.4): three or more human decisions of one kind under one map area are
// the regularity `debt` turns into a proposed principle (the map entry's `invariants`, `from` the
// decisions). Measured here; the proposal stays the mode's, the acceptance the human's.
const PRINCIPLE_MIN = 3;
function principles(cwd, dec) {
  // The map is the checkout's (a worktree has its own), never the common dir's parent.
  const loaded = rulesMod.loadRules(rt.gitToplevel(cwd) || cwd);
  if (!loaded.present || loaded.errors.length) return { candidates: [] };
  const groups = new Map();
  for (const d of dec) {
    // A permission never writes a principle (FASE-B 3.3): repeated ones are `grants_repeated`.
    if (d.status !== 'decided' || d.by !== 'human' || d.act === 'grant' || typeof d.path !== 'string' || !d.path) continue;
    const area = rulesMod.ruleFor(loaded.rules, d.path).glob;
    if (!area) continue;
    const key = `${area}\u0000${d.decide_kind || 'unknown'}`;
    if (!groups.has(key)) groups.set(key, { area, kind: d.decide_kind || 'unknown', decisions: [] });
    groups.get(key).decisions.push(d.id);
  }
  const candidates = [...groups.values()].filter((g) => g.decisions.length >= PRINCIPLE_MIN)
    .sort((a, b) => a.area.localeCompare(b.area) || a.kind.localeCompare(b.kind));
  return { candidates };
}

function actsPerChange(events, all) {
  const closed = new Set(all.filter((c) => isClosed(c)).map((c) => c.id));
  const out = { closed_changes: closed.size, decide: 0, accept: 0, allow: 0, go: 0 };
  for (const e of events) if (e.kind === 'human_turn' && closed.has(e.contract) && Object.prototype.hasOwnProperty.call(out, e.act) && e.act !== 'closed_changes') out[e.act]++;
  return out;
}
// In a window, a change is an opening: the records of an id from its first, or from the first after a
// closing, to its next closing, so a change declared only as done is one. Each closing dated in
// [from, to] that ends one is a change closed (a closing right after a closing ends nothing), and its
// acts are the turns on its id dated after the previous closing that ended one, however early; an
// opening still open counts nothing, and a record with no id is no change's.
function actsPerOpening(cwd, from, to) {
  const byTime = (list, key) => list.map((r) => [writtenAt(r), r]).filter(([t, r]) => r && r[key] && t <= to).sort((a, b) => a[0] - b[0]);
  const spans = new Map();
  const state = new Map();
  for (const [t, r] of byTime(read(cwd, 'contracts'), 'id')) {
    const st = state.get(r.id) || { last: -Infinity, open: true };
    if (!isClosed(r)) st.open = true;
    else if (st.open) {
      if (t >= from) (spans.get(r.id) || spans.set(r.id, []).get(r.id)).push([st.last, t]);
      st.last = t; st.open = false;
    }
    state.set(r.id, st);
  }
  const out = { closed_changes: [...spans.values()].reduce((n, l) => n + l.length, 0), decide: 0, accept: 0, allow: 0, go: 0 };
  for (const [t, e] of byTime(read(cwd, 'events'), 'contract')) {
    if (e.kind !== 'human_turn' || !['decide', 'accept', 'allow', 'go'].includes(e.act)) continue;
    if ((spans.get(e.contract) || []).some(([a, b]) => t > a && t <= b)) out[e.act]++;
  }
  return out;
}
// Over the latest proof per change that declared a scope: globs declared, and those no changed path met.
function scopeUntouched(proofs) {
  const last = new Map();
  for (const p of proofs) if (p && typeof p.declared === 'number') last.set(p.contract || 'adhoc', p);
  const rows = [...last.values()];
  return { changes: rows.length, declared: rows.reduce((n, r) => n + r.declared, 0), untouched: rows.reduce((n, r) => n + (r.untouched || 0), 0) };
}
// Each grant a person recorded (`allow`, or `decide --path` under an id the ledger does not hold), named by
// the map entry its glob's text matches read as a path (as `ruleFor` reads a path), else by the glob: the
// record, not the turn, since a typed path may be absolute or refused.
function grantsRepeated(cwd, records) {
  const loaded = rulesMod.loadRules(rt.gitToplevel(cwd) || cwd);
  const counts = new Map();
  for (const r of records) {
    if (!r || r.by !== 'human' || r.status !== 'decided' || r.act !== 'grant' || Array.isArray(r.paths) || typeof r.path !== 'string' || !r.path) continue;
    const area = (!loaded.errors.length && loaded.present && rulesMod.ruleFor(loaded.rules, r.path).glob) || r.path;
    counts.set(area, (counts.get(area) || 0) + 1);
  }
  return [...counts].filter(([, c]) => c >= 2).map(([area, count]) => ({ area, count })).sort((a, b) => b.count - a.count || a.area.localeCompare(b.area));
}

// Human turns (A0.1): what the developer's attention was spent on, and how much of it landed
// inside the open change.
function attention(events, open) {
  const turns = events.filter((e) => e.kind === 'human_turn');
  const openIds = new Set(open.map((c) => c.id));
  const of = (type) => turns.filter((t) => t.type === type).length;
  return { human_turns: turns.length, decide: of('decide'), command: of('command'), message: of('message'), in_open_change: turns.filter((t) => openIds.has(t.contract)).length };
}

// How often the agent's recommendation was the answer the human gave (A0.2): scored only where the
// answer matched an offered label and the recommendation named one; per decide kind.
function recommendation(dec) {
  const decided = dec.filter((d) => d.status === 'decided' && d.by === 'human');
  const out = { decided: decided.length, scored: 0, matched: 0, by_kind: {}, log_loss: { scored: 0, mean: null } };
  const loss = { n: 0, sum: 0 };
  for (const d of decided) {
    const rec = d.option ? labelOf(d.options, d.recommendation) : null;
    if (!rec) continue;
    const kind = d.decide_kind || 'unknown';
    const k = out.by_kind[kind] || (out.by_kind[kind] = { scored: 0, matched: 0, log_loss: { scored: 0, mean: null }, _loss: { n: 0, sum: 0 } });
    out.scored++; k.scored++;
    if (rec === d.option) { out.matched++; k.matched++; }
    // Log-loss (A5): `p=<0–1>` on the recommendation is the agent's probability that its pick is the
    // answer; the rest is spread evenly over the other options. The loss is -ln of the probability
    // the human's answer was given, so a confident miss costs more than a hedge.
    const p = probabilityOf(d.recommendation);
    const n = optionLabels(d.options).length;
    if (p === null || n < 2) continue;
    const q = Math.max(rec === d.option ? p : (1 - p) / (n - 1), 1e-3);
    const l = -Math.log(q);
    loss.n++; loss.sum += l; k._loss.n++; k._loss.sum += l;
  }
  const mean = (x) => (x.n ? Math.round((x.sum / x.n) * 100) / 100 : null);
  out.log_loss = { scored: loss.n, mean: mean(loss) };
  for (const k of Object.values(out.by_kind)) { k.log_loss = { scored: k._loss.n, mean: mean(k._loss) }; delete k._loss; }
  return out;
}
function probabilityOf(text) {
  const m = /\bp\s*=\s*(0?\.\d+|1(?:\.0+)?|0)(?![\d.])/.exec(String(text || ''));   // the whole number: `p=1.5` is not `p=1`
  if (!m) return null;
  const p = Number(m[1]);
  return p > 0 && p <= 1 ? p : null;
}

function renderStats(s) {
  if (!s) return 'devanity stats: no ledger here (not a git repository).';
  return [
    `devanity stats (${s.ledger}, last ${s.window_days} days)`,
    `decisions: ${s.decisions.pending} pending · ${s.decisions.decided_human} decided by human · ${s.decisions.decided_agent_default} decided by agent-default`,
    `proofs: ${s.proofs.verified} VERIFIED · ${s.proofs.not_verified} NOT_VERIFIED · ${s.proofs.false_ready} false_ready`,
    `contracts: ${s.contracts.open} open · ${s.contracts.done} done · ${s.contracts.abandoned} abandoned · ${s.contracts.expired} expired`,
    `guards: ${s.events.blocked} blocked · ${s.events.would_block} would_block`,
    `acts: ${s.acts.decide} decide · ${s.acts.allow} allow · ${s.acts.go} go`,
    `acts per closed change: ${s.acts_per_change.closed_changes} closed · ${s.acts_per_change.decide} decide · ${s.acts_per_change.accept} accept · ${s.acts_per_change.allow} allow · ${s.acts_per_change.go} go`,
    `grants repeated: ${s.grants_repeated.length ? s.grants_repeated.map((g) => `${g.area} ×${g.count}`).join(' · ') : 'none'}`,
    `scope untouched: ${s.scope_untouched.untouched} of ${s.scope_untouched.declared} declared globs, over ${s.scope_untouched.changes} change(s)`,
    `attention: ${s.attention.human_turns} human turns · ${s.attention.decide} decide · ${s.attention.command} command · ${s.attention.message} message · ${s.attention.in_open_change} in the open change`,
    `recommendation: ${s.recommendation.scored} of ${s.recommendation.decided} decided answers scored · ${s.recommendation.matched} matched the recommendation${renderKinds(s.recommendation.by_kind)}${s.recommendation.log_loss.scored ? ` · log-loss ${s.recommendation.log_loss.mean} over ${s.recommendation.log_loss.scored}` : ''}`,
    s.principles.candidates.length
      ? `principles: ${s.principles.candidates.length} candidate${s.principles.candidates.length > 1 ? 's' : ''} · ${s.principles.candidates.map((c) => `${c.area} ${c.kind} ×${c.decisions.length} (${c.decisions.join(', ')})`).join(' · ')}`
      : 'principles: no candidate',
    s.cost.changes ? `cost: ${s.cost.changes} change${s.cost.changes > 1 ? 's' : ''} · median ${s.cost.median_files} files · ${s.cost.median_lines} lines · ${s.cost.median_areas} map areas${s.cost.scope_coverage === null ? '' : ` · scope coverage ${s.cost.scope_coverage} (${s.cost.in_scope} of ${s.cost.scoped_files} files)`}` : 'cost: no measured change',
  ].join('\n');
}

function renderKinds(byKind) {
  const parts = Object.entries(byKind).map(([k, v]) => `${k} ${v.matched}/${v.scored}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

// ---------------------------------------------------------------- CLI

const USAGE = 'usage: node hooks/devanity-ledger.js stats [--cwd <path>] [--json] | prune [--cwd <path>] [--json]';

function cli(argv) {
  const [sub, ...rest] = argv;
  let cwd = process.cwd();
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--cwd' && rest[i + 1]) cwd = path.resolve(rest[++i]);
    else if (rest[i] === '--json') json = true;
    else return { code: 1, out: USAGE };
  }
  if (sub === 'stats') {
    const s = stats(cwd);
    return { code: 0, out: json ? JSON.stringify(s) : renderStats(s) };
  }
  if (sub === 'prune') {
    const ok = prune(cwd);
    return { code: 0, out: json ? JSON.stringify({ pruned: ok, window_days: RETENTION_DAYS }) : (ok ? `devanity prune: records older than ${RETENTION_DAYS} days dropped.` : 'devanity prune: no ledger here (not a git repository).') };
  }
  return { code: 1, out: USAGE };
}

// The commit a session started at (G-011): what the map grants by itself (`write: oracle`, the
// declared check) is read there, never at a HEAD the session moved. Recorded once per session: a
// resume, a compaction or a clear does not move it.
// `granting`: only a start the SessionStart hook recorded. One the guard inferred on the session's
// first tool call serves the measurement, never a grant: by then HEAD may hold an opt-in another
// session committed (a session with no recorded start is granted nothing).
function sessionHead(cwd, sid, { granting = false } = {}) {
  if (!sid) return null;
  const e = read(cwd, 'events').find((x) => x && x.kind === 'session_start' && x.session_id === sid && typeof x.head === 'string' && x.head);
  return e && !(granting && e.inferred === true) ? e.head : null;
}
// A session that began before the repository's first commit: recorded with `head: null`, it
// grants nothing, and the oracle measures it from the empty tree.
function startedUnborn(cwd, sid) {
  return !!sid && read(cwd, 'events').some((x) => x && x.kind === 'session_start' && x.session_id === sid && x.head === null);
}
// The commit write: oracle is read at for this session: recorded once with a start SessionStart
// saw (never an inferred one); a start recorded without it grants nothing.
function sessionBase(cwd, sid) {
  if (!sid) return null;
  const e = read(cwd, 'events').find((x) => x && x.kind === 'session_start' && x.session_id === sid && typeof x.head === 'string' && x.head);
  return e && e.inferred !== true && typeof e.base === 'string' && e.base ? e.base : null;
}
// G-201, G-202: the fingerprint of a text the agent scheduled, compared with a later prompt; the
// text itself never enters the ledger. Trimmed, as the mode hook reads a prompt.
const promptHash = (text) => require('crypto').createHash('sha256').update(String(text).trim()).digest('hex');
// Recorded in the repository the call was made in, and in the user's config dir: the text can come
// back in a session whose directory is another repository, or none.
const scheduledFile = () => path.join(rt.configDir(), 'devanity', 'scheduled.jsonl');
function recordScheduled(root, rec, sessionId) {
  if (root) append(root, 'events', { kind: 'scheduled_prompt', ...rec }, sessionId);
  try {
    fs.mkdirSync(path.dirname(scheduledFile()), { recursive: true });
    fs.appendFileSync(scheduledFile(), JSON.stringify({ ts: new Date().toISOString(), session_id: sessionId || null, ...rec }) + '\n');
  } catch (e) { /* best effort, like every ledger write */ }
}
// deferred: the config-dir file is read whole and never pruned; revisit when it passes a few MB.
function scheduledBy(cwd, text) {
  const h = promptHash(text);
  const has = (e) => e && (e.hash === h || (Array.isArray(e.hashes) && e.hashes.includes(h)));
  if (read(cwd, 'events').some((e) => e.kind === 'scheduled_prompt' && has(e))) return true;
  try {
    return fs.readFileSync(scheduledFile(), 'utf8').split('\n').some((l) => { try { return has(JSON.parse(l)); } catch (e) { return false; } });
  } catch (e) { return false; }
}

function recordSessionStart(cwd, sid, head, extra = {}) {
  if (!sid || (!head && head !== null) || sessionHead(cwd, sid) || startedUnborn(cwd, sid)) return false;
  return append(cwd, 'events', { kind: 'session_start', head, ...extra }, sid);
}

module.exports = {
  optionEntries,
  sessionHead, sessionBase, recordSessionStart, startedUnborn,
  CONTRACT_PHASES, KINDS,
  DECISION_TTL_MS, append, approval, contracts, decisions, expiredContracts, humanDecisionFor, inForce, isGrant, isTestQuestion,
  labelOf, optionLabels, ledgerDir, promptHash, recordScheduled, scheduledBy,
  openContract, openContracts, owed, pendingDecisions, prune, read, stats,
};

if (require.main === module) {
  let r;
  try { r = cli(process.argv.slice(2)); } catch (e) { r = { code: 1, out: `devanity ledger: ${e && e.message || e}` }; }
  process.stdout.write(r.out + '\n');
  process.exitCode = r.code;
}
