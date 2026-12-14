#!/usr/bin/env node
'use strict';
// devanity — UserPromptSubmit hook: tracks the on/off state.
//
// Only a whole message switches state: `/devanity off`,
// `stop devanity`, `normal mode` -> off; `/devanity on` -> on (and the kernel is
// re-injected, since a session that started while off never received it);
// bare `/devanity` -> reports the state; `/devanity status` adds the open change
// and the pending queue; `/devanity reset` abandons the open change; `/devanity go`
// approves the open change's declared scope. Any other prompt -> no output.
// Matching is case-insensitive and ignores trailing punctuation; a prompt that
// merely contains one of the phrases ("add a normal mode toggle") never fires.
//
// Whole-message command matching and the never-hang stdin path follow
// ponytail's hooks/ponytail-mode-tracker.js (https://github.com/DietrichGebert/ponytail,
// (c) 2026 DietrichGebert, MIT License), rewritten for this contract.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const rt = require('./devanity-runtime');
const ledger = require('./devanity-ledger');
const rulesMod = require('./devanity-rules');
const state = require('./devanity-state');
const sensor = require('./devanity-sensor');

// Accepts the bare command and the plugin-scoped form Claude Code may show.
const COMMAND = /^\/(?:devanity:)?devanity(?:\s+(\S+))?$/;
// `decide`, `accept` and `allow` keep their arguments' case: matched on the raw prompt, still whole-message.
const DECIDE = /^\/(?:devanity:)?devanity\s+decide(?:\s+(.*))?$/i;
const ACCEPT = /^\/(?:devanity:)?devanity\s+accept(?:\s+(.*))?$/i;
const ALLOW = /^\/(?:devanity:)?devanity\s+allow(?:\s+(.*))?$/i;
// Argument-less verbs handled here, not by the skill. `pending`, `status` only read the ledger;
// `reset` writes only contract records with phase ABANDONED (never a decision, never
// by:'human' on a decision); `go` records its approval through `decide`, like `allow`.
const VERBS = new Set(['go', 'help', 'off', 'on', 'pending', 'reset', 'status']);
const OFF_PHRASES = new Set(['stop devanity', 'normal mode']);

function normalize(prompt) {
  return String(prompt || '')
    .trim()
    .toLowerCase()
    .replace(/[\s.!?…,;:]+$/u, '')
    .replace(/\s+/g, ' ');
}

// `/devanity <goal>`: anything after the command that is not a hook verb, an authority act or a mode
// the skill reads (modes/<word>.md) is a goal for the router.
const GOAL = /^\/(?:devanity:)?devanity\s+(\S[\s\S]*)$/i;
const ACTS = new Set(['decide', 'accept', 'allow']);
const FIX_GOAL = /^(?:[Ff][Ii][Xx](?:[Ee][Ss])?|[Ii][Mm][Pp][Rr][Oo][Vv][Ee])\b.*\bG-\d+\b/;   // a review's findings are G-###; `IE-11` or `PR-12` is not one
// The words the skill takes typed (its argument-hint): a mode only the route reaches (improve, lead)
// is a goal here, so the router gets the situation.
function modeWords() {
  try {
    const hint = /^argument-hint:\s*'([^']*)'/m.exec(require('fs').readFileSync(require('path').join(__dirname, '..', 'skills', 'devanity', 'SKILL.md'), 'utf8'));
    const group = hint && /[a-z]+(?:\|[a-z]+)+/.exec(hint[1].replace(/\[[a-z ]+\]/g, ' '));
    return new Set(group ? group[0].split('|') : []);
  } catch (e) { return new Set(); }
}
function goalOf(raw) {
  const m = GOAL.exec(String(raw || '').trim());
  if (!m) return null;
  const first = m[1].split(/\s+/)[0].toLowerCase().replace(/[.!?,;:]+$/, '');
  if (VERBS.has(first) || ACTS.has(first) || modeWords().has(first)) return null;
  return m[1].replace(/\s+/g, ' ').trim();
}

// Returns one of VERBS | 'report' | null.
function intentOf(prompt) {
  const text = normalize(prompt);
  if (!text) return null;
  if (OFF_PHRASES.has(text)) return 'off';
  const m = COMMAND.exec(text);
  if (!m) return null;
  const arg = m[1] || '';
  if (VERBS.has(arg)) return arg;
  if (arg === '') return 'report';
  return null; // `/devanity plan ...` and other mode verbs belong to the skill
}

function respond(intent) {
  if (intent === 'off') {
    rt.writeState('off');
    return 'DEVANITY OFF: the devanity rules injected earlier no longer apply for the rest of this session; new sessions and subagents receive nothing until `/devanity on`.';
  }
  if (intent === 'on') {
    const wasOff = rt.readState() === 'off';
    rt.writeState('on');
    const kernel = rt.readKernel().text;
    const body = rt.isAutonomous() ? rt.AUTONOMOUS_LINE + '\n\n' + kernel : kernel;
    return 'DEVANITY ON' + (wasOff ? ' (was off)' : '') + '. Apply the rules below from this turn on.\n\n' + body;
  }
  if (intent === 'report') {
    const state = rt.readState();
    return state === 'off'
      ? 'DEVANITY STATE: off (`/devanity on` turns it back on).'
      : 'DEVANITY STATE: on (`/devanity off` or "stop devanity" as a whole message turns it off).';
  }
  return '';
}

// ---- human decisions --------------------------------------------------------
//
// No self-grant path: this is the ONLY place in the plugin that writes a decision with by:'human'.
// It is trusted because the UserPromptSubmit payload's `prompt` is the text the human typed;
// the model cannot author that payload and no tool call reaches this hook. The PreToolUse guard
// (devanity-guard.js) only ever writes by:'agent' pending records and events. Do not add another
// writer of by:'human' anywhere, and do not expose this through a tool.

