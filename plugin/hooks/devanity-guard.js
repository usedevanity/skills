#!/usr/bin/env node
'use strict';
// devanity — PreToolUse guard for Edit, Write, MultiEdit,
// NotebookEdit and Bash.
//
//   (a) a file tool on a `high-risk` path with no human decision covering it in the ledger → block
//   (b) a Bash command that writes into such a path (redirect, tee, sed -i, mv, cp, rm, git
//       checkout --, git restore, truncate, dd of=, install; git apply, git am and patch on every path
//       their diff names) → same rule; read over what the shell
//       runs (rules.shellCommands), still a heuristic: a floor. The Stop judges the session's diff,
//       CI the PR's; a target it cannot name exactly is traced as `unresolved_write`
//   (c) a Bash command that needs more authority than the session holds → block
//   (o) a high-risk path whose map entry, as committed at the session's start, says `"write": "oracle"` → allow,
//       and record the write: the Stop hook measures the entry's check in the same turn
//   (w) a write is judged by the map and the ledger of the repository that owns the file, whichever
//       repository the session opened in (G-203): a permission counts in the repository it was typed in
//   (q) a scheduling tool (cron, wakeup, reminder, remote task, a message to another session) whose
//       text carries `decide`, `accept`, `allow` or `go` → block, enforcing or not, in git or not
//       (G-201): an authority act only counts when a person types it. Any other scheduled text
//       leaves its sha256 (`scheduled_prompt`), so the mode hook knows the turn it comes back as
//
// Blocking form (Claude Code hooks reference, checked 2026-09-24 against 2.1.281): exit 2 blocks
// the call and stderr is shown to the model; a JSON `permissionDecision: "deny"` on stdout carries
// the same reason in structured form. Both are emitted: exit 2 blocks whether or not the JSON is
// parsed, and the JSON reason is what the host prefers when it is. A block is never silent.
//
// Enforcement: blocks only when the repository declares valid rules (or
// DEVANITY_GUARDS=on); otherwise the guard evaluates, records `would_block` and allows.
// DEVANITY_GUARDS=off or <config dir>/devanity/config.json {"guards": false} turns blocking off.
// Fail open by design: no payload, no git, invalid rules → allow and record what can be recorded.
//
// No self-grant path: nothing in this file writes a decision with by:'human'.
// The only writer of by:'human' in the whole plugin is the `/devanity decide` handler in
// hooks/devanity-mode.js (UserPromptSubmit), which `/devanity allow` goes through. That event is trusted because its `prompt` is the
// text the human typed into the terminal, except where the host injects one: a scheduled task, an
// agent's report, a message from another session (G-201, G-202). The agent's own way into that
// queue is a scheduling tool, held by (q); the mode hook refuses an act whose text one of them
// scheduled, and records a turn the host wrapped in its envelope as `injected_turn`. Env vars the agent could read (DEVANITY_AUTHORITY,
// DEVANITY_GUARDS) belong to the host process, not to the agent's Bash, and even so they can
// never raise an autonomous session past `commit` nor unblock a high-risk path. The rules file
// and the ledger itself are protected built-ins (see PROTECTED) so a tool call cannot rewrite them.