function pendingList(cwd) {
  // A question and a permission are owed in different ways: one is answered with `decide`, the
  // other granted with `allow`. Listed apart, so nobody is asked to choose where there is no choice.
  const { questions: pending, areas } = ledger.owed(cwd, rulesMod.globToRegExp);
  const waiting = launchLine(launch(cwd));
  if (!pending.length && !areas.length) return waiting ? `DEVANITY PENDING: no question waiting; no permission asked.\n${waiting}` : 'DEVANITY PENDING: none.';
  // What the one who decides needs: the question and its options when an agent asked one, and what
  // the path guards (from the map) when the guard queued it.
  const root = rt.gitToplevel(cwd) || cwd;
  const loaded = rulesMod.loadRules(root);
  // A record is data someone else wrote: a field of the wrong type reads as absent, never as a throw
  // that blanks the whole listing.
  const str = (v) => (typeof v === 'string' ? v : '');
  const lines = pending.map((d) => {
    const path = str(d.path);
    const head = `- ${rt.clip(d.id, 40)}${d.provisional === true ? ' [provisional]' : ''}${str(d.question) ? `: ${rt.clip(d.question, 300)}` : ''}  path: ${rt.clip(path || '(none)', 120)}  queued by: ${rt.clip(str(d.by) || '?', 20)}  at: ${rt.clip(str(d.ts) || '?', 30)}`;
    // The options as a human picks them: numbered, the recommended one marked, and the line that answers.
    const entries = ledger.optionEntries(d.options);
    const labels = ledger.optionLabels(d.options);
    const recommended = ledger.labelOf(d.options, d.recommendation);
    const mark = (o) => (recommended && ledger.optionLabels(o)[0] === recommended ? '   (recommended)' : '');
    const picks = entries.map((o, k) => `    ${k + 1}. ${rt.clip(o, 200)}${mark(o)}`);
    const token = (recommended && answerToken(labels, labels.indexOf(recommended))) || '<n>';
    if (picks.length) picks.push(`    answer: \`/devanity decide ${rt.clip(d.id, 5000)} ${token}\``);
    // A changed test, as a reviewer reads it: how much, then what was taken out (what a weakening
    // removes) and what was put in.
    const changed = str(d.diff).split(' ⏎ ');
    const of = (sign) => changed.filter((l) => l.startsWith(sign)).map((l) => l.slice(1).trim()).filter(Boolean);
    const side = (sign, name) => [
      ...of(sign).slice(0, 5).map((l) => `    ${name}: ${rt.clip(l, 160)}`),
      of(sign).length > 5 && `    ${name}: … ${of(sign).length - 5} more`,
    ];
    // counted when queued, over the whole diff; an older record has only its clipped text to count
    const count = (sign, stored) => (Number.isInteger(stored) ? stored : changed.filter((l) => l.startsWith(sign)).length);
    const testDiff = str(d.diff)
      ? [`    changed: +${count('+', d.added)} / −${count('-', d.removed)}`, ...side('-', 'removed'), ...side('+', 'added')].filter(Boolean)
      : [];
    const rule = path && !loaded.errors.length ? rulesMod.ruleFor(loaded.rules, path) : null;
    const detail = [
      str(d.axis) && `    axis: ${rt.clip(d.axis, 160)}`,
      str(d.rule) && `    rule: ${rt.clip(d.rule, 400)}`,
      str(d.question) && `    derivation: ${rt.clip(str(d.derivation) || 'none given', 400)}`,   // what was tried before asking (A2.2)
      str(d.acted) && `    acted: ${rt.clip(d.acted, 400)}`,
      ...picks,
      str(d.recommendation) && `    recommendation: ${rt.clip(d.recommendation, 400)}`,
      str(d.if_undecided) && `    if undecided: ${rt.clip(d.if_undecided, 400)}`,
      ...testDiff,
      rule && Array.isArray(rule.invariants) && rule.invariants.length && `    never changes: ${rule.invariants.slice(0, 3).map((v) => rt.clip(rulesMod.invariantText(v), 160)).join('; ')}${rule.invariants.length > 3 ? '; …' : ''}`,
    ].filter(Boolean);
    return [head, ...detail].join('\n');
  });
  const provisional = pending.filter((d) => d.provisional === true).length;
  const asked = !pending.length ? 'DEVANITY PENDING: no question waiting.'
    : `DEVANITY PENDING: ${pending.length} question(s) waiting for a human (answer one with \`/devanity decide <id> <option>\`${provisional ? `; \`/devanity accept [--except <id> <option>, …]\` answers the ${provisional} provisional with their recommendation` : ''}):\n${lines.join('\n')}${(() => { const { oneLine } = owedNow(cwd); return oneLine ? `\nAll at once, each with its recommendation: ${oneLine}` : ''; })()}`;
  if (!areas.length) return waiting ? `${asked}\n${waiting}` : asked;
  // What the one who allows needs: the area the command will name, the files still blocked under
  // it, and what the map says the area is.
  const few = (xs, max) => `${xs.slice(0, 5).map((x) => rt.clip(x, max)).join(', ')}${xs.length > 5 ? ', …' : ''}`;
  const requests = areas.map(({ area, requests: rs }) => {
    const d = rs[0];
    const files = rs.map((r) => str(r.path)).filter((p) => p && p !== area);
    const rule = !loaded.errors.length && str(d.path) ? rulesMod.ruleFor(loaded.rules, str(d.path)) : null;
    const detail = [
      rule && str(rule.purpose) && `    what it is: ${rt.clip(rule.purpose, 160)}`,
      rule && Array.isArray(rule.invariants) && rule.invariants.length && `    never changes: ${rule.invariants.slice(0, 3).map((v) => rt.clip(rulesMod.invariantText(v), 160)).join('; ')}${rule.invariants.length > 3 ? '; …' : ''}`,
    ].filter(Boolean);
    return [`- ${rt.clip(area, 120)}${files.length ? `  asked for: ${few(files, 120)}` : ''}  id: ${few(rs.map((r) => r.id), 40)}  queued by: ${rt.clip(str(d.by) || '?', 20)}  at: ${rt.clip(str(d.ts) || '?', 30)}`, ...detail].join('\n');
  });
  return `${asked}\nDEVANITY PERMISSIONS ASKED: ${areas.length} (a human allows edits with \`/devanity allow <glob> [--standing]\`; \`/devanity decide <id> no\` declines one):\n${requests.join('\n')}${waiting ? `\n${waiting}` : ''}`;
}

// `/devanity decide <id> <option> [--path <glob>]`. An unknown id must name what it authorizes.
const REJECT = /^(?:no|n|nope|não|nao|reject(?:ed)?|deny|denied|refuse[ds]?|decline[ds]?|rejeit(?:ar|o|ad[oa])|negad[oa]|negar|recus(?:ar|o|ad[oa]))$/i;   // the first word
const REJECT_PHRASE = /^(?:no way|not now|do not|don't)\b/i;
// Several answers in one message (A2.3): `G-1 prorate, G-2 usd only --path billing/**`. A comma
// starts a new answer only when a decision id follows it, so `no, prorate` stays one answer.
const ID_TOKEN = /^[A-Za-z]{1,2}-\S+$/;
function decideAll(args, cwd, sessionId, opts = {}) {
  const toks = String(args || '').trim().split(/\s+/).filter(Boolean);
  let pathGlob = null;
  const p = toks.indexOf('--path');
  if (p >= 0) { pathGlob = toks[p + 1] || null; toks.splice(p, 2); }
  const answers = [[]];
  for (const t of toks) {
    const m = /^(.*),$/.exec(t);
    if (m) { if (m[1]) answers[answers.length - 1].push(m[1]); answers.push([]); }
    else answers[answers.length - 1].push(t);
  }
  const parts = [];
  for (const a of answers) {
    if (parts.length && (!a.length || !ID_TOKEN.test(a[0]))) { parts[parts.length - 1].push(',', ...a); continue; }   // not a new answer: the comma was part of the text
    parts.push(a);
  }
  return parts.map((part) => decide(part, pathGlob, cwd, sessionId, opts)).join('\n');
}

// What a human types for option k: its number, unless some label starts with a number (a label a
// number names wins over a position, so there the label is the only unambiguous answer).
// A label is text an agent wrote: one that carries a flag (`--path <glob>`) is never printed in a line
// a human is asked to send, where it would be read as the human's own. Null: no line names that option.
// The same holds for a tail that reads as another answer (`, <id> …`) and for a path the guard queued.
// Judged as printed: `clip` turns a control character into the space that makes a flag.
const FLAG = { test: (t) => /(?:^|\s)--|,\s*[A-Za-z]{1,2}-\S/.test(rt.clip(t, 5000)) };
const answerToken = (labels, k) => {
  if (!labels.some((l) => /^\d/.test(l))) return String(k + 1);
  return FLAG.test(labels[k]) ? null : labels[k];
};
// The line that allows an asked area, or null. An area is the map's glob when the map names one, else
// the file an agent tried to write: text an agent chose. So the line is printed only for a plain path
// (no space, no wildcard, no leading dash: nothing `allow` could read as a flag or widen), or for a
// glob the map itself declares, which a human reviewed. Otherwise a human types the glob they mean.
const PLAIN_PATH = /^(?!-)[A-Za-z0-9_@+.\/-]+$/;
const MAP_GLOB = /^(?!-)[A-Za-z0-9_@+.\/*?{},[\]!-]+$/;
const allowLine = (area, mapGlobs) => (PLAIN_PATH.test(area) || (mapGlobs.has(area) && MAP_GLOB.test(area)) ? `/devanity allow ${area}` : null);
// The map a glob is declared by: the one committed at the session's start, read as the oracle reads
// it (`declaredRules`, required on use: one reading of "declared"). A working-tree edit declares
// nothing, and neither does a commit the session made. A start not recorded yet means no tool call
// ran, so HEAD is the start; with no session named (a band that could not say) nothing is declared.
let SESSION = null;   // the session this process answers: the payload's, or the band's argument
function mapGlobs(cwd) {
  if (!SESSION) return new Set();
  const oracle = require('./devanity-oracle.js');
  const info = oracle.repoInfo(cwd);
  const at = info && !ledger.startedUnborn(info.root, SESSION) ? ledger.sessionHead(info.root, SESSION) || info.head : null;
  const loaded = info ? oracle.declaredRules(info.root, at) : rulesMod.loadRules(cwd);
  return new Set(!loaded || loaded.present === false || loaded.errors.length ? [] : loaded.rules.paths.map((p) => p.glob));
}

// The recommended option as the one-line listings print it: its label, or its token when the label carries a flag.
function recommendedToken(q) {
  const label = ledger.labelOf(q.options, q.recommendation);
  if (!label || !FLAG.test(label)) return label;   // a plain label reads best
  const labels = ledger.optionLabels(q.options);
  return answerToken(labels, labels.indexOf(label));
}

// `<option>` is a placeholder a line prints when it has no label to offer: given as an answer, typed
// or carried by an `accept`ed recommendation, it answers nothing (as `allow <glob>` grants nothing).
// One reading of answer and label alike, the ledger's, with the spacing around a comma left out
// (tokenizing moves it). A lone `<…>` with only punctuation, quotes or spaces around it is the
// placeholder unless it, or the whole answer, is one of the question's options exactly.
const canon = (s) => (ledger.optionLabels(s)[0] || '').replace(/\s*,\s*/g, ',');
function isPlaceholder(known, answer) {
  const a = canon(answer);
  const m = /^[^\w<>]*(<[^<>]*>)[^\w<>]*$/.exec(a);
  if (!m) return false;
  const labels = known ? ledger.optionLabels(known.options).map(canon) : [];
  return !labels.includes(a) && !labels.includes(canon(m[1]));
}

const realOr = (p) => { try { return p ? fs.realpathSync(p) : null; } catch (e) { return null; } };

// The repository that holds an absolute path, and the glob relative to its root: asked of git at
// the deepest directory that exists before the first wildcard. Null when no repository holds it.
function ownerOf(abs) {
  const norm = path.normalize(abs);
  const parts = norm.split(path.sep);
  const wild = parts.findIndex((p) => /[*?[{]/.test(p));
  let dir = parts.slice(0, wild < 0 ? parts.length : wild).join(path.sep) || path.sep;
  while (!fs.existsSync(dir)) {
    if (dir === path.dirname(dir)) return null;
    dir = path.dirname(dir);
  }
  if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  const root = realOr(rt.gitToplevel(dir));
  if (!root) return null;
  // what lies past the directory that exists, wildcards included, is kept as typed
  const rel = path.join(path.relative(root, fs.realpathSync(dir)), path.relative(dir, norm));
  // outside the root is a `..` segment, never a name that only begins with two dots (`..cache`)
  if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return { root, glob: rel.split(path.sep).join('/') };
}

// `/devanity allow <glob> [--standing]`: authority, not a choice. A human names what may be edited,
// for the open change (the default, as `decide --path`) or for good (`--standing`, never expiring).
// It is `decide` with a `yes` under an `A-` id, so the one writer of by:'human' stays one.
function allow(args, cwd, sessionId) {
  const { glob: typed, standing } = rt.allowArgs(args);
  if (!typed) return 'DEVANITY ALLOW: usage is `/devanity allow <glob> [--standing]`.';
  // A path written whole names the repository that holds it: the grant goes to that repository's
  // ledger, the one its guard reads. A relative glob counts only where it was typed (G-203).
  if (path.isAbsolute(typed)) {
    const owner = ownerOf(typed);
    if (!owner) {
      return `DEVANITY ALLOW: not recorded: no git repository holds ${rt.clip(typed, 200)}. `
        + 'Name a path inside one, or a glob relative to this one.';
    }
    const flag = standing ? ' --standing' : '';
    const here = realOr(rt.gitToplevel(cwd));
    if (owner.root === here) return allow(`${owner.glob}${flag}`, cwd, sessionId);
    return `${allow(`${owner.glob}${flag}`, owner.root, sessionId)} Recorded in the ledger of ${rt.clip(owner.root, 200)}.`;
  }
  const glob = typed;
  // One id per glob: the ledger folds records by id, so a second glob under an id already taken
  // would replace the first grant's path and revoke it without a word.
  const base = `A-${glob.split('/')[0].replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '-') || 'path'}`;
  const all = ledger.decisions(cwd);
  let id = base;
  for (let k = 2; all.some((d) => d.id === id && d.path !== glob); k++) id = `${base}-${k}`;
  return decide([id, 'yes'], glob, cwd, sessionId, { standing, grant: true });
}

// ---- the launch -------------------------------------------------------------
//
// `/devanity go`: one typed word approves the contract of the open change. The scope it declared
// then, read against the map, is what the human grants: high-risk areas inside it may be written
// and it becomes the write ceiling, for as long as the change is open. The scope is copied into the
// record (`paths`), so a scope the agent declares afterwards grants nothing. A glob that may reach
// a high-risk area without staying inside one map entry is refused: the areas a human grants are
// the ones the map names, never a width the agent chose. It is `decide` under a `GRANT-` id, so
// the one writer of by:'human' stays one.

// Tests at HEAD the scope covers: approved, they are the planned contract change (the oracle's
// frozen-test stop reads the same grant). Null when git cannot say.
function testsInScope(root, rules, globs) {
  const r = spawnSync('git', ['ls-tree', '-r', '--name-only', '-z', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 3000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  return r.stdout.split('\0').filter((f) => f && rulesMod.isTestPath(rules, f) && globs.some((g) => rulesMod.globCovers(g, f)));
}
const few = (xs, n = 8, max = 120) => `${xs.slice(0, n).map((x) => rt.clip(x, max)).join(', ')}${xs.length > n ? `, … (${xs.length - n} more)` : ''}`;

// What `/devanity go` would approve right now: the open change, its declared scope and what that
// scope reaches in the map. Null without an open change.
function launch(cwd) {
  const change = ledger.openContract(cwd);
  if (!change) return null;
  const root = rt.gitToplevel(cwd) || cwd;
  const loaded = rulesMod.loadRules(root);
  const globs = rulesMod.scopeGlobs(change.scope);
  const approved = ledger.approval(cwd, change.id);
  // approved already, and the scope declared now is the one approved: nothing waits
  const settled = Boolean(approved) && globs.every((g) => approved.paths.includes(g));
  return { change, root, loaded, globs, settled, ...rulesMod.footprint(loaded.rules, globs) };
}
// One line for the listings while a change waits for its `go`: only when approving it would grant
// something the default does not (a high-risk area), and only when `go` would not refuse it.
function launchLine(l) {
  if (!l || l.settled || !l.globs.length || l.loaded.errors.length) return '';
  const id = rt.clip(l.change.id, 40);
  if (l.wide.length) return `\`/devanity go\` refuses change ${id} until its scope names each area: ${rt.clip(l.wide[0].glob, 80)} is wider than the high-risk area ${rt.clip(l.wide[0].area, 80)}.`;
  if (!l.areas.length) return '';
  // Every glob and area whole: `go` grants the scope as declared, so nothing it grants is hidden.
  return `\`/devanity go\` approves the scope of change ${id} in one act: ${few(l.globs, Infinity, Infinity)} (high-risk: ${few([...new Set(l.areas.map((a) => a.area))], Infinity, Infinity)}).`;
}

function go(cwd, sessionId) {
  if (!ledger.ledgerDir(cwd)) return 'DEVANITY GO: no ledger here (not a git repository); nothing recorded.';
  const l = launch(cwd);
  if (!l) return 'DEVANITY GO: no open change to approve; nothing recorded. A change declares its contract first (a `devanity-contract:` block naming its scope).';
  const id = rt.clip(l.change.id, 40);
  if (l.loaded.errors.length) return `DEVANITY GO: ${rulesMod.FILE} does not load, so the scope of change ${id} cannot be read against the map; nothing recorded.`;
  if (!l.globs.length) return `DEVANITY GO: change ${id} declares no scope; nothing recorded. Its \`devanity-contract:\` block names the paths it writes, then \`/devanity go\`.`;
  if (l.wide.length) {
    const named = l.wide.slice(0, 5).map((w) => `\`${rt.clip(w.glob, 80)}\` (over ${rt.clip(w.area, 80)})`).join(', ');
    return `DEVANITY GO REFUSED: the scope of change ${id} names ${named}${l.wide.length > 5 ? ', …' : ''}, wider than a high-risk area of the map; nothing recorded. A scope names each high-risk area it writes, as the map entry or a path inside it; the change declares it again, then \`/devanity go\`.`;
  }
  const areas = [...new Set(l.areas.map((a) => a.area))];
  const tests = testsInScope(l.root, l.loaded.rules, l.globs);
  return decide([`GRANT-${l.change.id}`, 'go'], null, cwd, sessionId, {
    grant: true,
    paths: l.globs,
    say: () => [
      `DEVANITY GO: change ${id} approved, by human. Its scope is the write ceiling while it is open: ${few(l.globs, Infinity, Infinity)}. The permission to write ends 24 h after this \`go\` (P-005).`,
      `  high-risk areas it may write: ${areas.length ? few(areas, Infinity, Infinity) : 'none'}`,
      ...(tests ? [`  tests at HEAD it may rewrite${tests.length ? ` (${tests.length})` : ''}: ${tests.length ? few(tests) : 'none'}`] : []),
      '  Outside the scope a human widens it with `/devanity allow <glob>`; `/devanity reset` ends it. It is not authority to merge or deploy.',
    ].join('\n'),
  });
}

// `/devanity accept proposals [<id> ...]`: a person accepts what an agent proposed to the scorecard
// registry: every open proposal in the order they were made, or the ones named in the order typed. A
// registry that cannot be read whole (a file unread, a record not admitted) is never signed against: what it hides could be what is accepted
// over. The agent's own
// command line writes only as the agent; this hook writes as the person who typed the act, named by
// DEVANITY_PRINCIPAL (`human:<id>`) or else by the session the act was typed in.
function acceptProposals(args, cwd, sessionId) {
  const dir = path.join(rt.gitToplevel(cwd) || cwd, '.scorecard');
  if (!fs.existsSync(dir)) return 'DEVANITY ACCEPT: no scorecard registry here (.scorecard); nothing recorded.';
  const { openRegistry } = require('../scorecard/core/registry.mjs');
  const { openProposals } = require('../scorecard/core/read.mjs');
  const reg = openRegistry(dir);
  const s = reg.state();
  const faults = [...s.unreadable, ...s.rejected.map((x) => `${x.record.id}: not admitted: ${x.reason}`)];
  if (faults.length) {
    const more = faults.length > 1 ? `, and ${faults.length - 1} more` : '';
    return `DEVANITY ACCEPT: .scorecard cannot be read whole (${rt.clip(faults[0], 200)}${more}); `
      + 'nothing recorded. `devanity scorecard verify` lists what to repair.';
  }
  const open = new Set(openProposals(s).map((p) => p.id));
  const named = String(args || '').trim().split(/[\s,]+/).filter(Boolean);
  if (String(args || '').trim() && !named.length) return 'DEVANITY ACCEPT: usage is `/devanity accept proposals [<id> …]`; nothing recorded.';
  const ids = named.length ? named : [...open];
  if (!ids.length) return 'DEVANITY ACCEPT: no open proposal in .scorecard; nothing recorded.';
  const principal = /^human:(.+)$/.exec(process.env.DEVANITY_PRINCIPAL || '');
  const by = { kind: 'human', id: principal ? principal[1] : `typed:${sessionId || 'session'}` };
  const done = [];
  const said = [];
  for (const id of ids) {
    if (!open.has(id)) { said.push(`  ${rt.clip(id, 40)} is no open proposal`); continue; }
    try {
      const r = reg.accept(id, by);
      done.push(`${r.kind} ${r.key}`);
    } catch (e) { said.push(`  ${rt.clip(id, 40)} not accepted: ${rt.clip(e.message, 200)}`); }
  }
  const keys = done.length ? `: ${done.slice(0, 10).join(', ')}${done.length > 10 ? ', …' : ''}` : '';
  return [
    `DEVANITY ACCEPT: ${done.length} proposal(s) accepted as human:${by.id} in .scorecard${keys}.`,
    ...said.slice(0, 10),
    ...(said.length > 10 ? [`  … and ${said.length - 10} more not accepted`] : []),
    ...(done.length ? ['The records are files in the working tree: commit them like any change.'] : []),
  ].join('\n');
}

// `/devanity accept [--except <id> <option>, <id> <option>]`: the review batch. Every pending
// provisional decision is answered with the label its recommendation named; the exceptions are
// answered as given (a `no` rejects: the slice is reverted by the agent, the rule is not written).
function accept(args, cwd, sessionId) {
  const text = String(args || '').trim();
  const props = /^proposals?(?:\s+([\s\S]*))?$/i.exec(text);
  if (props) return acceptProposals(props[1], cwd, sessionId);
  if (!ledger.ledgerDir(cwd)) return 'DEVANITY ACCEPT: no ledger here (not a git repository); nothing recorded.';
  const m = /^(?:--except\s+(.*))?$/s.exec(text);
  if (!m) return 'DEVANITY ACCEPT: usage is `/devanity accept [--except <id> <option>, <id> <option>]`.';
  const out = [];
  const excepted = new Set();
  if (m[1]) {
    for (const part of m[1].split(/,\s*(?=[A-Za-z]{1,2}-\S+)/)) {
      const id = part.trim().split(/\s+/)[0];
      if (id) excepted.add(id);
    }
    out.push(decideAll(m[1], cwd, sessionId));
  }
  const all = ledger.pendingDecisions(cwd).filter((d) => d.provisional === true && !excepted.has(d.id));
  // A risk is signed one by one (FASE-B 3.3): the batch answers everything else.
  const risks = all.filter((d) => d.decide_kind === 'acceptance');
  const provisional = all.filter((d) => d.decide_kind !== 'acceptance');
  for (const d of risks) out.push(`DEVANITY ACCEPT: ${rt.clip(d.id, 40)} is a risk acceptance; a human signs it alone with \`/devanity decide ${rt.clip(d.id, 5000)} <option>\`.`);
  for (const d of provisional) {
    // Only a recommendation that names one of the options answers: free text is never cut to a first
    // word (`<recommended`), which could record a template unfilled as the human's answer.
    const label = ledger.labelOf(d.options, d.recommendation);
    out.push(label ? decide([d.id, label], null, cwd, sessionId, {}) : `DEVANITY ACCEPT: ${rt.clip(d.id, 40)} recommends none of its options; answer it with \`/devanity decide ${rt.clip(d.id, 5000)} <option>\`.`);
  }
  if (!all.length && !m[1]) return 'DEVANITY ACCEPT: no provisional decision pending.';
  return out.join('\n');
}

// The answer becomes a principle of its area (the eigen step): the `rule:` the block carried, written
// into the map under the axis's area with `from: [id]`, so the next question on that axis is derived
// instead of asked. Only a valid map with an entry for the area takes it; anything else is said.
function writePrinciple(cwd, known, id, chosen = '') {
  const rule = typeof known.rule === 'string' ? known.rule.trim() : '';
  if (!rule) return '';
  const root = rt.gitToplevel(cwd) || cwd;
  const loaded = rulesMod.loadRules(root);
  if (!loaded.present || loaded.errors.length || !loaded.raw) return ` The rule is recorded in the ledger only: no valid ${rulesMod.FILE} to write it into.`;
  // As before the axis was resolved: the former reading's key, else the key the answer's path reads
  // to; only then the area the axis names read anew, so no rule moves from the key it went to.
  const paths = loaded.raw.paths && typeof loaded.raw.paths === 'object' ? loaded.raw.paths : {};
  const has = (k) => Boolean(k) && Object.prototype.hasOwnProperty.call(paths, k) && Boolean(paths[k]);
  const former = typeof known.axis === 'string' ? known.axis.split(/\s*[×x]\s*/)[0].trim() : '';
  const axisArea = rulesMod.axisArea(known.axis, Object.keys(paths));
  // The path is read against the map's globs only when the former reading names no key, as at the parent.
  const byPath = () => (typeof known.path === 'string' && known.path ? rulesMod.ruleFor(loaded.rules, known.path).glob : null);
  let area = has(former) ? former : byPath();
  if (!has(area)) area = has(axisArea) ? axisArea : null;
  if (!area || !loaded.raw.paths || !loaded.raw.paths[area]) return ` The rule is recorded in the ledger only: the map has no entry for ${rt.clip(axisArea || 'its area', 80)}; add one to codify it.`;
  const entry = loaded.raw.paths[area];
  const inv = Array.isArray(entry.invariants) ? entry.invariants : (entry.invariants === undefined ? (entry.invariants = []) : null);
  if (!inv) return ` The rule is recorded in the ledger only: ${rt.clip(area, 80)} has invariants the loader could not read.`;
  // A trade answered as a ranking extends the area's order of drivers instead of adding a rule beside it.
  const kind = typeof known.decide_kind === 'string' && known.decide_kind ? known.decide_kind : 'rule';
  const ranked = (kind === 'trade' || kind === 'order') ? rulesMod.orderDrivers(rule) : null;
  // The ranking is the recommended answer's: an answer that picked another option says nothing about it.
  if (ranked) {
    const said = String(chosen).trim().toLowerCase();
    const label = String(ledger.labelOf(known.options, known.recommendation) || '').toLowerCase();
    if (!(said && (said === label || said === ranked[0].toLowerCase() || said.startsWith(ranked[0].toLowerCase())))) {
      return ` The rule is recorded in the ledger only: it ranks ${rt.clip(ranked.join(' > '), 120)}, the recommended answer's, and the answer chose ${rt.clip(chosen, 40)}; a decision whose rule ranks it as chosen writes the order.`;
    }
  }
  const order = ranked ? inv.find((v) => v && typeof v === 'object' && v.kind === 'order' && rulesMod.orderDrivers(v.rule)) : null;
  if (order) {
    const merged = rulesMod.mergeOrder(rulesMod.orderDrivers(order.rule), ranked);
    if (merged.cycle) return ` The rule is recorded in the ledger only: it contradicts the order ${order.id} (${rt.clip(order.rule, 120)}).`;
    if (merged.unranked) return ` The rule is recorded in the ledger only: the order ${order.id} does not rank ${rt.clip(merged.unranked[0], 40)} against ${rt.clip(merged.unranked[1], 40)}; a decision that ranks them places it.`;
    const before = { rule: order.rule, from: order.from };
    order.rule = merged.order.join(' > ');
    order.from = [...new Set([...(Array.isArray(order.from) ? order.from : []), id])];
    const undo = () => { order.rule = before.rule; if (before.from === undefined) delete order.from; else order.from = before.from; };
    if (rulesMod.parseRules(JSON.stringify(loaded.raw)).errors.length) { undo(); return ' The rule is recorded in the ledger only: the map would not validate with it.'; }
    try { require('fs').writeFileSync(loaded.file, JSON.stringify(loaded.raw, null, 2) + '\n'); } catch (e) { undo(); return ` The rule is recorded in the ledger only: ${rulesMod.FILE} could not be written.`; }
    return ` The answer extends the order ${order.id} under ${area}: ${rt.clip(order.rule, 200)}; a trade it ranks is derived, not asked. Commit ${rulesMod.FILE}.`;
  }
  const same = inv.find((v) => (v && typeof v === 'object' ? v.rule : v) === rule);
  if (same) return ` The map already holds it${same && typeof same === 'object' ? ` as ${same.id}` : ''}.`;
  let max = 0;
  for (const p of Object.values(loaded.raw.paths)) for (const v of (Array.isArray(p.invariants) ? p.invariants : [])) { const m = v && typeof v === 'object' ? /^P-(\d+)$/.exec(String(v.id)) : null; if (m && Number(m[1]) > max) max = Number(m[1]); }
  const pid = `P-${String(max + 1).padStart(3, '0')}`;
  inv.push({ id: pid, rule, kind: ranked ? 'order' : kind, from: [id] });
  if (rulesMod.parseRules(JSON.stringify(loaded.raw)).errors.length) { inv.pop(); return ' The rule is recorded in the ledger only: the map would not validate with it.'; }
  try { require('fs').writeFileSync(loaded.file, JSON.stringify(loaded.raw, null, 2) + '\n'); } catch (e) { inv.pop(); return ` The rule is recorded in the ledger only: ${rulesMod.FILE} could not be written.`; }
  return ` Written to the map as ${pid} under ${area}: the next question on that axis is derived, not asked. Commit ${rulesMod.FILE}.`;
}
// One answer; the only writer of by:'human' in the plugin (see the note above).
function decide(toks, pathGlob, cwd, sessionId, opts = {}) {
  const [id, ...rest] = toks;
  let chosen = rest.join(' ').replace(/\s+,/g, ',');
  if (!id || !chosen) return 'DEVANITY DECIDE: usage is `/devanity decide <id> <option> [--path <glob>]`, or several: `<id> <option>, <id> <option> [--path <glob>]`.';
  if (!ledger.ledgerDir(cwd)) return 'DEVANITY DECIDE: no ledger here (not a git repository); nothing recorded.';
  const known = ledger.decisions(cwd).find((d) => d.id === id);
  if (isPlaceholder(ledger.decisions(cwd).filter((d) => d.id === id).pop(), chosen)) return `DEVANITY DECIDE: ${rt.clip(id, 200)} = ${rt.clip(chosen, 40)} is the placeholder, not an option; nothing recorded. Type one of its options (\`/devanity pending\` lists them).`;
  // An option answered by its number, as `pending` lists them. A label that is itself that number
  // wins; a number past the last option answers nothing.
  const labels = known && known.status === 'pending' ? ledger.optionLabels(known.options) : [];
  if (/^\d+$/.test(chosen) && labels.length && !ledger.labelOf(known.options, chosen)) {
    if (!labels[Number(chosen) - 1]) {
      const listed = labels.map((l, k) => `${k + 1}. ${rt.clip(l, 40)}`).join(', ');
      return `DEVANITY DECIDE: ${rt.clip(id, 200)} has ${labels.length} options (${listed}); ${rt.clip(chosen, 20)} is none of them; nothing recorded.`;
    }
    chosen = labels[Number(chosen) - 1];
  }
  if (!known && !pathGlob && !opts.paths) {
    const ids = ledger.pendingDecisions(cwd).map((d) => `${rt.clip(d.id, 40)} (${typeof d.path === 'string' && d.path ? rt.clip(d.path, 120) : 'no path'})`);
    return `DEVANITY DECIDE: "${rt.clip(id, 40)}" is not a known decision; a human decision must name what it authorizes. Re-run with \`--path <glob>\`, or pick a pending id: ${ids.length ? ids.join(', ') : 'none pending'}.`;
  }
  // A "no" answers the question and authorizes nothing: recorded as rejected, never as decided.
  const rejected = REJECT.test(chosen.trim().toLowerCase().replace(/[.!?,;:]+$/, '').split(/[\s,;:!?.]+/)[0] || '') || REJECT_PHRASE.test(chosen.trim());
  // A scope approval is given again only by `/devanity go`, which reads the scope declared now: a
  // `yes` under its id would restore a scope nobody is looking at.
  if (known && Array.isArray(known.paths) && !opts.paths && !rejected) {
    return `DEVANITY DECIDE: ${rt.clip(id, 40)} is a scope approval; \`/devanity go\` approves the open change's scope again; nothing recorded.`;
  }
  const record = { id, status: rejected ? 'rejected' : 'decided', by: 'human', chosen, kind: (known && known.kind) || 'human' };
  if (pathGlob) record.path = pathGlob;
  if (opts.paths) record.paths = opts.paths;   // `/devanity go`: the scope as approved
  // A permission, not an answer: typed as `allow`, or as a path under an id nobody asked.
  if (opts.grant || (!known && pathGlob)) record.act = 'grant';
  if (opts.standing && pathGlob && !rejected) record.standing = true;
  // Records fold field by field: without this, a later word on a standing grant (a plain `allow`,
  // a refusal then a grant, the older `decide --path` naming another path) would stay standing,
  // wider than what the human just typed.
  else if (known && known.standing === true) record.standing = false;   // never expires; only a typed `allow --standing` sets it
  // The answer as typed stays in `chosen`; `option` is the offered label it names, when it names
  // exactly one, so `stats` can score the recommendation against it (A0.2).
  // Records fold field by field: an answer that names none clears an earlier answer's label, or that
  // label would be scored for this one.
  const option = !rejected && known ? ledger.labelOf(known.options, chosen) : null;
  if (option) record.option = option;
  else if (known && known.option) record.option = null;
  // Scope: the decision serves the open change (and lives as long as it is open), else it expires
  // after ledger.DECISION_TTL_MS; it never authorizes every later session.
  const change = ledger.openContract(cwd);
  record.contract = record.standing ? null : (change ? change.id : null);   // null, not absent: the ledger merges field by field
  if (!ledger.append(cwd, 'decisions', record, sessionId)) return `DEVANITY ${opts.paths ? 'GO' : 'DECIDE'}: the ledger could not be written; nothing recorded.`;
  // An answered question is state of the repository (FASE-C, C4): one record in the tree, by axis
  // and rule, so a fresh clone reads it. A permission and a risk acceptance are not: one authorizes
  // and the other expires, and both stay in the ledger. The record states; it authorizes nothing.
  const answers = known && !record.act && !opts.paths && known.act !== 'grant' && typeof known.question === 'string';
  if (answers && known.decide_kind !== 'acceptance') {
    state.write(rt.gitToplevel(cwd) || cwd, 'decided', {
      axis: known.axis, rule: known.rule, chosen: rt.clip(chosen, 200), status: record.status, decided: new Date().toISOString(),
      id: rt.clip(id, 40), question: rt.clip(known.question, 300),
    }, sessionId);
  }
  if (opts.say) return opts.say();
  const scope = pathGlob || (known && known.path) || null;
  if (rejected) return `DEVANITY DECISION REJECTED: ${id} = ${chosen}, by human. ${scope ? `Guarded edits under ${scope} stay blocked.` : 'It authorizes no edit.'}${known && known.provisional === true ? ' Revert the provisional slice it names.' : ''}`;
  // A risk acceptance expires and nothing stands in for it (FASE-B 3.3): never a principle of the map.
  const principle = !known ? '' : known.decide_kind === 'acceptance'
    ? ' A risk acceptance is recorded in the ledger only, never written to the map: it lasts as its rule says, and no later case derives from it.'
    : writePrinciple(cwd, known.path || !pathGlob ? known : { ...known, path: pathGlob }, id, chosen);   // the path this answer names reads as the earlier one would
  if (!scope) return `DEVANITY DECISION RECORDED: ${id} = ${chosen}, by human. It records the answer and authorizes no edit; \`/devanity allow <glob>\` authorizes edits.${principle}`;
  const lasts = record.standing ? 'until a human revokes it (standing)' : change ? `while change ${change.id} is open, and never past ${Math.round(ledger.DECISION_TTL_MS / 3600000)} h` : `for ${Math.round(ledger.DECISION_TTL_MS / 3600000)} h`;
  return `DEVANITY DECISION RECORDED: ${id} = ${chosen}, path ${scope}, by human. Guarded edits under that path are allowed ${lasts}.${principle}`;
}

// ---- the situation (FASE-B 3.1) ---------------------------------------------
//
// What the router reads, computed here so the model collects nothing: what is owed (with the line to
// type), the open change and its phase, work not reviewed, the map. `next:` names the first rung of
// the route that holds; the procedure stays the router's (modes/lead.md). Read-only.
function dirtyFiles(root) {
  const status = (args) => spawnSync('git', ['status', '--porcelain=v1', '-z', ...args], { cwd: root, encoding: 'utf8', timeout: 3000 });
  const r = status(['--untracked-files=normal', '--', '.', `:(exclude)${state.DIR}`]);
  if (r.status !== 0) return null;
  // The state's records one by one: a record a hook wrote, as it wrote it, is no unreviewed work.
  const s = status(['--untracked-files=all', '--', state.DIR]);
  const events = ledger.read(root, 'events');
  const records = s.status === 0 ? s.stdout.split('\0').filter((x) => x.length > 3 && !state.isOwn(root, x.slice(3), events)).length : 0;
  return r.stdout.split('\0').filter((x) => x.length > 3).length + records;
}
// Commits ahead of the upstream with no proof recorded at HEAD (§3.1 rung 3, beside a dirty tree).
function aheadUnproven(root) {
  const up = spawnSync('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd: root, encoding: 'utf8', timeout: 3000 });
  if (up.status !== 0) return null;
  const n = Number(spawnSync('git', ['rev-list', '--count', '@{upstream}..HEAD'], { cwd: root, encoding: 'utf8', timeout: 3000 }).stdout.trim()) || 0;
  if (!n) return null;
  const proven = new Set(ledger.read(root, 'proofs').map((p) => p && p.head));
  // A proof stands through commits that hold only records a hook wrote (C4): no work to review.
  const list = spawnSync('git', ['rev-list', `--max-count=${OWN_COMMITS_MAX + 1}`, '@{upstream}..HEAD'], { cwd: root, encoding: 'utf8', timeout: 3000 });
  const commits = String(list.stdout || '').split('\n').filter(Boolean);
  const events = ledger.read(root, 'events');
  for (const c of commits) {
    if (proven.has(c)) return null;
    if (!ownOnly(root, c, events)) break;
  }
  return { n, upstream: up.stdout.trim() };
}
const OWN_COMMITS_MAX = 20;   // record-only commits a proof stands through, the proven one aside
function ownOnly(root, commit, events) {
  const args = ['diff-tree', '--no-commit-id', '--name-status', '-r', '-z', '--no-renames', commit];
  const d = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 3000 });
  if (d.status !== 0) return false;
  const parts = d.stdout.split('\0').filter(Boolean);
  if (!parts.length) return false;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [st, rel] = [parts[i], parts[i + 1]];
    if ((st !== 'A' && st !== 'M') || !state.isState(rel)) return false;
    const blob = spawnSync('git', ['show', `${commit}:${rel}`], { cwd: root, encoding: 'utf8', timeout: 3000, maxBuffer: 1 << 16 });
    if (blob.status !== 0 || !state.wroteAs(rel, blob.stdout, events)) return false;
  }
  return true;
}
// What is owed, one line each with the line to type: the situation and `status` read the same.
function owedNow(cwd) {
  const { questions, areas } = ledger.owed(cwd, rulesMod.globToRegExp);
  const owedLines = [];
  for (const q of questions.slice(0, 5)) {
    const label = recommendedToken(q) || '<option>';
    owedLines.push(`- owed: ${rt.clip(q.id, 40)}${q.provisional === true ? ' [provisional]' : ''}${typeof q.question === 'string' ? ` (${rt.clip(q.question, 100)})` : ''} → \`/devanity decide ${rt.clip(q.id, 5000)} ${label}\``);   // the id in the command whole: the line must answer it
  }
  if (questions.length > 5) owedLines.push(`- owed: … ${questions.length - 5} more (\`/devanity pending\`)`);
  // Every answer a human owes, in one message: `decide` takes several, comma-separated. A risk
  // acceptance stays out: it is signed alone (FASE-B 3.3).
  // An id is never clipped here (the line must answer it); one with no label to offer is named beside
  // the line, never put in it as a placeholder a human could type as an answer.
  const answerable = questions.filter((q) => q.decide_kind !== 'acceptance');
  const batch = answerable.map((q) => [rt.clip(q.id, 5000), recommendedToken(q)]).filter(([, label]) => label);
  const unlabeled = answerable.filter((q) => !recommendedToken(q)).map((q) => rt.clip(q.id, 5000));
  const oneLine = batch.length > 1 ? `\`/devanity decide ${batch.map(([id, label]) => `${id} ${label}`).join(', ')}\`` : null;
  if (oneLine) owedLines.push(`- all at once, each with its recommendation: ${oneLine}${unlabeled.length ? ` (on their own, no option to recommend: ${unlabeled.join(', ')})` : ''}`);
  const declared = areas.length ? mapGlobs(cwd) : new Set();
  for (const a of areas.slice(0, 5)) {
    const line = allowLine(a.area, declared);
    const how = line ? ` → \`${line}\`` : ' (its path reads as more than a path: type `/devanity allow <glob>` with the glob you mean)';
    owedLines.push(`- permission asked: ${rt.clip(a.area, 80)}${how}`);
  }
  const l = launch(cwd);
  const waiting = launchLine(l);
  if (waiting) owedLines.push(`- launch: ${waiting}`);
  return { questions, areas, owedLines, l, waiting, oneLine, declared };
}
// The sensor's line (FASE-C, C2): what the working tree opens since the upstream, read from Balance
// when its compare is built. Stated, never blocking: the Stop oracle is where it is owed. Its time
// is a part of this hook's own deadline, never all of it.
const SENSOR_TIMEOUT_MS = 2000;
function sensorLine(cwd, root, rules) {
  const base = spawnSync('git', ['merge-base', 'HEAD', '@{upstream}'], { cwd: root, encoding: 'utf8', timeout: 1000 });
  const from = base.status === 0 && base.stdout.trim() ? base.stdout.trim() : 'HEAD';
  const read = sensor.surface(root, from, process.env, SENSOR_TIMEOUT_MS);
  if (read.sensor === 'none') return '- sensor: none';
  if (read.sensor === 'unavailable') {
    ledger.append(cwd, 'events', { kind: 'sensor_error', why: rt.clip(read.why, 200) }, null);
    return '- sensor: unavailable (Balance did not answer; nothing is held for it)';
  }
  const opened = rules ? sensor.outsideHighRisk(rules, read.added) : read.added;
  const listed = (items, show) => `${items.slice(0, 5).map(show).join(', ')}${items.length > 5 ? `, … ${items.length - 5} more` : ''}`;
  const said = [
    opened.length ? `new surface: ${listed(opened, sensor.describe)} (owes a probe and a review)` : null,
    !read.events ? 'change of structure: unavailable' : null,
    read.events && read.events.length ? `change of structure: ${listed(read.events, sensor.describeEvent)} (experimental; owes nothing)` : null,
  ].filter(Boolean);
  return `- sensor: balance; ${said.length ? said.join('; ') : 'no new surface'}`;
}
function situation(cwd, goal) {
  if (!ledger.ledgerDir(cwd)) return 'DEVANITY SITUATION: no ledger here (not a git repository); nothing is tracked. The router collects the state itself.';
  const root = rt.gitToplevel(cwd) || cwd;
  const loaded = rulesMod.loadRules(root);
  const { questions, areas, owedLines, l, waiting, oneLine } = owedNow(cwd);
  const lines = [...owedLines];
  const c = l && l.change;
  if (c) lines.push(`- open change: ${rt.clip(c.id, 40)} in ${rt.clip(c.phase, 20)}${c.intent ? ` (${rt.clip(c.intent, 100)})` : ''}`);
  const dirty = dirtyFiles(root);
  if (dirty) lines.push(`- unreviewed: ${dirty} changed file(s) in the working tree`);
  // git did not answer: the router is told, and collects that part itself (FASE-B §11).
  const unknown = dirty === null;
  if (unknown) {
    lines.push('- unreviewed: state unavailable (git did not answer); collect `git status` yourself');
    ledger.append(cwd, 'events', { kind: 'situation_partial', missing: 'git status' }, null);
  }
  const ahead = aheadUnproven(root);
  if (ahead) lines.push(`- unreviewed: ${ahead.n} commit(s) ahead of ${rt.clip(ahead.upstream, 60)} with no proof`);
  lines.push(sensorLine(cwd, root, loaded.present && !loaded.errors.length ? loaded.rules : null));
  // What the tree holds as settled (FASE-C, C4): read from `.devanity/`, so a clone with no ledger
  // knows it. A goal that names a closed finding's Key is told so, with the commit that brought it.
  const closed = state.read(root, 'closed');
  const answered = state.read(root, 'decided');
  const held = `${closed.length} closed finding(s), ${answered.length} answered decision(s)`;
  if (closed.length || answered.length) lines.push(`- on record: ${held} (\`${state.DIR}/\`)`);
  // The whole Key, never a part of a longer one: nothing that could continue it on either side.
  // A Key ends where text stops it: whitespace, a quote or the end, after any sentence punctuation.
  const esc = (k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const carries = (text, key) => new RegExp(`(?:^|(?<=[\\s\`'"]))${esc(key)}(?=[.,;:!?]*(?:[\\s\`'"]|$))`).test(text);
  const named = goal ? closed.filter((f) => carries(goal, f.key)).slice(0, 3) : [];
  for (const f of named) {
    const at = state.commitOf(root, f.file);
    lines.push(`- closed: ${f.key} (${at === state.SHALLOW ? at : at ? `commit ${at}` : 'not committed yet'})`);
  }
  if (!loaded.present) lines.push('- map: no devanity.rules.json → `/devanity init` drafts one');
  else if (loaded.errors.length) lines.push(`- map: devanity.rules.json does not load (${rt.clip(loaded.errors[0], 120)})`);
  const provisional = questions.filter((q) => q.provisional === true).length;
  let next;
  if (owedLines.length) next = `owed first: ${provisional && provisional === questions.length && !areas.length && !waiting ? '`/devanity accept` answers them all with their recommendation' : (oneLine ? `answer them in one message: ${oneLine}` : 'answer or grant the lines above')}${provisional && provisional !== questions.length ? '; `/devanity accept` answers the provisional ones' : ''}`;
  else if (c) next = `resume ${rt.clip(c.id, 40)} at ${rt.clip(c.phase, 20)}`;
  else if (unknown) next = 'state unavailable: collect `git status` and the commits ahead of the base, then take the first rung that holds';
  // A goal that fixes findings a review named goes on: the dirty diff is what that review judged.
  else if (named.length) {
    const keys = named.map((f) => f.key).join(', ');
    next = `the goal names a finding already closed (${keys}): nothing to fix unless it came back; a new diagnostic that finds it again reopens it`;
  }
  else if (goal && FIX_GOAL.test(goal)) next = `goal: ${rt.clip(goal, 200)} (the findings' fix: \`modes/improve.md\`)`;
  else if (dirty || ahead) next = `review the unreviewed work (\`/devanity review\`)${goal ? `; the goal waits for it: ${rt.clip(goal, 200)}` : ''}`;
  else if (goal) next = `goal: ${rt.clip(goal, 200)}`;
  else next = 'ask the goal';
  return ['DEVANITY SITUATION (computed by the hook; the router picks the procedure):', ...lines, `next: ${next}`].join('\n');
}
function withSituation(head, cwd, goal) {
  if (rt.readState() === 'off') return head;
  let body;
  try { body = situation(cwd, goal); } catch (e) {
    ledger.append(cwd, 'events', { kind: 'situation_error', ...rt.errorTrace(e) }, null);
    body = 'DEVANITY SITUATION: unavailable; the router collects the state itself.';
  }
  return head ? `${head}\n${body}` : body;
}

// A `go` that cannot be read records nothing, says so and leaves a trace: silence would read as approval.
function launchAct(cwd, sessionId) {
  try { return go(cwd, sessionId); } catch (e) {
    ledger.append(cwd, 'events', { kind: 'go_error', ...rt.errorTrace(e) }, sessionId);
    return 'DEVANITY GO: the open change could not be read; nothing recorded. Type `/devanity go` again.';
  }
}

// ---- open change --------------------------------------------------

// `/devanity reset`: every open contract (unclosed, declared within 24 h) is marked ABANDONED with
// reason `reset` (only this handler writes that reason, and only a typed whole message reaches it).
// Expired ones are already out of the way and stay counted as expired in `stats`.
function reset(cwd, sessionId) {
  if (!ledger.ledgerDir(cwd)) return 'DEVANITY RESET: no ledger here (not a git repository); nothing to reset.';
  const open = ledger.openContracts(cwd);
  let n = 0;
  for (const c of open) if (ledger.append(cwd, 'contracts', { id: c.id, phase: 'ABANDONED', reason: 'reset' }, sessionId)) n++;
  const ids = open.slice(0, n).map((c) => `${c.id} (${c.phase})`);
  return `DEVANITY RESET: ${n} open change(s) marked abandoned${ids.length ? `: ${ids.join(', ')}` : ''}.`;
}

// `/devanity help`: the lines a human types, answered here so it costs no reading of the skill.
const HELP = [
  'DEVANITY HELP: the commands a human types, each as a whole message.',
  '  /devanity <goal>            route a goal: plan, build, prove',
  '  /devanity go                approve the open change\'s scope: it may write there until it closes, 24 h at most',
  '  /devanity decide <id> <n>   answer a question with option n (or its label); several: `G-1 1, G-2 2`',
  '  /devanity accept            answer every provisional question with its recommendation',
  '  /devanity accept proposals  accept the scorecard proposals (or the ids named) as yours',
  '  /devanity allow <glob>      let edits under a path through (`--standing`: for good)',
  '  /devanity pending           the questions and permissions waiting, with their options',
  '  /devanity status            the open change, what is owed, and what devanity caught here',
  '  /devanity reset             abandon the open change',
  '  /devanity off | on          turn the rules off or on',
  'Modes the skill runs: /devanity plan | review | audit | architect | debt | init.',
  'Show these lines to the user as they are.',
].join('\n');

// What devanity did in this repository, from the ledger: the part of its work nobody otherwise sees.
function receipt(cwd) {
  const s = ledger.stats(cwd);
  if (!s) return '';
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const caught = s.proofs.false_ready; const held = s.events.blocked; const answers = s.acts.decide;
  // the oracle's own verdicts, never a claim it could not measure
  const since = Date.now() - s.window_days * 86400000;
  const measured = (p) => p && p.measured === true && /^VERIFIED\b/i.test(String(p.status || ''));
  const proven = ledger.read(cwd, 'proofs').filter((p) => measured(p) && (!p.ts || Date.parse(p.ts) >= since)).length;
  // the friction rigor cost: a path held and later allowed by a human, and the targets the guard could not read
  const recent = ledger.read(cwd, 'events').filter((e) => !e.ts || Date.parse(e.ts) >= since);
  const grants = ledger.read(cwd, 'decisions').filter((d) => d.status === 'decided' && d.by === 'human' && ledger.isGrant(d) && typeof d.ts === 'string');
  const covers = (d, rel) => [d.path, ...(Array.isArray(d.paths) ? d.paths : [])].some((g) => typeof g === 'string' && g && rulesMod.globToRegExp(g).test(rel));
  const lifted = new Set(recent.filter((e) => e.kind === 'blocked' && typeof e.path === 'string' && typeof e.ts === 'string'
    && grants.some((d) => d.ts > e.ts && covers(d, e.path))).map((e) => e.path)).size;
  const unread = recent.filter((e) => e.kind === 'unresolved_write').reduce((sum, e) => sum + (Number.isInteger(e.count) && e.count > 0 ? e.count : 0), 0);
  if (!caught && !held && !answers && !proven && !unread) return '';
  const parts = [
    n(caught, '"ready" the check did not back', '"ready" claims the check did not back'),
    `${n(held, 'write held', 'writes held')} for a human`,
    n(lifted, 'hold a human then allowed', 'holds a human then allowed'),
    n(unread, 'write target the guard could not read', 'write targets the guard could not read'),
    n(answers, 'answer recorded', 'answers recorded'),
    n(proven, 'proof measured VERIFIED', 'proofs measured VERIFIED'),
  ];
  return `\nreceipt (last ${s.window_days} days): ${parts.join(' · ')}.`;
}

// `/devanity status`: read-only; state, the open change, the pending queue size.
function status(cwd) {
  const state = rt.readState();
  if (!ledger.ledgerDir(cwd)) return `DEVANITY STATUS: state ${state}; no ledger here (not a git repository).`;
  const c = ledger.openContract(cwd);
  const change = c ? `${c.id} in ${c.phase}${c.intent ? ` (${String(c.intent).replace(/\s+/g, ' ').trim()})` : ''}` : 'none';
  const { questions, areas, owedLines, l } = owedNow(cwd);
  const scope = l && l.settled ? `\nChange ${rt.clip(c.id, 40)}: scope approved (\`/devanity go\`), the write ceiling while it is open.` : '';
  const head = `DEVANITY STATUS: state ${state}; open change: ${change}; pending decisions: ${questions.length}; permissions asked: ${areas.length}.`;
  return `${head}${owedLines.length ? `\n${owedLines.join('\n')}` : ''}${scope}${receipt(cwd)}`;
}

// `--band`: the same reading as JSON, for the band (hooks/band/register.tsx). Each option carries the
// line that answers it: the band only fills the prompt box, and the human sends it. Read-only.
function band(cwd) {
  const empty = { state: rt.readState(), change: null, owed: [], areas: [], go: false };
  if (empty.state === 'off' || !ledger.ledgerDir(cwd)) return empty;
  const { questions, areas, l, waiting, declared } = owedNow(cwd);
  const c = l && l.change;
  return {
    ...empty,
    change: c ? { id: rt.clip(c.id, 40), phase: rt.clip(c.phase, 20) } : null,
    owed: questions.slice(0, 5).map((q) => {
      const recommended = ledger.labelOf(q.options, q.recommendation);
      return {
        id: rt.clip(q.id, 200),
        question: rt.clip(typeof q.question === 'string' ? q.question : '', 120),
        options: ledger.optionLabels(q.options).map((label, k, all) => ({
          n: k + 1,
          label: rt.clip(label, 40),
          recommended: label === recommended,
          line: answerToken(all, k) === null ? null : `/devanity decide ${rt.clip(q.id, 200)} ${answerToken(all, k)}`,
        })).filter((o) => o.line).slice(0, 6),   // the token is read against every option, as `decide` reads them
      };
    }),
    areas: areas.map((a) => ({ area: rt.clip(a.area, 80), line: allowLine(a.area, declared) })).filter((a) => a.line).slice(0, 5),
    go: Boolean(waiting),
  };
}

// The view for a caller: never a throw, and a failure is traced (an empty view must not hide one).
function bandView(cwd, sid) {
  SESSION = typeof sid === 'string' && sid ? sid : null;
  try { return band(cwd); } catch (e) {
    try { ledger.append(cwd, 'events', { kind: 'band_error', ...rt.errorTrace(e) }, null); } catch (_) { /* best effort */ }
    return { state: rt.readState(), change: null, owed: [], areas: [], go: false };
  }
}

// A prompt nobody typed (G-202): the host's envelope around a task report, a message from another
// session or a webhook, or a text the agent scheduled through a tool the guard saw (its hash).
const ENVELOPE = /^<(?:task-notification|cross-session-message|webhook-payload|child-session-event|wake)[\s>]/;
function injectedBy(cwd, raw) {
  if (ENVELOPE.test(raw)) return 'host';
  try { return ledger.scheduledBy(cwd, raw) ? 'agent' : null; } catch (e) { return null; }
}

// Every human prompt is one attention event (A0.1): its type, its size and the change it lands in;
// an injected one is `injected_turn` with its source and never counts as attention (G-202).
// The text itself never enters the ledger. Best effort, like every ledger write.
function recordTurn(cwd, raw, type, sessionId, decisionId, act, actPath, source) {
  try {
    const c = ledger.openContract(cwd);
    const rec = { kind: source ? 'injected_turn' : 'human_turn', type, chars: raw.length, contract: c ? c.id : null, phase: c ? c.phase : null };
    if (source) rec.source = source;
    if (decisionId) rec.decision = decisionId;
    if (act) rec.act = act;            // decide · accept · allow · go: what `stats` counts per change
    if (actPath) rec.path = actPath;   // the glob a permission names, never the prompt's text
    ledger.append(cwd, 'events', rec, sessionId);
  } catch (e) { /* measurement never costs the command it measures */ }
}

function main() {
  rt.readStdinJson((payload) => {
    let out = '';
    try {
      SESSION = typeof payload.session_id === 'string' && payload.session_id ? payload.session_id : null;
      const raw = String(payload.prompt || '').trim();
      const cwd = payload.cwd && String(payload.cwd).trim() ? String(payload.cwd) : process.cwd();
      // A message that begins with an act is that act: its first line; the rest is a note to the
      // agent. A message that only quotes an act after other text never is.
      const head = raw.split(/\r?\n/, 1)[0].trim();
      const d = DECIDE.exec(head);
      const a = ACCEPT.exec(head);
      const w = ALLOW.exec(head);
      const intent = intentOf(raw) || (intentOf(head) === 'go' ? 'go' : null);
      const act = d ? 'decide' : a ? 'accept' : w ? 'allow' : intent === 'go' ? 'go' : null;
      const actPath = w ? (String(w[1] || '').trim().split(/\s+/).find((t) => t && !t.startsWith('--')) || null) : null;
      // the act is its first line, so that line alone is also matched against what the agent scheduled
      const source = raw ? injectedBy(cwd, raw) || (head !== raw ? injectedBy(cwd, head) : null) : null;
      if (raw) recordTurn(cwd, raw, d || a ? 'decide' : raw.startsWith('/') ? 'command' : 'message', payload.session_id, d ? String(d[1] || '').trim().split(/\s+/)[0] : null, act, actPath, source);
      // G-201: an authority act only counts when a person typed it; one the agent scheduled records nothing.
      if (act && source) {
        const by = source === 'agent' ? 'agent scheduled' : 'host injected';
        out = `devanity: \`${act}\` not recorded: this prompt was not typed by a person (it matches a text the ${by}). `
          + 'An authority act only counts when a person types it as a whole message.';
      }
      else if (d) out = decideAll(d[1], cwd, payload.session_id);
      else if (a) out = accept(a[1], cwd, payload.session_id);
      else if (w) out = allow(w[1], cwd, payload.session_id);
      else if (intent === 'go') out = launchAct(cwd, payload.session_id);
      else if (intent === 'pending') out = pendingList(cwd);
      else if (intent === 'reset') out = reset(cwd, payload.session_id);
      else if (intent === 'status') out = status(cwd);
      else if (intent === 'help') out = HELP;
      else if (intent === 'report') out = withSituation(respond(intent), cwd, null);
      else if (goalOf(raw)) out = withSituation('', cwd, goalOf(raw));
      else out = respond(intent);
    } catch (e) {
      out = '';
      try { ledger.append(payload.cwd || process.cwd(), 'events', { kind: 'mode_error', ...rt.errorTrace(e) }, payload.session_id || null); } catch (_) { /* the trace is best effort */ }
    }
    rt.emit('UserPromptSubmit', out);
  });
}

// What `/devanity go` would approve, read by the session-start queue too (one computation).
module.exports = { launch, launchLine, bandView };

if (require.main === module) {
  try {
    if (process.argv[2] === '--band') {
      process.stdout.write(JSON.stringify(bandView(process.cwd(), process.argv[3])), () => rt.exitSoon(0));
    } else main();
  } catch (e) {
    rt.exitSoon(0);
  }
}