const path = require('path');
const fs = require('fs');
const rt = require('./devanity-runtime');
const rules = require('./devanity-rules');
const ledger = require('./devanity-ledger');
const oracle = require('./devanity-oracle');
const { spawnSync } = require('child_process');

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// (q) The tools that put text in a queue a UserPromptSubmit later reads (hooks.json wires the same set).
const SCHEDULERS = /^(?:CronCreate|ScheduleWakeup|RemoteTrigger|SendMessage|mcp__.+__(?:send_later|create_trigger|update_trigger|fire_trigger|send_message))$/;
// Broader than the mode hook's whole-message commands on purpose: a `/loop` wrapping one, a line
// inside a longer text, the plain word form.
// A command that starts another claude session: its prompt is the agent's text, as a scheduled one is (G-201).
// A command that is itself a claude launch: its prompt is the agent's text. A word as the shell reads
// it: quotes ('…', "…", $"…") removed, escapes and $'…' decoded, up to an unquoted blank or operator.
function readWord(c, i) {
  let w = '';
  const ansi = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
  while (i < c.length && !/[ \t\n;&|<>()]/.test(c[i])) {
    const ch = c[i];
    const group = /^(?:\$\(|\$\{|\$\[|`)/.exec(c.slice(i));
    if (group) { const e = groupEnd(c, i); if (e < 0) return null; w += c.slice(i, e); i = e; continue; }
    if (ch === '\\') { w += c[i + 1] === '\n' ? '' : (c[i + 1] || ''); i += 2; continue; }
    if (ch === "'") { const j = c.indexOf("'", i + 1); if (j < 0) return null; w += c.slice(i + 1, j); i = j + 1; continue; }
    if (ch === '"' || (ch === '$' && c[i + 1] === '"')) {
      i += ch === '"' ? 1 : 2;
      while (i < c.length && c[i] !== '"') {
        if (c[i] === '\\' && /["\\$\x60\n]/.test(c[i + 1] || '')) { w += c[i + 1] === '\n' ? '' : c[i + 1]; i += 2; continue; }
        if (/^(?:\$\(|\$\{|\$\[|`)/.test(c.slice(i, i + 2))) { const e = groupEnd(c, i); if (e < 0) return null; w += c.slice(i, e); i = e; continue; }
        w += c[i++];
      }
      if (i >= c.length) return null;
      i++;
      continue;
    }
    if (ch === '$' && c[i + 1] === "'") {
      i += 2;
      while (i < c.length && c[i] !== "'") {
        if (c[i] !== '\\') { w += c[i++]; continue; }
        const m = /^\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|(.))/s.exec(c.slice(i));
        if (!m) { i++; continue; }
        const code = m[1] || m[2] || m[3];
        w += code ? String.fromCodePoint(parseInt(code, 16)) : m[4] ? String.fromCharCode(parseInt(m[4], 8)) : (ansi[m[5]] !== undefined ? ansi[m[5]] : m[5]);
        i += m[0].length;
      }
      i++;
      continue;
    }
    w += ch;
    i++;
  }
  return { w, i };
}
const GROUP_NEST_MAX = 200;
// Where a substitution or group opened at i closes ($( ), $(( )), ${ }, $[ ], backticks, <( ), ( )):
// one scanner for every level, quotes ('…', "…", $'…') and nested groups followed; -1 when it never closes.
function groupEnd(c, i, nest = 0) {
  if (nest > GROUP_NEST_MAX) return -1;   // deeper than any command a person writes: not read
  const tick = c[i] === '`';
  const open = tick ? '`' : /[$<>]/.test(c[i]) ? c[i + 1] : c[i];
  const close = tick ? '`' : open === '{' ? '}' : open === '[' ? ']' : ')';
  let j = tick || c[i] === open ? i + 1 : i + 2;
  while (j < c.length) {
    const ch = c[j];
    if (ch === close) return j + 1;
    if (ch === '\\') { j += 2; continue; }
    if (ch === '$' && c[j + 1] === "'") {
      j += 2;
      while (j < c.length && c[j] !== "'") j += c[j] === '\\' ? 2 : 1;
      if (j >= c.length) return -1;
      j++;
      continue;
    }
    if (ch === "'" && !tick) { const e = c.indexOf("'", j + 1); if (e < 0) return -1; j = e + 1; continue; }
    if (ch === '"' && !tick) {
      j++;
      while (j < c.length && c[j] !== '"') {
        if (c[j] === '\\') j += 2;
        else if (/^(?:\$[({[]|`)/.test(c.slice(j, j + 2))) { const e = groupEnd(c, j, nest + 1); if (e < 0) return -1; j = e; } else j++;
      }
      if (j >= c.length) return -1;
      j++;
      continue;
    }
    if (/^(?:\$[({[]|[<>]\()/.test(c.slice(j, j + 2)) || (ch === '`' && !tick) || ch === '(' || (ch === '{' && close === '}')) {
      const e = groupEnd(c, j, nest + 1);
      if (e < 0) return -1;
      j = e;
      continue;
    }
    j++;
  }
  return -1;
}
// The command name: the first word after leading comments, line continuations, assignments (X=1,
// a[0]=1, X=(a b), X=$(…)) and redirects (2>/dev/null, >|, {fd}>, < <(…)).
function commandName(c) {
  let i = 0;
  for (;;) {
    while (i < c.length && (/[ \t\n]/.test(c[i]) || (c[i] === '\\' && c[i + 1] === '\n'))) i += c[i] === '\\' ? 2 : 1;
    if (i >= c.length) return null;
    if (c[i] === '#') { const e = c.indexOf('\n', i); if (e < 0) return null; i = e + 1; continue; }
    const redirect = /^(?:\d+|\{\w+\})?(?:&>>?|>\||>>?&?|<<<|<<-?|<&|<>|<|>)/.exec(c.slice(i));
    if (redirect) {
      i += redirect[0].length;
      while (i < c.length && /[ \t]/.test(c[i])) i++;
      if ((c[i] === '<' || c[i] === '>') && c[i + 1] === '(') { const e = groupEnd(c, i); if (e < 0) return null; i = e; continue; }
      const t = readWord(c, i);
      if (!t || t.i === i) return null;
      i = t.i;
      continue;
    }
    const assign = /^[A-Za-z_]\w*(?:\[(?:'[^']*'|"[^"]*"|[^\]'"])*\])?\+?=/.exec(c.slice(i));
    if (assign) {
      i += assign[0].length;
      if (c[i] === '(') { const e = groupEnd(c, i); if (e < 0) return null; i = e; continue; }
      const v = readWord(c, i);
      if (!v) return null;
      i = v.i;
      continue;
    }
    const r = readWord(c, i);
    return r ? r.w : null;
  }
}
// A command whose name the reader cannot read is held when claude appears in it as a word: unread
// is never let through as a launch (a command bash cannot parse either is refused with it).
const claudeFirst = (c) => {
  const w = commandName(c);
  if (w === null) return /(?:^|[^\w.-])claude(?:[^\w.-]|$)/.test(c);
  return path.posix.basename(w) === 'claude';
};
const AUTHORITY_TEXT = /(?:^|[^\w-])\/?(?:devanity:)?devanity\s+(?:decide|accept|allow|go)(?![\w-])/i;
const PROTECTED = rules.PROTECTED;   // no rules file can demote them, no approved scope reaches them
// What lifts a block here is permission, not a choice: the message names the one command that grants
// it and offers nothing to pick.
const ALLOW_HINT = '/devanity allow';
const GO_HINT = '/devanity go';
// The command names a path only when typing it grants exactly that path. A name the command cannot
// carry as typed (a first or last word `--standing`, which is the flag; a line break) is never put
// in it: copied, it would grant something else.
const allowCmd = (target) => (rt.allowArgs(target).glob === target && !/[\r\n\u2028\u2029]/.test(target)
  ? `${ALLOW_HINT} ${target}`
  : `${ALLOW_HINT} <glob> (one that covers it: this name cannot be typed as is)`);

// The authority this session holds. An autonomous session never exceeds `commit`, whatever the
// env says.
function sessionAuthority(loaded, env) {
  const autonomous = rt.isAutonomous(env);
  const fromEnv = String(env.DEVANITY_AUTHORITY || '').trim().toLowerCase();
  let have;
  if (rules.AUTHORITIES.includes(fromEnv)) have = fromEnv;
  else if (autonomous) have = loaded.rules.autonomy.authority;
  else have = loaded.rules.defaults.authority;
  if (autonomous && !rules.AUTONOMY_AUTHORITIES.includes(have)) have = rules.AUTONOMY_AUTHORITIES[rules.AUTONOMY_AUTHORITIES.length - 1];
  return { have, autonomous, source: rules.AUTHORITIES.includes(fromEnv) ? 'DEVANITY_AUTHORITY' : (autonomous ? 'devanity.rules.json#autonomy.authority' : 'devanity.rules.json#defaults.authority') };
}

function ruleWithProtected(loaded, rel) {
  for (const p of PROTECTED) if (p.re.test(rel)) return { tier: 'high-risk', authority: loaded.rules.defaults.authority, glob: p.glob, builtin: true };
  return rules.ruleFor(loaded.rules, rel);
}

// A path as the filesystem will resolve it: the deepest existing ancestor through realpath, the rest
// appended. A link inside the tree (or a worktree outside it) never hides where a write lands.
function realish(abs, hops = 0) {
  // Component by component, as the kernel walks it: a link is followed where it appears, even when
  // what it points at does not exist yet (a dangling link is where a write would create the file),
  // and a `..` climbs from where the walk has landed, never from the name (`l/..` after a link `l`
  // is the link target's parent). The missing rest is appended as named. `abs` must be absolute and
  // unnormalized: path.resolve or path.join would cancel `l/..` before the link is seen.
  const parts = String(abs).split(path.sep).filter(Boolean);
  let cur = path.parse(String(abs)).root || path.sep;
  for (let k = 0; k < parts.length; k++) {
    if (parts[k] === '.') continue;
    if (parts[k] === '..') { cur = path.dirname(cur); continue; }
    const next = path.join(cur, parts[k]);
    let st;
    try { st = fs.lstatSync(next); } catch (e) { return path.join(next, ...parts.slice(k + 1)); }
    if (st.isSymbolicLink()) {
      if (hops > 40) return path.join(next, ...parts.slice(k + 1));   // a loop: the write fails at the filesystem
      let to;
      try { to = fs.readlinkSync(next); } catch (e) { return path.join(next, ...parts.slice(k + 1)); }
      return realish([path.isAbsolute(to) ? to : cur + path.sep + to, ...parts.slice(k + 1)].join(path.sep), hops + 1);
    }
    cur = next;
  }
  return cur;
}

// A file that is the ledger or the rules file under another name (a hard link): same device, same inode.
function sameFileAsProtected(resolved, protectedFiles) {
  let st;
  try { st = fs.statSync(resolved); } catch (e) { return false; }
  if (st.nlink < 2) return false;
  return protectedFiles.some((f) => { try { const p = fs.statSync(f); return p.ino === st.ino && p.dev === st.dev; } catch (e) { return false; } });
}

// (w) A file with another name may be any checkout's ledger or map, which a session cannot see from
// here (a hard link made outside every checkout). Its other names cannot be found, so it is judged by
// what it holds: one that reads as a ledger (a JSON record on its first line) or a map (a JSON
// object) is refused, whatever repository it is in; any other hard-linked file is written as before.
function multiLinked(resolved) {
  let st;
  try { st = fs.statSync(resolved); } catch (e) { return false; }
  if (!st.isFile() || st.nlink < 2) return false;
  let head = '';
  try {
    const fd = fs.openSync(resolved, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, 65536));
      head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    } finally { fs.closeSync(fd); }
  } catch (e) { return false; }   // unreadable: its content is not known to be a record, written as before
  // a devanity record: a ledger line (session_id), a map (version with paths or defaults), a decided record (rule)
  const record = (text) => {
    let v;
    try { v = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { return false; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    return 'session_id' in v || 'rule' in v || ('version' in v && ('paths' in v || 'defaults' in v));
  };
  return record(head.split('\n').find((l) => l.trim()) || '') || record(head);
}
const linkMessage = (tool, shown, via) => `devanity: blocked ${tool} on ${shown}${via ? ` (via: ${clip(via)})` : ''}: the file has another name (a hard link), `
  + 'which may be a ledger or a map the guard cannot see from here.\n  Next step: write to a copy of the file instead.';

// The ledger id of a permission request the guard queues: D-<first segment without extension>.
function suggestId(rel) {
  const seg = rel.split('/')[0].replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '-') || 'path';
  return `D-${seg}`;
}

// ---- Bash write detection (heuristic; a floor) ----------------------------

const WRITERS = new Set(['tee', 'mv', 'cp', 'rm', 'truncate', 'install', 'dd', 'sed', 'git', 'ln']);

function looksLikePath(tok) {
  if (!tok || tok.startsWith('-') || /^[a-z]+:\/\//i.test(tok) || tok === '/dev/null') return false;
  return tok.includes('/') || /\.[A-Za-z0-9]+$/.test(tok);
}

// Repository-relative paths a command may write to, over each simple command the shell runs
// (rules.shellCommands: a heredoc body or a quoted argument is data, a later line or `$( )` runs):
// redirect targets always count; for writer commands, every path-like argument counts (sed only
// with -i; git only for checkout -- / restore; dd only of=; cp, install and mv their destination, and
// mv its sources).
// Each comes with `certain`: whether the guard can name the file it lands on (G-031). An expansion
// (`$S/x`, `~/x`, a glob) or any path after a `cd`/`pushd`/`popd` in the same command is not certain,
// unless the command is linear (below) and the guard followed it there.
const MOVES = new Set(['cd', 'pushd', 'popd']);
const UNRESOLVED = /[$`*?[]|^~/;
// A linear command: simple commands joined by `&&` alone, so each runs in this shell, in order, and only
// if the one before succeeded. No subshell, group, compound, `!`, substitution, pipe, `;`, background,
// newline, backslash or `$` in single quotes: none of the text holds what the parser flattens. In one,
// a literal `cd`/`pushd` (`/abs`, `.`, `..`, `./x`; a bare name is CDPATH's) and a standalone `X=v` or
// `export X=v` with a plain value are known; `$X`/`${X}` expand from them. Builtins that set variables
// or run other text forget all; a target that still holds an expansion stays unresolved (G-032).
// deferred: a function the user's shell defines over `cd`, or an IFS from its environment, is not seen;
// a literal path through a link this same command creates is judged where it reads, as before. Revisit
// if a session's shell is known to redefine either.
const FORGETS = new Set(['read', 'printf', 'declare', 'typeset', 'local', 'readonly', 'unset', 'mapfile', 'readarray', 'getopts',
  'let', 'set', 'shift', 'wait', 'shopt', 'export']);
const LEAVES = new Set(['source', '.', 'builtin', 'enable', 'popd', 'eval']);   // may also change the directory
const PLAIN = /^[^$`*?[\s~]+$/;
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const EXPAND = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
const isLinear = (command, parsed) => !parsed.dynamic && !parsed.remote.length && !/'[^']*\$/.test(command)
  && !/[(){}`;|&\n\\!#]/.test(command.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, '').replace(/&&|\d*>&\d*-?|&>>?/g, ''))
  && parsed.commands.every((c, k) => k === 0 || c.op === '&&');
// The protected files by name: the map and the ledger's. The ledger lives in .git, outside every diff the
// Stop reads: an unresolved target whose last name is one of them blocks, ceiling or not.
// An unresolved target still meets the ceiling (G-032 = a): only an exact reading (a linear command,
// below) lifts a block.
const PROTECTED_NAMES = new Set([rules.FILE, ...ledger.KINDS.map((k) => `${k}.jsonl`)]);
// The state in the tree (devanity-state.js), wherever a word names it: as a path segment, or in a
// brace list (`{.devanity,.}`) the shell expands.
// `.devanity` as a whole segment, or as a whole element of a brace list (`{a,.devanity}/x`).
const STATE_BRACE = /\{(?:[^{}]*,)?\.devanity(?=[,}/])[^{}]*\}/;
const STATE_PATH = { test: (w) => /(^|\/)\.devanity(\/|$)/.test(w) || STATE_BRACE.test(w) };
const MOVES_INTO = /^(cd|pushd)$/;
const WHOLE = /\/\.$/;   // `dir/.`: a directory replaced whole, with all it holds (cp -T, a `src/.` copied)
const lastName = (target) => String(target).replace(/\/+$/, '').split('/').pop();
function writtenPaths(command, cwd) {
  const out = new Map();
  const put = (t, certain) => { if (!out.has(t) || !out.get(t)) out.set(t, certain); };
  // shell the reader does not model (a named coprocess, a `-v` test that evaluates a subscript) around a git or patch: unread
  const unmodeled = /(?:^|[\s;&|(])coproc\s|(?:^|[\s;&|(])(?:test|\[\[?)\s+-v\s/.test(command);
  if (unmodeled && /(?:^|[^\w.-])(?:git|patch)(?:[^\w.-]|$)/.test(command)) put('<diff: in a construct the reader does not model>', false);
  const parsed = rules.shellCommands(command);
  if (!isLinear(command, parsed)) {
    let moved = false;
    parsed.commands.forEach((c, k) => {
      for (const t of commandWrites(c)) put(t, !moved && !UNRESOLVED.test(t));
      for (const w of diffWrites(parsed.commands, k, moved ? null : cwd)) put(w.path, w.certain);
      if (MOVES.has(path.posix.basename(String((c.words[c.at] || {}).value || '')))) moved = true;
    });
    return [...out].map(([p, certain]) => ({ path: p, certain }));
  }
  const vars = new Map();
  let here = cwd; let moved = false; let split = true;   // here: null once the directory is unknown
  const expand = (t) => String(t).replace(EXPAND, (m, a, b) => (split && vars.has(a || b) ? vars.get(a || b) : m));
  const learn = (word) => {
    const [, name, value] = ASSIGN.exec(word) || [];
    if (name === 'IFS') split = false;   // words split otherwise from here on: no expansion is known again
    else if (name && PLAIN.test(value)) vars.set(name, value);
    else if (name) vars.delete(name);
  };
  for (const [k, c] of parsed.commands.entries()) {
    const v = c.words.map((x) => x.value);
    for (const w of diffWrites(parsed.commands, k, moved ? here : cwd)) put(w.path, w.certain);
    for (const t of commandWrites(c)) {
      const e = expand(t);
      if (UNRESOLVED.test(e)) put(t, false);
      else if (path.isAbsolute(e)) put(e, true);
      else if (!moved) put(e, true);
      else if (here) put(`${here}${path.sep}${e}`, true);   // unnormalized: realish walks a `..` from where a link lands
      else put(t, false);
    }
    const name = v[c.at];
    if (c.at >= v.length) v.forEach(learn);
    else if (name === 'export' && v.slice(c.at + 1).every((a) => ASSIGN.test(a))) v.slice(c.at + 1).forEach(learn);
    else if (name === 'cd' || name === 'pushd') {
      const to = v.length === c.at + 2 ? expand(v[c.at + 1]) : '';
      moved = true;
      if (!here || !/^(?:\/|\.\.?(?:\/|$))/.test(to) || UNRESOLVED.test(to)) here = null;
      else here = path.resolve(here, to);   // bash's cd is logical: `..` returns through the link it came by; writes resolve links later
    } else if (LEAVES.has(name)) { here = null; moved = true; vars.clear(); }
    else if (FORGETS.has(name)) vars.clear();
  }
  return [...out].map(([p, certain]) => ({ path: p, certain }));
}
function commandWrites(c) {
  const out = new Set();
  c.writes.forEach((t) => out.add(t));
  const toks = c.words.map((w) => w.value);
  const k = c.at;
  const cmd = toks[k];
  // A directory made in the state's place is a write there (a directory at a record's path stops the
  // record); elsewhere `mkdir` writes no file and stays outside the guard.
  if (cmd === 'mkdir') { toks.slice(k + 1).filter((a) => !a.startsWith('-') && STATE_PATH.test(a)).forEach((a) => out.add(a)); return out; }
  if (!WRITERS.has(cmd)) return out;
  const args = toks.slice(k + 1);
  if (cmd === 'sed') {
    if (!args.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a))) return out;
    // The script (`s/a/b/`) contains slashes: skip it. It follows -e/--expression, or is the
    // first non-flag argument when neither -e nor -f is given.
    const files = [];
    let scriptSeen = args.some((a) => /^-[a-zA-Z]*[ef]|^--(expression|file)/.test(a));
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (/^-[a-zA-Z]*[ef]$|^--(expression|file)$/.test(a)) { j++; continue; }
      if (a.startsWith('-')) continue;
      if (!scriptSeen) { scriptSeen = true; continue; }
      files.push(a);
    }
    files.filter(looksLikePath).forEach((a) => out.add(a));
  } else if (cmd === 'git') {
    const sub = args[0];
    if (sub === 'checkout') { const d = args.indexOf('--'); if (d >= 0) args.slice(d + 1).filter(looksLikePath).forEach((a) => out.add(a)); }
    else if (sub === 'restore') args.slice(1).filter((a) => looksLikePath(a) && !a.startsWith('--source')).forEach((a) => out.add(a));
  } else if (cmd === 'cp' || cmd === 'install' || cmd === 'mv') {
    // the destination is written, and mv also removes its sources. A destination may be a
    // directory, named with or without its `/`: each source by its name in it.
    const { sources, dest, whole } = rules.copyTargets(args);
    if (cmd === 'mv') sources.filter(looksLikePath).forEach((a) => out.add(a));
    // -T: the destination itself is replaced, a directory with all it holds (`dest/.`, see WHOLE)
    if (dest && whole) out.add(`${dest.replace(/\/+$/, '')}/.`);
    else if (dest) {
      if (looksLikePath(dest)) out.add(dest);
      const into = (src) => (path.posix.basename(src) === '.' ? `${dest.replace(/\/+$/, '')}/.` : path.posix.join(dest, path.posix.basename(src)));
      if (args.some((a) => a === '-t' || a.startsWith('--target-directory')) || sources.length > 1 || !/\.[A-Za-z0-9]+$/.test(dest)) sources.forEach((src) => out.add(into(src)));
    }
  } else if (cmd === 'ln') {
    // A link to a guarded path is write access to it: the link and what it points at are both
    // judged. A symbolic target is relative to the link's directory (to here with -r); joined
    // unnormalized, so checkPath walks a `..` from where a link in it lands. One source and no
    // -t leaves the destination ambiguous (a directory, or the link's name): both are judged.
    const { sources, dest, whole } = rules.copyTargets(args);
    const flags = args.filter((a) => /^-[a-zA-Z]+$/.test(a)).join('');
    const symbolic = /s/.test(flags) || args.includes('--symbolic');
    const relative = /r/.test(flags) || args.includes('--relative');
    const intoDir = !whole && (args.some((a) => a === '-t' || a.startsWith('--target-directory')) || sources.length > 1 || (dest || '').endsWith('/'));
    if (dest) out.add(dest);
    for (const src of sources) {
      if (dest && intoDir) out.add(`${dest.replace(/\/+$/, '')}/${path.posix.basename(src)}`);
      if (!symbolic || relative || path.posix.isAbsolute(src) || !dest) { out.add(src); continue; }
      const dirs = intoDir ? [dest] : [path.posix.dirname(dest), dest];
      dirs.forEach((dir) => out.add(`${dir.replace(/\/+$/, '')}/${src}`));
    }
  } else if (cmd === 'dd') {
    args.filter((a) => a.startsWith('of=')).forEach((a) => out.add(a.slice(3)));
  } else {
    args.filter(looksLikePath).forEach((a) => out.add(a));
  }
  return out;
}

// ---- a diff applied (git apply, git am, patch) ----------------------------------------------------
// A command that applies a diff writes every path the diff names: each is a write there, judged as an
// Edit on it is. The diff is read where the command reads it (an operand, -i, `<`, a heredoc or
// here-string, `cat f |`, a `cat > f <<EOF` earlier in the command); one it cannot read, or whose
// directory it cannot follow, is an unresolved write (`<diff: …>`). A program that writes files
// (`node x.js`, `python x.py`) is not read: the Stop judges its diff.
const DIFF_MAX = 8 << 20;
const APPLY = {
  // git apply's and git am's options, valued ones first: an abbreviation resolves as git resolves it, and one not here is doubt
  git: { short: 'pC', flags: 'RvqzN3skuicmnS', long: [['directory', 1], ['include', 1], ['exclude', 1], ['whitespace', 1], ['build-fake-ancestor', 1],
    ['patch-format', 1], ['resolvemsg', 1], ['empty', 1], ['quoted-cr', 1], ['show-current-patch', 0], ['check', 0], ['stat', 0], ['numstat', 0],
    ['summary', 0], ['apply', 0], ['add', 0], ['index', 0], ['cached', 0], ['intent-to-add', 0], ['3way', 0], ['reverse', 0], ['reject', 0],
    ['unidiff-zero', 0], ['allow-empty', 0], ['recount', 0], ['inaccurate-eof', 0], ['ignore-space-change', 0], ['ignore-whitespace', 0],
    ['verbose', 0], ['quiet', 0], ['unsafe-paths', 0], ['allow-overlap', 0], ['signoff', 0], ['keep', 0], ['keep-non-patch', 0], ['keep-cr', 0],
    ['scissors', 0], ['message-id', 0], ['utf8', 0], ['rerere-autoupdate', 0], ['interactive', 0], ['committer-date-is-author-date', 0],
    ['ignore-date', 0], ['skip', 0], ['gpg-sign', 0], ['continue', 0], ['resolved', 0], ['abort', 0], ['quit', 0], ['retry', 0],
    ['no-verify', 0], ['help', 0]] },
  patch: { short: 'pdioDFrBVYzgx', flags: 'bcefElnNRstTuvZ', long: [['debug', 1], ['read-only', 1], ['merge', 0], ['backup', 0], ['backup-if-mismatch', 0],
    ['no-backup-if-mismatch', 0], ['batch', 0], ['binary', 0], ['context', 0], ['ed', 0], ['follow-symlinks', 0], ['force', 0], ['forward', 0],
    ['ignore-whitespace', 0], ['normal', 0], ['posix', 0], ['quiet', 0], ['silent', 0], ['remove-empty-files', 0], ['reverse', 0], ['set-time', 0],
    ['set-utc', 0], ['unified', 0], ['verbose', 0], ['strip', 1], ['directory', 1], ['input', 1], ['output', 1], ['reject-file', 1], ['ifdef', 1], ['fuzz', 1],
    ['prefix', 1], ['suffix', 1], ['basename-prefix', 1], ['version', 0], ['help', 0], ['version-control', 1], ['get', 1],
    ['quoting-style', 1], ['reject-format', 1], ['dry-run', 0]] },
};
// Options as getopt reads them: short clusters (`-Np1`), a value attached or next, long names by any
// unique prefix (`--dir=x`), operands after `--`.
function readOpts(args, short, long, flags = null) {
  const opts = []; const operands = [];
  const named = (given) => {
    const n = long.find(([l]) => l === given) || long.find(([l]) => l.startsWith(given));
    if (n) return n;
    const no = /^no-(.+)$/.exec(given);   // `--no-X` of a known flag
    const m = no && (long.find(([l]) => l === no[1]) || long.find(([l]) => l.startsWith(no[1])));
    return m ? [`no-${m[0]}`, 0] : [given, 0, true];
  };
  let unknown = false;   // an option the table does not hold: whether it takes a value is not known
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--') { operands.push(...args.slice(j + 1)); break; }
    if (a === '-' || !a.startsWith('-')) { operands.push(a); continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const [l, valued, odd] = named(a.slice(2, eq > 0 ? eq : undefined));
      if (odd) unknown = true;
      opts.push([`--${l}`, eq > 0 ? a.slice(eq + 1) : valued ? args[++j] : true]);
      continue;
    }
    for (let x = 1; x < a.length; x++) {
      if (!short.includes(a[x])) { if (flags !== null && !flags.includes(a[x])) unknown = true; opts.push([`-${a[x]}`, true]); continue; }
      opts.push([`-${a[x]}`, x + 1 < a.length ? a.slice(x + 1) : args[++j]]);
      break;
    }
  }
  const last = (...names) => { for (let k = opts.length - 1; k >= 0; k--) if (names.includes(opts[k][0])) return opts[k][1]; return undefined; };
  return { has: (...names) => opts.some(([o]) => names.includes(o)), all: opts.map(([o]) => o), last, operands, unknown };
}
// A name as git quotes it ("a/x\tb", octal bytes); null when the quoting does not close.
function unquote(raw) {
  if (raw.length > 4 * PATH_MAX + 2) return null;   // longer than any name a write can take: not read
  if (!raw.startsWith('"')) return raw.split('\t')[0].replace(/^ +/, '');   // patch skips the blanks before a name
  const bytes = []; const esc = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  for (let j = 1; j < raw.length; j++) {
    if (raw[j] === '"') return Buffer.from(bytes).toString('utf8');
    if (raw[j] !== '\\') { bytes.push(...Buffer.from(raw[j])); continue; }
    const oct = /^[0-7]{3}/.exec(raw.slice(j + 1));
    if (oct) { bytes.push(parseInt(oct[0], 8)); j += 3; } else { j++; bytes.push(esc[raw[j]] || (raw[j] || '').charCodeAt(0)); }
  }
  return null;
}
// `diff --git A B`: both names when they can be told apart (quoted, or equal past their first segment).
function gitHeaderNames(rest) {
  if (rest.length > 2 * PATH_MAX + 8) return [];   // no name past PATH_MAX is written; its --- and +++ lines still name it
  if (rest.startsWith('"')) { const a = unquote(rest); const e = rest.indexOf('" ', 1); return a === null || e < 0 ? [] : [a, unquote(rest.slice(e + 2))]; }
  for (let s = rest.indexOf(' '); s > 0; s = rest.indexOf(' ', s + 1)) {
    const a = rest.slice(0, s); const b = rest.slice(s + 1);
    if (a === b || a.slice(a.indexOf('/')) === b.slice(b.indexOf('/'))) return [a, b];
  }
  return [];
}
// The paths a unified diff names, read as `git apply` and `patch` read it: file headers (`--- `, `+++ `,
// `diff --git`, a rename or copy), never a hunk's lines, counted from its `@@` header; a line no hunk
// holds ends the hunk early and is read as a header. `strip` drops leading segments (Infinity: the
// base name, `patch` with no -p); `prefix` is git's --directory. ok: false on a context diff, no
// header at all, or a name the strip leaves empty.
const EXTENDED = /^(?:--- |(?:rename|copy) (?:from|to) |index |old mode |new mode |deleted file mode |new file mode |(?:dis)?similarity index |diff --git )/;
const KNOWN = /^(?:diff |index |--- |\+\+\+ |old mode |new mode |deleted file mode |new file mode |(?:dis)?similarity index |(?:rename|copy) (?:from|to) )/;
function diffNames(text, strip, prefix, strict = false) {
  inBudget();
  const names = new Set(); let ok = true; let found = false; let git = false;
  let current = null; let link = false;   // the file the hunks below change, and whether git makes it a link
  const indents = new Set();   // git reads only unindented headers, patch any: one indent across them, or not read
  let unnamed = false;   // the section under a header the guard could not split, until a line of it names its files
  const lines = text.split('\n');
  const add = (raw, p) => {
    const name = unquote(raw.replace(/\r$/, ''));
    if (name === null) { ok = false; return; }
    // an unquoted name with a blank and no TAB after it: git may read what follows the blank as a timestamp and drop it
    if (!raw.startsWith('"') && !raw.includes('\t') && /\s/.test(name)) { ok = false; return; }
    if (name === '/dev/null') return;
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(name)) { ok = false; return; }   // git and patch cut a name at a NUL or control byte
    if (name.length > PATH_MAX) { ok = false; return; }   // longer than any path the system takes: never walked
    if (strict && /\s/.test(name)) { ok = false; return; }   // patch may cut a name at a blank
    found = true;
    const parts = (strict ? name.replace(/\/{2,}/g, '/') : name).split('/');   // patch folds a run of slashes into one; git does not
    const kept = (p === Infinity ? parts.slice(-1) : parts.slice(p)).join('/');
    if (!kept) { ok = false; return; }
    names.add(prefix ? `${prefix.replace(/\/+$/, '')}/${kept}` : kept);
    return kept;
  };
  for (let j = 0; j < lines.length; j++) {
    if (j % 4096 === 0) inBudget();
    // patch reads an indented diff (a mail quoted it): a header is read past its blanks, a hunk past the indent of its `@@`
    const indent = /^[ \t]*/.exec(lines[j])[0];
    const l = lines[j].slice(indent.length).replace(/\r$/, '');
    if (/^(?:@@ |diff --git |--- |\+\+\+ )/.test(l)) indents.add(indent);
    // under a header the guard could not split, git keeps reading the section only through its extended header lines: any
    // other line (a hunk, a binary patch, a blank, text) closes it with the header's names, which the guard does not know
    if (unnamed && !EXTENDED.test(l)) ok = false;
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
    if (hunk) {
      let old = hunk[1] === undefined ? 1 : Number(hunk[1]); let neu = hunk[2] === undefined ? 1 : Number(hunk[2]);
      const body = (t) => (t.startsWith(indent) ? t.slice(indent.length) : t);
      while ((old > 0 || neu > 0) && j + 1 < lines.length && /^(?:[ +\-\\]|\r?$)/.test(body(lines[j + 1]))) {
        const t = body(lines[++j]); const h = t[0];
        // a link a diff creates (mode 120000) is a write where it points, as `ln -s` is judged: relative to the link's directory
        const to = t.slice(1);
        if (link && current && (h === '+' || h === '-') && to) names.add(path.posix.isAbsolute(to) ? to : path.posix.join(path.posix.dirname(current), to));
        if (h === '-') old--; else if (h === '+') neu--; else if (h !== '\\') { old--; neu--; }
      }
      continue;
    }
    if (/^\*{3} \S/.test(l)) ok = false;   // a context diff: not read here
    // patch also reads `Index:`, normal and context hunks and more: a line outside a hunk it is not certain of is not read
    if (strict && l && !KNOWN.test(l)) ok = false;
    let m;
    if (/^(?:new file |new |deleted file |old )?mode 120000$/.test(l)) link = true;   // a reversed diff creates a deleted link
    if (/^(?:--- |\+\+\+ |(?:rename|copy) (?:from|to) )/.test(l)) unnamed = false;
    if ((m = /^(?:---|\+\+\+) (.+)$/.exec(l))) {
      const k = add(m[1], strip);
      if (k && (l.startsWith('+') || !current)) current = prefix ? `${prefix.replace(/\/+$/, '')}/${k}` : k;   // a deleted file: its --- name
    }
    else if ((m = /^(?:rename|copy) (?:from|to) (.+)$/.exec(l))) { add(m[1], strip); add(m[1], Math.max(strip - 1, 0)); }   // git strips one less
    else if ((m = /^diff --git (.+)$/.exec(l))) {
      git = true; link = false; current = null;
      const both = gitHeaderNames(m[1]);
      // a header whose halves the guard cannot tell apart (a TAB, one half quoted, -p past the first segment) is read only
      // when its own section names the files (---/+++, rename, copy): otherwise git and patch write by the header's names
      if (unnamed) ok = false;
      unnamed = !both.length;
      if (strict && unnamed) ok = false;   // patch takes the names from the header itself, rename lines or not
      both.forEach((n) => add(n, strip));
    }
  }
  return { ok: ok && !unnamed && found && indents.size <= 1, git, paths: [...names] };
}
// The working tree git applies a diff's names in: the nearest directory holding `.git`, else dir.
// As git finds it: over the real directory (a link in the path is followed, as git's chdir does), the nearest `.git` git
// accepts: a directory holding HEAD, or a regular file that names its git directory. Any other `.git` (empty, a FIFO) git skips.
function treeOf(dir) {
  // a .git git accepts: a directory with HEAD, objects/ and refs/, or a regular file naming its git directory
  const accepts = (dot) => {
    let st;
    try { st = fs.statSync(dot); } catch (e) { return false; }
    if (st.isDirectory()) return ['HEAD', 'objects', 'refs'].every((f) => fs.existsSync(path.join(dot, f)));
    if (!st.isFile() || st.size > 4096) return false;
    try { return /^gitdir:/.test(fs.readFileSync(dot, 'utf8')); } catch (e) { return false; }
  };
  let real = realish(path.isAbsolute(dir) ? dir : path.resolve(dir));
  try { real = fs.realpathSync(real); } catch (e) { /* a path not there yet: as named */ }
  let dev = null;
  try { dev = fs.statSync(real).dev; } catch (e) { /* not there yet */ }
  for (let d = real; ; d = path.dirname(d)) {
    inBudget();
    let here = null;
    try { here = fs.statSync(d); } catch (e) { /* not there yet */ }
    // git stops its search at a filesystem boundary
    if (here && dev !== null && here.dev !== dev) return real;   // past it git finds no repository: it applies where it runs
    if (here && dev === null) dev = here.dev;
    const dot = path.join(d, '.git');
    if (accepts(dot)) {
      // a repository another user owns is refused by git (safe.directory)
      try { if (process.getuid && fs.statSync(dot).uid !== process.getuid()) return real; } catch (e) { return real; }   // refused: as above
      return d;
    }
    if (path.dirname(d) === d) return real;
  }
}
// The text of the diff command k reads from `src` (`-`: its stdin), or null when it cannot be read.
// A path that reaches /proc or /dev through a link anywhere along it: a process's own view, where the guard's is not the shell's.
function throughProc(p, hops = 0) {
  const parts = String(p).split(path.sep).filter(Boolean);
  let cur = path.sep;
  for (let k = 0; k < parts.length; k++) {
    if (/^\/(?:proc|dev)(?:\/|$)/.test(cur)) return true;
    if (parts[k] === '..') { cur = path.dirname(cur); continue; }
    if (parts[k] === '.') continue;
    const next = path.join(cur, parts[k]);
    let st;
    try { st = fs.lstatSync(next); } catch (e) { return false; }
    if (st.isSymbolicLink() && hops < 40) {
      const to = fs.readlinkSync(next);
      return throughProc([path.isAbsolute(to) ? to : path.join(cur, to), ...parts.slice(k + 1)].join(path.sep), hops + 1);
    }
    cur = next;
  }
  return /^\/(?:proc|dev)(?:\/|$)/.test(cur);
}
// Commands that write no file (unless redirected): before an apply, nothing else may have changed what it reads.
const READERS = new Set(['cd', 'pushd', 'popd', 'true', ':', 'test', '[', 'echo', 'printf', 'pwd', 'ls', 'cat', 'grep', 'head', 'tail',
  'wc', 'which', 'type', 'export']);
const GIT_READERS = /^(?:status|diff|log|show|rev-parse|ls-files)$/;
const readsOnly = (w) => {
  if (w.writes.some((t) => t !== '/dev/null')) return false;
  const v = w.words.map((x) => x.value);
  const name = String(v[w.at] || '');   // by name, never a path: `./ls` is a program of the repository
  if (w.at >= v.length) return true;   // assignments alone
  if (name === 'printf' && v.includes('-v')) return false;   // sets a variable
  if (name === 'git') {
    const sub = v.slice(w.at + 1).find((a) => !a.startsWith('-'));
    return GIT_READERS.test(sub || '') && !v.some((a) => a === '-c' || /^--o/.test(a));   // --output= writes a file
  }
  return READERS.has(name);
};
// The text of the diff command k reads from `src` (`-`: its stdin), or null unless the guard is certain of it: the
// operand is read from `dir` (git -C, patch -d), stdin from `shell`, where the shell opens it. Every command before it
// in this one only reads, or is the `cat > f <<'EOF'` that wrote the very file; a name the shell expands is not read.
// What a line holds, read once per line however many applies it has (a rescan per apply is quadratic): whether it
// redefines a name, runs a job in the background, where its first writer is, how many writers it has, where GIT_ is named.
const LINES = new WeakMap();
function lineFacts(cmds) {
  let f = LINES.get(cmds);
  if (f) return f;
  f = { untrusted: false, background: false, writers: [], git: Infinity, patch: Infinity, home: Infinity };
  cmds.forEach((x, j) => {
    if (j % 1024 === 0) inBudget();
    if (x.op === '&') f.background = true;
    if (x.words.some((w) => /^(?:PATH|BASH_ENV|ENV)=|\($|^(?:alias|function|enable|hash)$/.test(w.value))) f.untrusted = true;
    if (f.git === Infinity && x.words.some((w) => /GIT_/.test(w.value))) f.git = j;
    if (f.home === Infinity && x.words.some((w) => /HOME/.test(w.value))) f.home = j;   // set, read, looped, printed into: any form
    // a variable whose name the shell builds (`export "${X}ME=…"`, `read "$N"`, `export $'\x48'OME=…`): which one is not known,
    // so it may be HOME or a GIT_ variable
    const setter = /^(?:export|declare|typeset|readonly|local|read|printf|mapfile|readarray)$/.test(String((x.words[x.at] || {}).value || ''));
    if (setter && x.words.slice(x.at + 1).some((w) => w.quoted || /[$`\\]/.test(w.value))) { f.home = Math.min(f.home, j); f.git = Math.min(f.git, j); }
    // the variables GNU patch reads (a backup suffix, a version-control style): where its backups land is theirs
    if (f.patch === Infinity && x.words.some((w) => /SIMPLE_BACKUP_SUFFIX|VERSION_CONTROL|POSIXLY_CORRECT|QUOTING_STYLE/.test(w.value))) f.patch = j;
    if (!readsOnly(x)) f.writers.push(j);
  });
  LINES.set(cmds, f);
  return f;
}
function diffText(cmds, k, src, dir, shell) {
  inBudget();
  const c = cmds[k];
  const facts = lineFacts(cmds);
  // names the line redefines (PATH, a function, an alias) make no command a known reader
  if (facts.untrusted) return null;
  // a background job or a pipeline runs beside the apply: then nothing else in the line may write
  const beside = facts.background || /^\|/.test(c.op) || /^\|/.test((cmds[k + 1] || {}).op || '');
  if (beside && facts.writers.some((j) => j !== k)) return null;
  // inside a loop or block the apply may run again after a later command rewrote its input: nothing else there may write
  if ((c.grouped || c.compound) && facts.writers.some((j) => j !== k)) return null;
  const firstWriter = facts.writers.length ? facts.writers[0] : Infinity;
  const readFile = (f, base, until = k) => {
    if (!f || UNRESOLVED.test(f) || /[{]/.test(f) || /^[<>]\(/.test(f) || (!path.isAbsolute(f) && !base)) return null;
    if (/^\/(?:proc|dev)\//.test(f) || throughProc(path.isAbsolute(f) ? f : `${base}${path.sep}${f}`)) return null;
    let written = null; let joined;   // computed once per file: a long chain is read in one pass
    // past the first writer, only the one heredoc writer of f may stand before the apply
    if (firstWriter < until && facts.writers.length > 1 && facts.writers[1] < until) return null;   // writers are in order: no scan
    for (let j = firstWriter; j < until; j++) {
      if (j % 1024 === 0) inBudget();
      const w = cmds[j];
      const cat = String((w.words[w.at] || {}).value || '') === 'cat' && w.words.length === w.at + 1 && w.reads.length === 1 && w.reads[0] === '';
      // its text is what is applied only if the apply runs only after it ran and succeeded: every command of the line, from the
      // first to the apply, joined by `&&` (no `||`, branch or group that may skip the writer)
      if (joined === undefined) joined = cmds.slice(1, until + 1).every((x) => x.op === '&&') && cmds.slice(0, until + 1).every((x) => !x.compound);
      if (cat && joined && !w.appends && w.writes.length === 1 && w.writes[0] === f && typeof w.stdin === 'string' && base === shell) written = w.stdin;
      else if (!readsOnly(w)) return null;
    }
    if (written !== null) return written;
    try {
      const at = path.isAbsolute(f) ? f : `${base}${path.sep}${f}`;
      const st = fs.statSync(at);
      return st.isFile() && st.size <= DIFF_MAX ? fs.readFileSync(at, 'utf8') : null;
    } catch (e) { return null; }
  };
  if (src !== '-' && src !== '/dev/stdin') return readFile(src, dir);
  // stdin given twice (a pipe and a redirect, or two redirects: one may be another descriptor) is not read
  const piped = c.op === '|' || c.op === '|&';
  if (c.reads.length > 1 || (piped && c.reads.length)) return null;
  if (piped) {
    const p = cmds[k - 1];
    const v = p ? p.words.map((x) => x.value) : [];
    // one `cat f` alone feeds the pipe: a group or block before the pipe feeds it all its commands' output
    const cat = p && !p.grouped && !p.compound && String(v[p.at] || '') === 'cat' && v.length === p.at + 2 && !p.reads.length && !p.writes.length;
    return cat ? readFile(v[p.at + 1], shell, k - 1) : null;
  }
  const from = c.reads[c.reads.length - 1];
  if (from === undefined) return null;
  if (from.startsWith('&')) return null;   // a descriptor copied (`<&3`): what it holds is not read
  if (from !== '') return readFile(from, shell);
  if (firstWriter < k) return null;   // a heredoc's text is certain; a write before it still may change the tree
  return typeof c.stdin === 'string' && c.stdin.length <= DIFF_MAX ? c.stdin : null;
}
// A mail git am rewrites before applying: a transfer encoding other than 7bit, 8bit or binary, a type other than plain text in
// utf-8 or ascii, a header folded onto the next line. Read line by line on `\n` alone: a `\r` or a line separator inside a
// header line is part of it, as git reads it.
function mailRewrites(text) {
  const lines = text.split('\n');
  for (let j = 0; j < lines.length; j++) {
    const l = lines[j].replace(/\r$/, '');
    const cte = /^content-transfer-encoding:/i.test(l); const ct = /^content-type:/i.test(l);
    if (!cte && !ct) { if (/content-(?:transfer-encoding|type)/i.test(l) && !/^[ +\-]/.test(l)) return true; continue; }
    if (/^[ \t]/.test(lines[j + 1] || '')) return true;
    if (cte && !/^content-transfer-encoding:[ \t]*(?:7bit|8bit|binary)[ \t]*$/i.test(l)) return true;
    if (ct && !/^content-type:[ \t]*text\/plain[ \t]*(?:;[ \t]*charset="?(?:utf-8|us-ascii)"?[ \t]*)?$/i.test(l)) return true;
  }
  return false;
}
const GIT_BUILTINS = new RegExp(`^(?:${[
  'add|am|apply|archive|bisect|blame|branch|bundle|cat-file|checkout|cherry|cherry-pick|clean|clone|commit|config|describe|diff',
  'fetch|for-each-ref|format-patch|fsck|gc|grep|help|init|log|ls-files|ls-remote|ls-tree|merge|merge-base|mv|notes|pull|push',
  'range-diff|rebase|reflog|remote|reset|restore|rev-list|rev-parse|revert|rm|shortlog|show|show-ref|sparse-checkout|stash',
  'status|submodule|switch|symbolic-ref|tag|update-index|version|worktree',
].join('|')})$`);
const RUNNER_WORDS = /^(?:env|timeout|nice|sudo|doas|exec|time|nohup|command|builtin)$/;
// The writes of command k when it applies a diff: [{path, certain}], absolute where certain.
function diffWrites(cmds, k, dir) {
  const c = cmds[k];
  const shell = dir;   // where the shell opens a redirect, whatever directory the command then moves to
  const v = c.words.map((w) => w.value);
  let args = v.slice(c.at + 1);
  let tool = path.posix.basename(String(v[c.at] || ''));
  // a runner (env, timeout, nice, sudo…) whose options the reader may not parse (clusters, abbreviations, -S text): when the
  // command it read is not an apply but one is named among its words, the apply is not followed
  if (!/^(?:git|patch|git-apply|git-am)$/.test(tool) && (c.at > 0 || RUNNER_WORDS.test(tool))) {
    const text = v.map((a) => a.replace(/^-[A-Za-z]*S=?|^--split[\w-]*=?/, '')).join(' ').replace(/\\_/g, ' ');
    const named = /(?:^|[^\w.-])(?:git\b[\s\S]*?\b(?:apply|am)|git-apply|git-am|patch)(?:[^\w.-]|$)/.test(text);
    if (named || (/(?:^|[^\w.-])git(?:[^\w.-]|$)/.test(text) && /\$/.test(text))) {   // `git ${X}` that env -S expands
      return [{ path: '<diff: applied through a runner not read>', certain: false }];
    }
  }
  // a command word the shell builds (`$G`, `$(which git)`, `{git,}`, `pat?h`) may be git or patch: with an applier's words, unread
  const word = String(v[c.at] || '');
  if (/[$`*?[{]/.test(word) && (/git|patch/.test(word)
    || v.slice(c.at + 1).some((a) => /^(?:apply|am)$|\.(?:diff|patch|mbox|eml)$|^-p\d*$|^-i$|^--(?:strip|input)/.test(a)))) {
    return [{ path: '<diff: a command the shell builds>', certain: false }];
  }
  // git's dashed binaries (`git-apply`, `git-am` in its exec path) are the subcommand itself
  const dashed = /^git-(apply|am)$/.exec(tool);
  if (dashed) { tool = 'git'; args = [dashed[1], ...args]; }
  // eval runs its words as a new command line the guard does not read again: an apply among them is not followed
  if (tool === 'eval' && v.slice(c.at + 1).some((a) => /(?:^|\/)(?:git|patch)$/.test(a))) return [{ path: '<diff: applied through eval>', certain: false }];
  let tree = true;   // git: the names land in the working tree, unless it is placed elsewhere
  let bare = false;   // git with no work tree (--bare, core.bare): the names land where it runs, as patch's do
  if (v.slice(0, c.at).some((a) => /^(?:-[CD]|--chdir)/.test(a))) dir = null;   // `env -C d`, `sudo -D d`: a directory not followed
  let inline = false;   // git configured inside the command (-c, --config-env): hooks, 3-way, defaults the guard does not follow
  let sub = null;
  const into = (base, to) => {
    const at = !base || !to || UNRESOLVED.test(to) || /[{]/.test(to) ? null : path.isAbsolute(to) ? to : `${base}${path.sep}${to}`;
    return at && at.length <= PATH_MAX ? at : null;   // deeper than any path the system takes: not followed
  };
  if (tool === 'git') {
    // set before git or exported earlier in the command: a tree placed elsewhere, configuration that may define an alias
    // any GIT_ variable named before git (set, exported, read, printed into): a tree or configuration the guard does not follow
    const configured = lineFacts(cmds).git < k || v.slice(0, c.at).some((a) => /GIT_/.test(a));
    if (configured) tree = false;
    let j = 0;
    for (; j < args.length && args[j].startsWith('-'); j++) {
      if (args[j] === '-C') dir = into(dir, args[++j]);
      else if (args[j] === '-c' || args[j] === '--config-env') { j++; inline = true; }
      else if (/^--config-env=|^-c./.test(args[j])) inline = true;
      else if (/^--(?:git-dir|work-tree|namespace)$/.test(args[j])) { j++; tree = false; }
      else if (args[j] === '--bare') bare = true;   // no work tree: git applies from the directory it runs in
      else if (/^--(?:git-dir|work-tree)=/.test(args[j])) tree = false;
    }
    // a subcommand that is not a builtin may be an alias (git lets none shadow a builtin): it is unread whenever the guard is not
    // certain of the configuration git reads: git configured in the command (any key, any case: an alias, an include), a git
    // directory, work tree or home placed elsewhere, a -C it does not follow, or a repository config that defines an alias or include
    const subword = args[j] || '';
    if (/[$`*?[{]/.test(subword)) return [{ path: '<diff: a git subcommand the shell builds>', certain: false }];
    if (subword !== 'apply' && subword !== 'am' && !GIT_BUILTINS.test(subword)) {
      let cfg = '';
      if (dir) try { cfg = fs.readFileSync(path.join(commonDirOf(treeOf(dir)) || '', 'config'), 'utf8'); } catch (e) { /* no repository config */ }
      const home = v.slice(0, c.at).some((a) => /HOME/.test(a)) || lineFacts(cmds).home <= k;
      const aliased = /\[\s*(?:alias|include)/i.test(cfg);   // a section header anywhere on a line (`[core][alias] ap = apply`)
      if (inline || !tree || !dir || home || aliased) return [{ path: `<diff: git ${subword} may be an alias>`, certain: false }];
    }
    if (args[j] !== 'apply' && args[j] !== 'am') return [];
    if (inline) return [{ path: `<diff: git ${args[j]} configured in the command>`, certain: false }];
    sub = args[j];
    args = args.slice(j + 1);
  } else if (tool !== 'patch') return [];
  const o = readOpts(args, APPLY[tool].short, APPLY[tool].long, APPLY[tool].flags || null);
  // a version, help or the patch in progress shown: nothing applied
  if (o.has('--help', '-h', '--show-current-patch', '--quit') || (tool === 'patch' && o.has('--version', '-v'))) return [];
  // git am resuming applies the patch it stored, not what it is given now
  if (tool === 'git' && o.has('--continue', '--skip', '--resolved', '-r', '--abort', '--retry')) return [{ path: '<diff: git am resumed>', certain: false }];
  // patch: an option the table does not know may take the next word, which would then read as the file patched
  if (o.unknown) return [{ path: `<diff: ${tool} with an option not read>`, certain: false }];
  if (tool === 'patch' && (lineFacts(cmds).patch <= k || v.slice(0, c.at).some((a) => /SIMPLE_BACKUP_SUFFIX|VERSION_CONTROL|POSIXLY_CORRECT/.test(a)))) {
    return [{ path: '<diff: patch with a backup set by the environment>', certain: false }];
  }
  // a 3-way apply may follow a rename to a path the diff does not name; so may git am where the repository turns it on
  const config = () => ['config', 'config.worktree'].map((f) => {
    try { return fs.readFileSync(path.join(commonDirOf(treeOf(dir)) || '', f), 'utf8'); } catch (e) { return ''; }
  }).join('\n');
  const threeWay = () => /threeway/i.test(config());
  // the repository's own config may place the work tree elsewhere (core.worktree): its names land where the guard does not follow
  if (tool === 'git' && dir && /(?:^|\])\s*worktree\s*=/im.test(config())) tree = false;   // core.worktree: placed elsewhere
  if (tool === 'git' && dir && /(?:^|\])\s*bare\s*=\s*(?:true|yes|on|1)\b/im.test(config())) bare = true;
  if (tool === 'git' && (o.has('-3', '--3way') || (sub === 'am' && dir && threeWay()))) return [{ path: `<diff: git ${sub} three-way>`, certain: false }];
  // reading, never writing: a check, a dry run, git's statistics; --apply or any --no-* may turn the apply back on
  const undoes = (n) => n.startsWith('--no-') && ['check', 'stat', 'numstat', 'summary'].some((w) => w.startsWith(n.slice(5)));
  const applies = o.all.filter((n) => n === '--apply' || (n.startsWith('--no-') && 'apply'.startsWith(n.slice(5)))).pop() === '--apply';
  const reads = o.has('--check', '--stat', '--numstat', '--summary') && !applies && !o.all.some(undoes);
  // a check, a stat or a dry run applies nothing, but a side file it names is still written (`--build-fake-ancestor`, patch -o)
  const dry = (tool === 'git' && reads) || (tool === 'patch' && o.has('--dry-run'));
  const at = (names, base) => names.map((n) => (base
    ? { path: path.isAbsolute(n) ? n : `${base}${path.sep}${n}`, certain: true }
    : { path: n, certain: false }));
  let sources = o.operands.length ? o.operands : ['-'];
  const extra = [];
  let base = tool === 'git' ? (dir && bare ? dir : dir && tree ? treeOf(dir) : null) : dir;
  const p = o.last('-p', '--strip');
  const strip = p === undefined ? (tool === 'git' ? 1 : Infinity) : /^\d+$/.test(String(p)) ? Number(p) : null;
  if (tool === 'patch') {
    // each -d moves from where the last one landed: more than one is not followed; a backup -Y or a suffix with a `/` places
    // the backup where the guard does not follow either
    if (o.all.filter((n) => n === '-d' || n === '--directory').length > 1 || o.has('-Y', '--basename-prefix')
      || /\//.test(String(o.last('-z', '--suffix') || ''))) return [{ path: '<diff: patch with a directory or backup not followed>', certain: false }];
    const d = o.last('-d', '--directory');
    if (d !== undefined) base = dir = into(dir, String(d));
    const typed = (t) => (UNRESOLVED.test(t) ? [{ path: t, certain: false }] : at([t], base));
    // side files: a reject file (-r), backups under a prefix (-B) are judged below with the names
    const reject = o.last('-r', '--reject-file');
    if (reject !== undefined && reject !== '-') extra.push(...typed(String(reject)));
    // `patch [original [patchfile]]`: a named original takes the whole diff, and -o writes elsewhere instead
    const output = o.last('-o', '--output');
    if (output !== undefined) return output === '-' ? extra : [...extra, ...typed(String(output))];
    if (dry) return extra;
    if (o.operands[0] !== undefined) return [...extra, ...typed(o.operands[0])];
    const input = o.last('-i', '--input');
    sources = [input === undefined ? '-' : String(input)];
  }
  // a file git apply writes itself: the index it builds
  const ancestor = tool === 'git' ? o.last('--build-fake-ancestor') : undefined;
  if (ancestor !== undefined) extra.push(UNRESOLVED.test(String(ancestor)) ? { path: String(ancestor), certain: false } : at([String(ancestor)], dir)[0]);
  if (dry) return extra;
  const out = [...extra];
  for (const src of sources) {
    const text = strip === null ? null : diffText(cmds, k, src, dir, shell);
    // a mail `git am` decodes first: its encoded text names what the guard cannot read
    // a mail `git am` decodes first, or a series of patch files it opens itself: what it applies is not this text
    const encoded = text !== null && (mailRewrites(text)
      || (tool === 'git' && (/^# This series applies on GIT commit/m.test(text) || /stgit-series/.test(String(o.last('--patch-format'))))));
    const read = text === null || encoded ? null : diffNames(text, strip, tool === 'git' ? o.last('--directory') : null, tool === 'patch');
    if (!read || !read.ok) { out.push({ path: `<diff: ${src === '-' ? 'stdin' : src}>`, certain: false }); continue; }
    // in a loop or block the apply may run again: a diff that writes its own file changes what the next run applies
    const file = src !== '-' ? src : (c.reads[c.reads.length - 1] || '');
    if ((c.grouped || c.compound) && file && read.paths.some((n) => path.posix.basename(n) === path.posix.basename(file))) {
      out.push({ path: `<diff: ${file} rewritten by its own apply in a loop>`, certain: false });
      continue;
    }
    for (const w of at(read.paths, base)) out.push(w);   // one by one: a diff may name more paths than a call takes arguments
    // a diff with no `diff --git` header is applied from the directory git runs in, not the tree's top
    if (tool === 'git' && !read.git && dir && base !== dir) for (const w of at(read.paths, dir)) out.push(w);
    const backup = tool === 'patch' ? o.last('-B', '--prefix') : undefined;
    if (backup !== undefined) {
      for (const n of read.paths) out.push(UNRESOLVED.test(`${backup}${n}`) ? { path: `${backup}${n}`, certain: false } : at([`${backup}${n}`], base)[0]);
    }
  }
  return out;
}

// ---- messages ---------------------------------------------------------------------------------

const clip = (text) => rt.clip(text, 160);

const header = (tool, rel, via) => `devanity: blocked ${tool} on ${rel}${via ? ` (via: ${via})` : ''}`;

// `launch` says which level would have avoided the stop: the open change whose declared scope names
// the path (one `/devanity go` approves it with the rest), a change that does not name it, or none.
// `where`: the repository a write elsewhere is granted in. The command names that path whole, so a
// human typing it in this session records it in the ledger this guard reads (G-203 holds: a
// relative glob still counts only in the repository it was typed in).
function pathMessage(tool, rel, rule, via, launch, frozen, where) {
  const there = (p) => (where ? `${where}/${p}` : p);
  const scope = there(rule.glob || rel);
  const covered = launch && launch.covers && !rule.builtin;
  return [
    header(tool, rel, via),
    `  rule: ${rule.glob ? `${rule.glob} → tier ${rule.tier}` : `tier ${rule.tier}`}${rule.builtin ? ' (built-in: protects the rules and the ledger)' : ' (devanity.rules.json)'}`,
    // Why the path is guarded, from the map a human wrote: the one who decides sees what is at stake.
    ...(rule.purpose ? [`  what it is: ${clip(rule.purpose)}`] : []),
    ...(Array.isArray(rule.invariants) && rule.invariants.length ? [`  never changes: ${rule.invariants.slice(0, 3).map((v) => clip(rules.invariantText(v))).join('; ')}${rule.invariants.length > 3 ? '; …' : ''}`] : []),
    "  A high-risk path needs a human's permission recorded in the ledger before any tool may write to it.",
    ...(frozen ? [`  (\`write: oracle\` stands in for it here only while the tests that existed at the reviewed base (the HEAD the session started from, met with main) are as they were; changed: ${frozen.slice(0, 5).map(clip).join(', ')}${frozen.length > 5 ? ', …' : ''}. Restore them, or a human takes the edit as the contract with: ${allowCmd(there(frozen[0]))})`] : []),
    `  Next step: a human allows it with: ${allowCmd(scope)}${covered ? `, or approves the whole scope of change ${launch.id} with: ${GO_HINT}` : ''}`,
    ...(covered || rule.builtin ? [] : [launch
      ? `  (the scope of change ${launch.id} ${launch.wide ? 'is wider than a high-risk area, so `go` cannot approve it' : 'does not name this path'}: a scope that names it is approved whole with one ${GO_HINT})`
      : `  (no change is open: one that declares this path in its scope is approved whole with one ${GO_HINT})`]),
    ...(rule.builtin ? [] : ['  (what would have avoided this stop: `/devanity allow <glob> --standing` lasts until a human revokes it; a path whose tests are strong enough is declared `"write": "oracle"` in the map, by a reviewed PR, and asks nobody)']),
    '  (typed by the human as a whole message; the agent does not record it — propose the change and stop)',
  ].join('\n');
}

function authorityMessage(command, need, auth) {
  // Name the field that can raise this session's authority; an unattended session never reaches
  // merge or deploy, so there it names none.
  const unreachable = auth.autonomous && !rules.AUTONOMY_AUTHORITIES.includes(need);
  const field = auth.autonomous ? 'devanity.rules.json#autonomy.authority' : 'devanity.rules.json#defaults.authority';
  return [
    `devanity: blocked Bash command: ${command}`,
    `  needs authority: ${need}; this session has: ${auth.have} (${auth.source})`,
    unreachable
      ? '  Next step: none in this session — merge and deploy are never available to an autonomous session; a human runs it'
      : `  Next step: raise DEVANITY_AUTHORITY or ${field}`,
    '  (a human does this outside the session; the agent does not raise its own authority)',
  ].join('\n');
}

// A role's write boundary (A1.3): the implementer never writes a test file, the oracle-author
// writes only test files. Who is who comes from the host's agent_type; a human's permission on the
// path lifts it, like every other block.
function roleMessage(tool, rel, role, via) {
  const why = role === 'implementer'
    ? 'the implementer never writes a test file; the oracle-author does (plugin/agents/oracle-author.md)'
    : 'the oracle-author writes only test files (devanity.rules.json#tests); the implementer writes the rest';
  return [
    header(tool, rel, via),
    `  role: ${role} (agent_type): ${why}`,
    `  Next step: hand the file to the other role, or a human allows it with: ${allowCmd(rel)}`,
  ].join('\n');
}

function scopeMessage(tool, rel, ceiling, via, launch) {
  return [
    header(tool, rel, via),
    `  outside the scope approved for change ${ceiling.contract}: ${ceiling.approved.join(', ')} (decision ${ceiling.decisions.join(', ')}${ceiling.go ? '' : " and the change's scope"})`,
    `  Next step: a human widens it with: ${ALLOW_HINT} <glob>${launch && launch.covers ? `, approves the scope as the change declares it now with: ${GO_HINT}` : ''}, or the change closes`,
  ].join('\n');
}

// `"write": "oracle"` (FASE-B 3.4): the maintainer declared, by PR, that this path's check over the
// tests at the session's start stands in for a typed permission. Only the map committed there says so (a tool
// cannot write the map, and a session cannot review itself), the working tree's map must agree (a
// human revoking it locally is heard at once), and it holds only while every test that existed at
// HEAD is as it was (or its edit has a human decision). Null: no oracle here. {frozen}: an oracle,
// standing down. {glob, check}: the write goes through and owes its proof to the Stop hook.
function oracleGrant(root, rule, rel, memo, sid) {
  if (rule.builtin || rule.write !== 'oracle' || !rule.check) return null;
  if (!memo.read) {
    // Read once per call, and only here, at the commit the session started at (G-011): a session
    // that commits the opt-in itself is not granted by it; one with no recorded start, by nothing.
    memo.read = true;
    const info = oracle.repoInfo(root);
    // The base SessionStart fixed (G-012, P-004): refs the session moves later never widen it.
    const anchor = info && ledger.sessionHead(info.root, sid, { granting: true }) ? ledger.sessionBase(info.root, sid) : null;
    const reviewed = anchor ? oracle.declaredRules(info.root, anchor) : null;
    if (reviewed && !reviewed.errors.length) { memo.rules = reviewed.rules; memo.frozen = oracle.changedOldTests(info.root, reviewed.rules, anchor); memo.info = { ...info, head: anchor }; }
  }
  if (!memo.rules) return null;
  const at = rules.ruleFor(memo.rules, rel);
  if (at.tier !== 'high-risk' || at.write !== 'oracle' || !at.check) return null;
  // A test that exists at HEAD is the oracle itself: editing it is seen before the write, not at Stop.
  if (rules.isTestPath(memo.rules, rel)) {
    const seen = spawnSync('git', ['--no-replace-objects', 'cat-file', '-e', `${memo.info.head}:${rel}`], { cwd: memo.info.root, timeout: 3000, env: { ...process.env, GIT_GRAFT_FILE: oracle.NO_GRAFTS } });
    if (seen.status === 0) return { frozen: [rel] };
    if (seen.status === null) ledger.append(root, 'events', { kind: 'guard_error', step: 'frozen-test lookup', path: rel }, sid);   // the Stop's frozen-test check still sees the edit
    // deferred: exit 128 means both "no such path at base" (the normal case) and a broken object, so the latter goes untraced here; the Stop's frozen-test check still measures it. Revisit if a guard_error stream ever needs it.
  }
  return memo.frozen.length ? { frozen: memo.frozen } : { glob: at.glob, check: at.check, base: memo.info.head };
}
// Told once per entry per session, with the first write it lets through.
function oracleContext(root, granted, sid) {
  const seen = new Set(ledger.read(root, 'events').filter((e) => e.kind === 'oracle_write' && e.session_id === sid).map((e) => e.glob));
  const fresh = [...new Map(granted.filter((g) => !seen.has(g.glob)).map((g) => [g.glob, g])).values()];
  return fresh.map((g) => rt.clip(`devanity: \`${g.glob}\` is write: oracle. This write needed no permission and owes a measured proof in this turn: run \`${g.check}\` and end with a devanity-proof block. Tests that existed at the reviewed base the session started from stay as they are.`, 400)).join('\n');
}

// One writer per area (A4.2): an open child change (one with a `parent`) declared by a node holds
// the paths its scope covers; any other writer, another node or the session itself, is blocked
// there until it closes. No lock: the ledger's open contracts are the schedule.
function heldBy(open, rel, agentId) {
  return open.find((c) => c.parent && c.agent && c.agent !== agentId
    && String(c.scope || '').split(/[,\s]+/).filter(Boolean).some((g) => rules.globCovers(g, rel))) || null;
}
function heldMessage(tool, rel, held, via) {
  return [
    header(tool, rel, via),
    `  held: change ${held.id} (agent ${held.agent}) holds ${held.scope}: one writer per area, until it closes`,
    `  Next step: wait for ${held.id} to reach DONE, replan through its parent ${held.parent}, or a human allows it with: ${allowCmd(rel)}`,
  ].join('\n');
}

// The principle of a path reaches its writer (A5): an allowed write under a map entry with
// invariants carries them as context, once per entry per session, so the rule is read before the
// first edit and costs nothing after. PreToolUse `additionalContext` reaches the model (measured on
// 2.1.299, headless); it never decides.
function principleContext(root, loaded, rel, sid) {
  const rule = rules.ruleFor(loaded.rules, rel);
  if (!rule.glob || !Array.isArray(rule.invariants) || !rule.invariants.length) return '';
  if (ledger.read(root, 'events').some((e) => e.kind === 'principle_injected' && e.session_id === sid && e.glob === rule.glob)) return '';
  ledger.append(root, 'events', { kind: 'principle_injected', glob: rule.glob, path: rel }, sid);
  return rt.clip(`devanity: \`${rule.glob}\` never changes: ${rule.invariants.map((v) => rules.invariantText(v)).join('; ')}`, 300);
}

// ---- evaluation -------------------------------------------------------------------------------

// Every string a tool input carries, at any depth, keys included. The input is the agent's text: past a bound on
// its size the walk stops and says so, and the caller refuses (an input it cannot read whole).
const INPUT_MAX_CHARS = 1 << 20;
const INPUT_MAX_NODES = 100000;
function strings(input, limited = true, until = Infinity) {
  const values = [];
  const keys = [];
  const stack = [input];   // read breadth first: the fields at the top come first, as the hashes keep the first
  let chars = 0;
  for (let nodes = 0; nodes < stack.length; nodes++) {
    const v = stack[nodes];
    if (typeof v === 'string') { values.push(v); chars += v.length; }
    else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) { stack.push(v[k]); if (!Array.isArray(v)) { keys.push(k); chars += k.length; } }
    }
    if (limited && (nodes > INPUT_MAX_NODES || chars > INPUT_MAX_CHARS)) return { values, keys, whole: false };
    if (nodes % 1024 === 0 && Date.now() > until) return { values, keys, whole: false };
  }
  return { values, keys, whole: true };
}

// (q) A scheduled text with an authority act is refused, and so is one too large to read whole; any
// other leaves the hashes of its values, never their text (the one that comes back as a prompt is one of them).
const HASHES_MAX = 200;
const SCHEDULED_MIN = 12;
function scheduling(tool, input, cwd, sid, off) {
  const read = strings(input);
  const texts = read.values.map((t) => t.trim()).filter(Boolean);
  const carries = !read.whole || [...texts, ...read.keys].some((t) => AUTHORITY_TEXT.test(t));
  // the refusal never waits on git: each git call takes up to its 3 s timeout, so one is made only
  // while it still fits the guard's deadline (the config-dir copy of the hashes needs none)
  const fits = () => DEADLINE - Date.now() > GIT_TIMEOUT_MS;
  const root = fits() ? rt.gitToplevel(cwd) : null;
  if (carries && root && fits()) ledger.append(root, 'events', { kind: off ? 'would_block' : 'blocked', tool, scheduled_act: true }, sid);
  if (!carries || off) {
    // What goes into the queue leaves its hashes; with guards turned off by a human, an act too, so
    // the mode hook still refuses it when it comes back. A value short enough to be a person's
    // reply (`yes`, `go on`) is not a prompt anyone schedules.
    // every text that carries an act is hashed, past the cap too: it is the one that must not count when it comes back
    // with guards off nothing is refused, so an input too large to judge is read whole for its acts
    // read and hashed while the guard's deadline allows: an input padded past it leaves what was read
    const whole = read.whole ? read : strings(input, false, DEADLINE - GIT_TIMEOUT_MS);
    const all = [...whole.values, ...whole.keys].map((t) => t.trim()).filter(Boolean);
    const acts = [];
    for (const t of all) { if (acts.length % 1024 === 0 && Date.now() > DEADLINE - GIT_TIMEOUT_MS) break; if (AUTHORITY_TEXT.test(t)) acts.push(t); }
    const hashes = [...new Set([...acts, ...texts.filter((t) => t.length >= SCHEDULED_MIN).slice(0, HASHES_MAX)].map(ledger.promptHash))];
    if (hashes.length) ledger.recordScheduled(root && fits() ? root : null, { tool, hashes }, sid);
  }
  if (!carries || off) return { allow: true };
  return {
    allow: false,
    message: [
      read.whole
        ? `devanity: blocked ${tool}: its text carries a devanity authority act (decide, accept, allow or go).`
        : `devanity: blocked ${tool}: its input is too large to read whole for a devanity authority act.`,
      '  An authority act only counts when a person types it (G-201): text the agent puts in a queue never authorizes.',
      '  Next step: say in your reply which command the person should type, and stop.',
    ].join('\n'),
  };
}

// The guard's own deadline, inside the host's hook budget: a call it cannot judge by then is refused
// whole (`TooCostly`), never let through by the host's timeout. Set by main(); tests calling
// evaluate() directly run with none.
let DEADLINE = Infinity;
const GIT_TIMEOUT_MS = 3000;   // the timeout of every git call the hooks make
class TooCostly extends Error {}
const inBudget = () => { if (Date.now() > DEADLINE) throw new TooCostly('budget'); };
// No path past PATH_MAX can be written; its owners are not climbed.
const PATH_MAX = 4096;

// (w) Every checkout that holds a path, nearest first: each directory holding a `.git` entry (a
// directory, or the file of a linked worktree or a submodule) on the way up, read with the filesystem
// alone. A checkout nested in another never lifts the outer one's map, whoever created it (`git init`).
// A path under `.git/` belongs to the checkout around it (its ledger). Real paths, as git reports a toplevel.
function ownersOf(abs, memo) {
  if (abs.length > PATH_MAX) return [];
  const inGit = /^(.*?)[\\/]\.git(?:[\\/]|$)/.exec(abs);
  const climb = (dir) => {
    if (dir in memo) return memo[dir];
    inBudget();
    let own = null;
    try { if (fs.existsSync(path.join(dir, '.git'))) own = fs.realpathSync(dir); } catch (e) { /* unreadable: not a checkout */ }
    const up = path.dirname(dir);
    const above = up === dir ? [] : climb(up);
    memo[dir] = own && !above.includes(own) ? [own, ...above] : above;
    return memo[dir];
  };
  return climb(inGit ? inGit[1] || path.sep : abs);
}

// The git directory every worktree of a checkout shares, read from the filesystem alone: a linked
// worktree (a `.git` file) points into it. Two checkouts that share it are one repository.
function commonDirOf(dir) {
  try {
    const dot = path.join(dir, '.git');
    const st = fs.statSync(dot);
    if (st.isDirectory()) return fs.realpathSync(dot);
    if (!st.isFile() || st.size > 4096) return null;   // a FIFO or a device named .git is never read: opening it can block
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    if (!m) return null;
    const gitdir = path.resolve(dir, m[1].trim());
    let common = gitdir;
    try { common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()); } catch (e) { /* a submodule: its own */ }
    return fs.realpathSync(common);
  } catch (e) { return null; }
}

// (w) The writes another checkout owns, judged by its map and ledger: one evaluation per checkout.
// Each checkout costs one evaluation: past OWNERS_MAX the call is refused whole, never judged in part.
const OWNERS_MAX = 16;
const GUARD_DEADLINE_MS = 3500;   // under the 5 s PreToolUse timeout in hooks.json
function judgeElsewhere(payload, env, tool, targets, record) {
  const messages = [];
  const contexts = [];
  // a human's guards off: nothing is judged anywhere, as before (w)
  if (rt.guardsOverride(env) === 'off') return { messages, contexts };
  const byOwner = new Map();
  for (const t of targets) { if (!byOwner.has(t.owner)) byOwner.set(t.owner, []); byOwner.get(t.owner).push(t); }
  if (byOwner.size > OWNERS_MAX) {
    if (record) ledger.append(record, 'events', { kind: 'blocked', tool, too_many_checkouts: byOwner.size }, payload.session_id || null);
    const message = [
      `devanity: blocked ${tool}: it writes into ${byOwner.size} other git checkouts, more than the ${OWNERS_MAX} the guard judges in one call.`,
      '  Next step: split the command so each call writes into fewer checkouts.',
    ].join('\n');
    return { messages: [message], contexts };
  }
  for (const [owner, list] of byOwner) {
    inBudget();
    const v = evaluate({ ...payload, cwd: owner, tool_name: 'Write', tool_input: {} }, env, { label: tool, targets: list, elsewhere: true, root: owner });
    if (!v.allow) messages.push(v.message);
    else if (v.context) contexts.push(v.context);
  }
  return { messages, contexts };
}

// The paths a call writes, read without a repository (a session opened outside git).
function targetsOf(tool, input, cwd) {
  const abs = (p) => (path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p));
  if (FILE_TOOLS.has(tool)) { const t = input.file_path || input.notebook_path; return t ? [{ abs: abs(String(t)), via: null }] : []; }
  if (tool !== 'Bash') return [];
  const c = String(input.command || '');
  return writtenPaths(c, cwd).filter((w) => w.certain).map((w) => ({ abs: abs(w.path), via: c.slice(0, 120) }));
}

// Returns null (allow) or {message, event, pending?}.
// `opts` is internal: (w) judges the writes another checkout owns (`targets`), under the caller's tool name.
function evaluate(payload, env, opts = {}) {
  const name = String(payload.tool_name || '');
  const tool = opts.label || name;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const cwd = payload.cwd && String(payload.cwd).trim() ? String(payload.cwd) : process.cwd();
  const sid = payload.session_id || null;
  // A human's `off` (env or config, which the agent's tools never set) turns every block off.
  const off = rt.guardsOverride(env) === 'off';
  if (SCHEDULERS.test(name)) return scheduling(name, input, cwd, sid, off);
  // (q) the plain case only: a session the agent starts any other way is past what a hook can read in a command
  if (name === 'Bash' && !opts.elsewhere && !off) {
    const c = String(input.command || '');
    if (claudeFirst(c) && AUTHORITY_TEXT.test(c)) return scheduling(name, { command: c }, cwd, sid, off);
  }
  // A checkout judged from outside (w) is the one found on the filesystem, whatever git now says of it
  // (a `.git/HEAD` written over makes git deny the checkout, never lifts its map).
  const root = opts.root || rt.gitToplevel(cwd);
  const owners = {};
  // With no map of its own to judge by (outside git, or a map that does not load), the session still
  // holds each write to every other checkout it lands in, and refuses a ledger-like hard link.
  const othersOnly = (reason, self) => {
    const elsewhere = [];
    const linked = [];
    for (const t of targetsOf(name, input, cwd)) {
      inBudget();
      // the name, and where a link under it lands
      const landing = realish(t.abs);
      if (multiLinked(landing)) {
        linked.push(linkMessage(tool, t.abs, t.via));
        // a real block, recorded where there is a ledger (a session whose map does not load)
        const shown = self ? rules.relPath(self, t.abs) || t.abs : null;
        if (self) ledger.append(self, 'events', { kind: off ? 'would_block' : 'blocked', tool, path: shown, hard_link: true }, sid);
      }
      for (const abs of new Set([t.abs, landing])) for (const owner of ownersOf(abs, owners)) if (owner !== self) elsewhere.push({ abs, via: t.via, owner });
    }
    const judged = judgeElsewhere(payload, env, tool, elsewhere, self);
    if (off) linked.length = 0;
    if (linked.length || judged.messages.length) return { allow: false, message: [...linked.slice(0, 5), ...judged.messages].join('\n\n') };
    return { allow: true, reason, context: judged.contexts.join('\n') };
  };
  if (!root) return othersOnly('no git', null);
  const loaded = rules.loadRules(root);
  // The session's start commit (G-011), when SessionStart did not record it: the first tool call runs
  // before anything the session does, so HEAD here is still the commit the session began at.
  // A write judged in another repository (w) is not the session starting there.
  if (!opts.elsewhere && sid && !ledger.sessionHead(root, String(sid)) && !ledger.startedUnborn(root, String(sid))) {
    const h = spawnSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root, encoding: 'utf8', timeout: 3000 });
    // `inferred`: the trace that SessionStart did not record it, and the mark that it grants nothing.
    // deferred: an unborn start is recorded by SessionStart only (the guard writes nothing in a repository
    // with no commit); a session SessionStart missed there is measured from the HEAD at its Stop.
    if (h.status === 0 && h.stdout.trim()) ledger.recordSessionStart(root, String(sid), h.stdout.trim(), { inferred: true });
  }

  if (loaded.errors.length) {
    const seen = ledger.read(root, 'events').some((e) => e.kind === 'rules_invalid' && e.session_id === sid);
    if (!seen) ledger.append(root, 'events', { kind: 'rules_invalid', errors: loaded.errors }, sid);
    return opts.elsewhere ? { allow: true, reason: 'rules invalid' } : othersOnly('rules invalid', realish(root));
  }

  const enforce = rt.guardsEnforcing(loaded, env);   // one decision for guard, oracle and rules context
  const auth = sessionAuthority(loaded, env);
  const role = rt.agentRole(payload.agent_type);
  const open = ledger.openContracts(root);   // read once: a command naming many paths asks for each
  const change = open[0] || null;   // ledger.openContract: the one a human decision is tied to
  // The ceiling every open change a human tied a decision to sets (oracle.writeCeiling).
  const ceiling = oracle.writeCeiling(root, open);
  // What one `/devanity go` would cover: the scope the open change declares now, unless it is wider
  // than a high-risk area (refused whole).
  const declared = change ? rules.scopeGlobs(change.scope) : [];
  const wide = change ? rules.footprint(loaded.rules, declared).wide.length > 0 : false;
  const launchFor = (rel) => (change ? { id: change.id, wide, covers: !wide && declared.some((g) => rules.globCovers(g, rel)) } : null);
  const findings = [];
  const granted = [];   // writes an oracle lets through: recorded only when the whole call is allowed
  const elsewhere = [];   // (w) writes another repository owns, judged by its own map below
  const memo = {};

  const realRoot = realish(root);
  const grantedIn = opts.elsewhere ? realRoot : null;   // the repository a write elsewhere is granted in
  // (w) a checkout around this one that is the same repository (this session runs in its nested
  // worktree, as a subagent's `.claude/worktrees/<id>`) is not another for what this worktree holds:
  // this worktree's map judges there; what lies outside it is still judged by the checkout around it
  const ownCommon = commonDirOf(realRoot);
  const sameRepo = (o) => !!ownCommon && realRoot.startsWith(o + path.sep) && commonDirOf(o) === ownCommon;
  const ledgerReal = (() => { const dir = ledger.ledgerDir(root); return dir ? realish(dir) : null; })();
  const protectedFiles = ledgerReal ? [...ledger.KINDS.map((k) => path.join(ledgerReal, `${k}.jsonl`)), path.join(realRoot, rules.FILE)] : [path.join(realRoot, rules.FILE)];
  const checkPath = (target, via, resolvedOnce) => {
    inBudget();
    const raw = path.isAbsolute(target) ? target : cwd + path.sep + target;   // unnormalized, for realish
    const abs = path.normalize(raw);
    const resolved = realish(raw);
    // The ledger lives in the common git dir, which a linked worktree or a link can name from
    // anywhere: judged by where the write lands, before any reading relative to the tree.
    // A directory replaced whole (`cp -rT x .`, `cp -r x/. .`) holding a protected file overwrites it too.
    const whole = WHOLE.test(target) && protectedFiles.some((f) => f.startsWith(resolved.replace(/\/*$/, '/')));
    if (whole || (ledgerReal && (resolved === ledgerReal || resolved.startsWith(ledgerReal + path.sep))) || sameFileAsProtected(resolved, protectedFiles)) {
      const rule = { tier: 'high-risk', glob: '.git/devanity/**', builtin: true };
      const shown = rules.relPath(root, abs) || abs;
      findings.push({
        message: pathMessage(tool, shown, rule, via, null, null, grantedIn),
        event: { tool, path: shown, rule: { glob: rule.glob, tier: rule.tier } },
      });
      return;
    }
    if (multiLinked(resolved)) {
      const shown = rules.relPath(root, abs) || abs;
      // refused whether this repository enforces or not: what it protects is another checkout's
      findings.push({ message: linkMessage(tool, shown, via), event: { tool, path: shown, hard_link: true }, always: true });
      return;
    }
    const rel = rules.relPath(root, abs);
    // (w) Every other checkout that holds the file, or where a link to it lands, judges it by its own
    // map too: one nested in this tree adds its map, one around it (the session moved into a nested
    // repository) keeps its own; this map still holds for what this tree holds.
    if (!opts.elsewhere) {
      for (const at of resolvedOnce || resolved === abs ? [abs] : [abs, resolved]) {
        const inHere = realish(at).startsWith(realRoot + path.sep);
        for (const owner of ownersOf(at, owners)) if (owner !== realRoot && !(inHere && sameRepo(owner))) elsewhere.push({ abs: at, via, owner });
      }
    }
    // Through a link, or under another name of the tree (a link to it, /proc/self/cwd), the path
    // the write lands on is judged too.
    if (!resolvedOnce) {
      const landing = rules.relPath(realRoot, resolved);
      if (landing && landing !== rel) checkPath(path.join(root, landing), via, true);
    }
    if (!rel) return;
    const human = ledger.humanDecisionFor(root, rel, rules.globToRegExp);
    if (human && !human.go) return;   // a permission typed for the path lifts every block below
    const queued = { id: suggestId(rel), path: rel, kind: 'human', act: 'grant', status: 'pending', by: 'agent', scope: rel };
    const isTest = rules.isTestPath(loaded.rules, rel);
    if ((role === 'implementer' && isTest) || (role === 'oracle-author' && !isTest)) {
      findings.push({ message: roleMessage(tool, rel, role, via), event: { tool, path: rel, level: 'allow', role }, pending: { ...queued, why: 'role' } });
    }
    const held = heldBy(open, rel, payload.agent_id ? String(payload.agent_id) : null);
    if (held) findings.push({ message: heldMessage(tool, rel, held, via), event: { tool, path: rel, level: 'allow', held: { contract: held.id, agent: held.agent, scope: held.scope } }, pending: { ...queued, why: 'held' } });
    // The approved scope of the change (`/devanity go`) lifts the two blocks below, the ceiling and
    // the high-risk path; a role's boundary and a held area above still take a permission typed for the path.
    if (human) return;
    // Who answers "may I write here?" (FASE-B 3.3): the oracle in the map first, then the approved
    // scope, then a typed permission.
    const rule = ruleWithProtected(loaded, rel);
    const byOracle = rule.tier === 'high-risk' ? oracleGrant(root, rule, rel, memo, payload.session_id ? String(payload.session_id) : null) : null;
    if (byOracle && byOracle.glob) { granted.push({ path: rel, ...byOracle }); return; }
    if (ceiling && !oracle.inCeiling(ceiling, rel)) {
      const l = launchFor(rel);
      findings.push({ message: scopeMessage(tool, rel, ceiling, via, l), event: { tool, path: rel, level: l && l.covers ? 'go' : 'allow', scope: { contract: ceiling.contract, approved: ceiling.approved } }, pending: queued });
    }
    if (rule.tier !== 'high-risk') return;
    const l = launchFor(rel);
    findings.push({
      message: pathMessage(tool, rel, rule, via, l, byOracle ? byOracle.frozen : null, grantedIn),
      event: { tool, path: rel, level: l && l.covers && !rule.builtin ? 'go' : 'allow', rule: { glob: rule.glob, tier: rule.tier } },
      pending: { id: suggestId(rel), path: rel, kind: 'human', act: 'grant', status: 'pending', by: 'agent', scope: rule.glob || rel },
    });
  };

  let fileRel = null;
  if (opts.targets) {
    for (const t of opts.targets) { if (findings.length >= 50) break; checkPath(t.abs, t.via); }
  } else if (FILE_TOOLS.has(name)) {
    const target = input.file_path || input.notebook_path;
    if (target) {
      fileRel = rules.relPath(root, path.isAbsolute(String(target)) ? String(target) : path.join(cwd, String(target)));
      checkPath(String(target), opts.via);
    }
  } else if (name === 'Bash') {
    const command = String(input.command || '');
    // one guarded path blocks the command: past 50 found, the rest are only counted
    let more = 0;
    const written = writtenPaths(command, cwd);
    // A command run inside `.devanity/`, or one that moves there first, writes there whatever its
    // targets read as: every write it makes, a `mkdir` included, is held as one there.
    const inState = root && STATE_PATH.test(rules.relPath(root, cwd) || '');
    const intoState = rules.shellCommands(command).commands.some((c) => MOVES_INTO.test(String((c.words[c.at] || {}).value || ''))
      && c.words.slice(c.at + 1).some((w) => STATE_PATH.test(String(w.value || ''))));
    const mkdirs = rules.shellCommands(command).commands.some((c) => String((c.words[c.at] || {}).value || '') === 'mkdir');
    // a brace list the shell expands into `.devanity` (`{.devanity,.}/x`) reads as a literal path here
    const braced = written.some((w) => STATE_BRACE.test(w.path));
    if ((inState || intoState || braced) && (written.length || mkdirs)) {
      const rule = { tier: 'high-risk', glob: '.devanity/**', builtin: true };
      const event = { tool, path: '.devanity/', rule: { glob: rule.glob, tier: rule.tier } };
      findings.push({ message: pathMessage(tool, '.devanity/', rule, command.slice(0, 120), null), event });
    }
    // one trace per call, its list capped: a flood of targets never costs the hook budget or the ledger more
    const unresolved = written.filter((w) => !w.certain).map((w) => w.path);
    if (unresolved.length) ledger.append(root, 'events', { kind: 'unresolved_write', count: unresolved.length, paths: unresolved.slice(0, 20) }, sid);
    for (const w of written) {
      const name = lastName(w.path);
      if (findings.length >= 50) { more++; continue; }
      if (!w.certain && (PROTECTED_NAMES.has(name) || WHOLE.test(w.path) || STATE_PATH.test(w.path))) {
        const glob = name === rules.FILE ? rules.FILE : STATE_PATH.test(w.path) ? '.devanity/**' : '.git/devanity/**';
        const rule = { tier: 'high-risk', glob, builtin: true };
        const event = { tool, path: w.path, rule: { glob: rule.glob, tier: rule.tier } };
        findings.push({ message: pathMessage(tool, w.path, rule, command.slice(0, 120), null), event });
      }
      checkPath(w.path, command.slice(0, 120));
    }
    if (more) findings[findings.length - 1].message += `\n  (and ${more} more path(s) in this command not checked one by one)`;
    const need = rules.commandAuthority(loaded.rules, command);
    if (need && rules.authorityRank(need) > rules.authorityRank(auth.have)) {
      findings.push({ message: authorityMessage(command, need, auth), event: { tool, command, authority: { need, have: auth.have } } });
    }
  }
  // A call this repository already blocks is answered now: judging other checkouts can only add
  // reasons, and one whose git stalls must not carry this block past the host's timeout.
  const away = enforce && findings.length ? { messages: [], contexts: [] } : judgeElsewhere(payload, env, tool, elsewhere, root);
  if (!findings.length) {
    if (away.messages.length) return { allow: false, message: away.messages.join('\n\n') };
    let owes = '';
    if (enforce && granted.length) {
      owes = oracleContext(root, granted, sid);
      for (const g of granted) ledger.append(root, 'events', { kind: 'oracle_write', tool, path: g.path, glob: g.glob, check: g.check, base: g.base }, sid);
    }
    return { allow: true, context: [owes, fileRel ? principleContext(root, loaded, fileRel, sid) : '', ...away.contexts].filter(Boolean).join('\n') };
  }

  for (const f of findings) {
    ledger.append(root, 'events', { kind: enforce || (f.always && !off) ? 'blocked' : 'would_block', ...f.event }, sid);
    // Autonomy envelope: a blocked high-risk edit joins the pending queue so
    // the end-of-session summary can list it. `by: agent` marks who queued it; it authorizes nothing.
    if (enforce && auth.autonomous && f.pending) {
      const all = ledger.decisions(root);
      // One request per file that asked, once: the listings group them by area (`scope`), and a
      // pending request is listed until a human decision covers that very file.
      const exists = all.some((d) => d.status === 'pending' && ledger.isGrant(d) && d.path === f.pending.path);
      // Never append over an id something holds: the latest record per id wins, so it would revoke
      // a human's decision or rewrite a question in silence.
      let id = f.pending.id;
      for (let k = 2; all.some((d) => d.id === id); k++) id = `${f.pending.id}-${k}`;
      if (!exists) ledger.append(root, 'decisions', { ...f.pending, id }, sid);
      else if (f.pending.why) {
        // queued earlier for another reason: it now also stands for a block `go` does not lift
        const held = all.find((d) => d.status === 'pending' && ledger.isGrant(d) && d.path === f.pending.path);
        if (held && held.why !== f.pending.why && held.why !== 'role' && held.why !== 'held') ledger.append(root, 'decisions', { id: held.id, why: f.pending.why }, sid);
      }
    }
  }
  const held = [...findings.filter((f) => f.always && !off).map((f) => f.message), ...away.messages];
  if (!enforce) return held.length ? { allow: false, message: held.join('\n\n') } : { allow: true, reason: 'not enforcing' };
  return { allow: false, message: [...findings.map((f) => f.message), ...away.messages].join('\n\n') };
}

function block(message) {
  const json = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message } });
  try { process.stderr.write(message + '\n'); } catch (e) { /* closed */ }
  try { process.stdout.write(json, () => rt.exitSoon(2)); } catch (e) { rt.exitSoon(2); }
}

function main() {
  rt.readStdinJson((payload) => {
    if (!payload.tool_name) {
      // A guard that cannot read its payload cannot know the path. Failing closed here would
      // block every tool call whenever the host hiccups; fail open and leave a trace instead.
      ledger.append(process.cwd(), 'events', { kind: 'guard_payload_missing' }, payload.session_id || null);
      rt.exitSoon(0);
      return;
    }
    let verdict;
    DEADLINE = Date.now() + GUARD_DEADLINE_MS;
    try { verdict = evaluate(payload, process.env); } catch (e) {
      if (e instanceof TooCostly && rt.guardsOverride(process.env) === 'off') verdict = { allow: true, reason: 'guards off' };
      else if (e instanceof TooCostly) {
        const tool = String(payload.tool_name);
        ledger.append(payload.cwd || process.cwd(), 'events', { kind: 'blocked', tool, too_costly: true }, payload.session_id || null);
        block(`devanity: blocked ${tool}: the guard could not judge every path this call writes within its time budget.\n`
          + '  Next step: split the command into smaller calls.');
        return;
      } else {
        // Fail open, as with an unreadable payload, and leave the same kind of trace.
        ledger.append(payload.cwd || process.cwd(), 'events', { kind: 'guard_error', ...rt.errorTrace(e) }, payload.session_id || null);
        verdict = { allow: true, reason: 'guard error' };
      }
    }
    if (!verdict.allow) block(verdict.message);
    else if (!verdict.context) rt.exitSoon(0);
    else {
      const json = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: verdict.context } });
      try { process.stdout.write(json, () => rt.exitSoon(0)); } catch (e) { rt.exitSoon(0); }
    }
  });
}

if (require.main === module) {
  try { main(); } catch (e) { rt.exitSoon(0); }
}

