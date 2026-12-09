'use strict';
// devanity — repository rules (devanity.rules.json). One declaration, three surfaces:
// the per-path context the kernel receives, the PreToolUse/Stop guards, and the reference CI job.
// Dependency-free; validated here against the same constraints as reference/rules.schema.json
// (no JSON-schema library at runtime: the file is small and the rules are few).
//
// Contract: loading never throws. A missing file is {present:false} with defaults; an invalid
// file is {present:true, errors:[...]} and the guards then RECORD instead of blocking.

const fs = require('fs');
const path = require('path');

const FILE = 'devanity.rules.json';
const TIERS = ['trivial', 'normal', 'high-risk'];
// Who answers "may a tool write here?" on a high-risk path: a human's typed permission (`grant`, the
// default), or the path's declared check over the tests committed at the session's start (`oracle`).
const WRITES = ['grant', 'oracle'];
const AUTHORITIES = ['observe', 'recommend', 'prepare', 'execute', 'commit', 'merge', 'deploy'];
const AUTONOMY_AUTHORITIES = AUTHORITIES.slice(0, 5);       // merge/deploy are never grantable unattended
const PURPOSE_MAX = 160;
// Instruction surfaces: what an agent reads as instructions. A glob that covers one is never tier
// `trivial`: editing an instruction file changes what every later session does.
const INSTRUCTION_SAMPLES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.cursorrules', 'src/CLAUDE.md', 'src/AGENTS.md', 'packages/x/CLAUDE.md', 'packages/x/AGENTS.md', 'apps/x/CLAUDE.md', '.claude/settings.json', '.claude/skills/x/SKILL.md', '.github/copilot-instructions.md', 'skills/x/SKILL.md', 'skills/x/modes/y.md', 'agents/x.md'];
const DEFAULT_TESTS = ['test_*', '*_test.*', '*.test.*', '*.spec.*', 'tests/**'];
// Commands above the `execute` rung, whatever the repository declares. `GIT` also
// matches the global options git accepts before its subcommand (`git -C dir push`, `git -c k=v
// push`), which a plain `git\s+push` let through.
const ARG = '(?:"[^"]*"|\'[^\']*\'|\\S+)';
// Each option spelling matches one alternative only: overlapping ones backtrack exponentially.
const GIT_VALUED = '(?:git-dir|work-tree|namespace|exec-path|config-env)';
const GIT = `(?<![\\w-])git(?:\\s+-[Cc]\\s+${ARG}|\\s+--${GIT_VALUED}(?:=|\\s+)${ARG}|\\s+-(?![Cc]\\s)(?!-${GIT_VALUED}(?:=|\\s))-?\\w[\\w-]*(?:=${ARG})?){0,16}\\s+`;   // at most 16 global options: an unbounded run rescans to the end from every \`git\`
const BUILTIN_COMMANDS = {
  // A subcommand ends where its name does: `git merge-base`, `merge-tree` and `commit-graph` only read.
  [`${GIT}commit(?![\\w-])`]: 'commit',
  [`${GIT}push(?![\\w-])`]: 'commit',
  [`${GIT}push(?![\\w-])[^;&|]{0,512}\\s(?:--force(?:-with-lease)?|-[a-zA-Z]*f[a-zA-Z]*|\\+\\S+)(?=\\s|$)`]: 'merge',   // a forced push rewrites shared history (-f, -fu, +ref)
  [`${GIT}merge(?![\\w-])`]: 'merge',
  '\\bgh\\s+pr\\s+merge\\b': 'merge',
  'terraform\\s+apply': 'deploy',
  'kubectl\\s+(apply|delete)': 'deploy',
  'npm\\s+publish': 'deploy',
  // `deploy` as the command, or as the target of a runner; never a word inside an argument
  // (`cat docs/deploy.md`, `grep deploy`).
  // (the directory prefix stops at the first character no path name holds: `\S*` backtracked over
  // every long word, quadratic in its length)
  '(?:^|[;&|(]\\s*)(?:(?:ba|z)?sh\\s+)?(?:[\\w.~${}@+:-]*/)*deploy(?:\\.sh)?(?=\\s|$)': 'deploy',
  '\\b(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?deploy\\b|\\bmake\\s+(?:\\S+\\s+){0,16}deploy\\b': 'deploy',
};

function stripBom(text) { return String(text || '').replace(/^﻿/, ''); }

function authorityRank(a) { return AUTHORITIES.indexOf(a); }

// Minimal glob → RegExp: `**` crosses directories, `*` and `?` stay within one segment.
// Anchored, POSIX separators; a Windows path is normalized by the caller (relPath).
// A glob is read as the regular expression it spells (`*` is `[^/]*`, `**` is `.*`, `**/` is
// `(?:.*/)?`, `?` is `[^/]`), but matched by walking every place in it at once: time linear in the
// path times the glob, so no glob a map holds can hold a hook (a backtracking engine takes
// exponential time on a run of stars). `.` stops at a line terminator, as in the expression.
// Wildcards side by side that spell one are read as one: `.*.*`, `.*(?:.*/)?` and `(?:.*/)?.*` are
// `.*`, `(?:.*/)?(?:.*/)?` is `(?:.*/)?`, `[^/]*[^/]*` is `[^/]*` (a `*` beside a `**` is not merged:
// `[^/]` takes a line terminator, `.` does not). A run of stars then costs the walk one place.
function tokens(glob) {
  const toks = [];
  const cross = (k) => {
    const last = toks[toks.length - 1];
    if (last && (last.k === 'A' || last.k === 'D')) last.k = last.k === 'D' && k === 'D' ? 'D' : 'A';
    else toks.push({ k });
  };
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; cross('D'); } else cross('A'); }
      else if (toks.length && toks[toks.length - 1].k === 'S') continue;
      else toks.push({ k: 'S' });
    } else if (c === '?') toks.push({ k: 'Q' });
    else toks.push({ k: 'L', c });
  }
  return toks;
}
// The expression the tokens spell, wildcards merged: the one the engine runs is the one walked.
const SPELL = { S: '[^/]*', A: '.*', D: '(?:.*/)?', Q: '[^/]' };
const spell = (toks) => `^${toks.map((t) => SPELL[t.k] || ('.+^${}()|[]\\'.includes(t.c) ? `\\${t.c}` : t.c)).join('')}$`;
function globToRegExp(glob) {
  const g = String(glob);
  return { get source() { return spell(tokens(g)); }, test: matcher(g) };
}
// The fastest walk that answers the same: a glob with no wildcard is the string itself; else a path
// shorter than its literals and `?`s is refused and its literal head and tail are compared as
// strings. Only what the glob string needs is kept: its tokens are read again when the walk between
// the literal ends is first built, at the first path that reaches it, never when the map loads.
// A glob the backtracking engine cannot blow up is handed to it, as the expression it spells (the
// parent's own, its wildcard runs merged): at most two `**` (the tokens that cross a `/`), and each
// `*`, and a `**` not followed by `/`, held apart from the next wildcard by a literal `/`. Such a
// glob costs the engine at most about the square of the path times the glob, as it did at the
// parent; any other (`*a*b`, three `**`), where the engine's cost has no such bound, is walked.
function backtracksLittle(toks) {
  let crossing = 0; let open = false;
  for (const t of toks) {
    if (t.k === 'A' || t.k === 'D') { if (++crossing > 2 || open) return false; open = t.k === 'A'; }
    else if (t.k === 'S') { if (open) return false; open = true; }
    else if (t.k === 'L' && t.c === '/') open = false;
  }
  return true;
}
function matcher(glob) {
  let toks = tokens(glob);
  const m = toks.length;
  if (toks.every((t) => t.k === 'L')) return (s) => String(s) === glob;
  // undefined: the expression is still to be built; null: this glob is walked.
  let rx = backtracksLittle(toks) ? undefined : null;
  let h = 0; while (toks[h].k === 'L') h++;
  let t = m; while (toks[t - 1].k === 'L') t--;
  const head = glob.slice(0, h);
  const tail = glob.slice(glob.length - (m - t));
  const least = toks.filter((x) => x.k === 'L' || x.k === 'Q').length;
  toks = null;
  let placed = null; let walk = null; let runs = null; let first = null;
  return (v) => {
    const s = String(v);
    if (!(s.length >= least && s.startsWith(head) && s.endsWith(tail))) return false;
    if (rx !== null) {
      // An expression too large for the engine is refused when it is first run: walked from then on.
      try { if (rx === undefined) rx = new RegExp(spell(tokens(glob))); return rx.test(s); } catch (e) { if (!(e instanceof SyntaxError)) throw e; rx = null; }
    }
    if (!first) {
      const mid = tokens(glob).slice(h, t);
      // The literal runs between the wildcards, which a match holds in order: a path missing one is
      // refused by a scan before any walk.
      let joined = ''; for (const x of mid) joined += x.k === 'L' ? x.c : '\0';
      runs = joined.split('\0').filter(Boolean);
      placed = pieces(mid);
      first = firstTry(placed);
    }
    const body = s.slice(head.length, s.length - tail.length);
    for (let k = 0, at = 0; k < runs.length; k++) { const i = body.indexOf(runs[k], at); if (i < 0) return false; at = i + runs[k].length; }
    const said = first(body, TRIES * (body.length + glob.length) + 1024);
    if (said !== undefined) return said;
    if (!walk) walk = placed.length <= 30 ? bitWalk(placed) : wordWalk(placed);
    return walk(body);
  };
}
// A run of literals and `?` of LONG or more is one place, a piece: where the place before it is
// live, the piece is compared at that character as a whole, and the place after it is reached that
// many characters later. Walked one place per character, a literal that overlaps itself (`abab…`)
// would keep a place live at every other character, the path times the glob; compared, a literal
// piece costs the path (its matches are found once per path, Knuth–Morris–Pratt), and a piece with
// `?` is compared only where it fits before the glob's end, stopping at its first difference.
const LONG = 30;
function pieces(toks) {
  const out = [];
  for (let i = 0; i < toks.length;) {
    let j = i; while (j < toks.length && (toks[j].k === 'L' || toks[j].k === 'Q')) j++;
    if (j - i >= LONG) { out.push(piece(toks.slice(i, j))); i = j; } else if (j > i) { for (; i < j; i++) out.push(toks[i]); } else out.push(toks[i++]);
  }
  // What a match still holds past each piece, at the least: a piece that leaves no room for it is not compared.
  let after = 0;
  for (let k = out.length - 1; k >= 0; k--) {
    const x = out[k];
    if (x.k === 'J') { x.after = after; after += x.len; } else if (x.k === 'L' || x.k === 'Q') after++;
  }
  return out;
}
function piece(run) {
  const len = run.length;
  if (run.some((x) => x.k === 'Q')) {
    const codes = new Int32Array(len);
    for (let k = 0; k < len; k++) codes[k] = run[k].k === 'Q' ? -1 : run[k].c.charCodeAt(0);
    const at = (s, i) => {
      for (let k = 0; k < len; k++) { const c = s.charCodeAt(i + k); if (codes[k] < 0 ? c === 47 : c !== codes[k]) return false; }
      return true;
    };
    return { k: 'J', len, after: 0, find: null, at };
  }
  let lit = ''; for (const x of run) lit += x.c;
  const fail = new Int32Array(len);
  for (let i = 1, k = 0; i < len; i++) { while (k && lit[i] !== lit[k]) k = fail[k - 1]; if (lit[i] === lit[k]) k++; fail[i] = k; }
  // The places in the path where the literal starts, found in one pass.
  const find = (s) => {
    const occ = new Uint8Array(s.length + 1);
    for (let i = 0, k = 0; i < s.length; i++) {
      while (k && s[i] !== lit[k]) k = fail[k - 1];
      if (s[i] === lit[k]) k++;
      if (k === len) { occ[i - len + 1] = 1; k = fail[k - 1]; }
    }
    return occ;
  };
  return { k: 'J', len, after: 0, find, at: null };
}
// Per path: each piece's matches when first needed, and the characters at which the place after
// it is reached, in the order they were found (a piece has one length, so that order is theirs).
function pieceState(js) { return js.map(() => ({ occ: null, due: [], h: 0 })); }
function fits(j, x, s, i) {
  if (i + j.len + j.after > s.length) return false;
  if (j.find) { if (!x.occ) x.occ = j.find(s); return x.occ[i] === 1; }
  return j.at(s, i);
}
// The walk the engine takes, first: each wildcard reaches as far as it can, and goes back one
// character (for `**/`, one directory) at a miss. Where the glob fits the path with few misses, as
// most do, this answers in about the path's length, as the engine did at the parent; it stops after
// TRIES steps per character of the path and the glob, and the walk of every place at once answers
// then, so a glob of many stars costs at most both.
const TRIES = 8;
function firstTry(toks) {
  const m = toks.length;
  const js = toks.filter((t) => t.k === 'J');
  // The least a match holds from each place on: a wildcard never reaches into that room.
  const rest = new Int32Array(m + 1);
  for (let p = m - 1; p >= 0; p--) { const t = toks[p]; rest[p] = rest[p + 1] + (t.k === 'J' ? t.len : t.k === 'L' || t.k === 'Q' ? 1 : 0); }
  return (s, budget) => {
    const n = s.length;
    const st = js.length ? new Map(js.map((j) => [j, { occ: null }])) : null;
    // Each wildcard that reached past its least: its place, where it started, where it stands now.
    const back = [];
    let p = 0; let i = 0; let steps = 0;
    for (;;) {
      let ok = false;
      if (++steps > budget) return undefined;
      if (p === m) ok = i === n;
      else {
        const t = toks[p];
        if (t.k === 'L') { if (s[i] === t.c) { p++; i++; continue; } }
        else if (t.k === 'Q') { if (i < n && s.charCodeAt(i) !== 47) { p++; i++; continue; } }
        else if (t.k === 'J') {
          if (i + t.len + t.after <= n) {
            const x = st.get(t);
            steps += t.find ? (x.occ ? 0 : n) : t.len;
            if (fits(t, x, s, i)) { p++; i += t.len; continue; }
          }
        } else {
          const room = n - rest[p + 1];
          if (room >= i) {
            let e = i;
            if (t.k === 'S') while (e < room && s.charCodeAt(e) !== 47) e++;
            else { while (e < room && !LINE_END.test(s[e])) e++; if (t.k === 'D') { while (e > i && s.charCodeAt(e - 1) !== 47) e--; } }
            steps += e - i;
            back.push(p, i, e); p++; i = e; continue;
          }
        }
      }
      if (ok) return true;
      // Go back: the last wildcard that can reach less does.
      for (;;) {
        if (!back.length) return false;
        const at = back.length - 3; const q = back[at]; const lo = back[at + 1]; let e = back[at + 2];
        if (toks[q].k === 'D') { if (e === lo) { back.length = at; continue; } e--; while (e > lo && s.charCodeAt(e - 1) !== 47) { e--; steps++; } }
        else { if (e === lo) { back.length = at; continue; } e--; }
        back[at + 2] = e; p = q + 1; i = e; break;
      }
    }
  };
}
const LINE_END = /[\n\r\u2028\u2029]/;
function bitWalk(toks) {
  const m = toks.length;
  const lit = new Map();
  let q = 0; let star = 0; let any = 0; let dirs = 0;
  const js = [];
  toks.forEach((t, p) => {
    const b = 1 << p;
    if (t.k === 'L') lit.set(t.c, (lit.get(t.c) || 0) | b);
    else if (t.k === 'Q') q |= b;
    else if (t.k === 'S') star |= b;
    else if (t.k === 'A') any |= b;
    else if (t.k === 'D') dirs |= b;
    else js.push({ j: t, b, out: b << 1 });
  });
  const skip = star | any | dirs;
  const end = 1 << m;
  const ascii = new Int32Array(128);
  for (const [c, b] of lit) if (c.charCodeAt(0) < 128) ascii[c.charCodeAt(0)] = b;
  // Places before a wildcard that matches nothing reach the place after it; a `**/` at p also enters its inside.
  const close = (pl) => { for (;;) { const add = (pl & skip) << 1; if (!(add & ~pl)) return pl; pl |= add; } };
  return (s) => {
    let pl = close(1);
    let ins = pl & dirs;
    const st = js.length ? pieceState(js) : null;
    let due = -1;
    for (let i = 0; ; i++) {
      if (st) {
        for (let k = 0; k < js.length; k++) {
          const x = st[k];
          if (x.h < x.due.length && x.due[x.h] === i) { x.h++; pl = close(pl | js[k].out); ins |= pl & dirs; }
        }
        for (let k = 0; k < js.length; k++) {
          if ((pl & js[k].b) && fits(js[k].j, st[k], s, i)) { const at = i + js[k].j.len; st[k].due.push(at); if (at > due) due = at; }
        }
      }
      if (i === s.length) break;
      const code = s.charCodeAt(i);
      const lineEnd = code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
      let np = (pl & (code < 128 ? ascii[code] : (lit.get(s[i]) || 0))) << 1;
      if (code !== 47) np |= ((pl & q) << 1) | (pl & star);
      if (!lineEnd) np |= pl & any;
      const kept = lineEnd ? 0 : ins;
      if (code === 47) np |= ins << 1;
      if (!np && !kept && due <= i) return false;
      pl = close(np);
      ins = kept | (pl & dirs);
    }
    return (pl & end) !== 0;
  };
}
// The same walk over words of thirty places each, for a glob with more tokens than one number holds.
function wordWalk(toks) {
  const m = toks.length;
  const B = 30; const FULL = (1 << B) - 1;
  const W = Math.floor(m / B) + 1;
  const mask = () => new Int32Array(W);
  const q = mask(); const star = mask(); const any = mask(); const dirs = mask(); const skip = mask();
  // A character's places are listed once; its mask is made when a path first holds it, so the
  // memory is the characters the paths hold, never every character the glob does.
  const at = new Map();
  const js = [];
  toks.forEach((t, p) => {
    const w = Math.floor(p / B); const b = 1 << (p % B);
    if (t.k === 'L') { if (!at.has(t.c)) at.set(t.c, []); at.get(t.c).push(p); }
    else if (t.k === 'Q') q[w] |= b;
    else if (t.k === 'S') star[w] |= b;
    else if (t.k === 'A') any[w] |= b;
    else if (t.k === 'D') dirs[w] |= b;
    else js.push({ j: t, w, b, ow: Math.floor((p + 1) / B), ob: 1 << ((p + 1) % B) });
    if (t.k === 'S' || t.k === 'A' || t.k === 'D') skip[w] |= b;
  });
  const none = mask();
  const made = new Map();
  const ascii = new Array(128).fill(null);
  const litOf = (code, c) => {
    let v = made.get(c);
    if (v) return v;
    const ps = at.get(c);
    if (!ps) { if (code < 128) ascii[code] = none; return none; }
    v = mask();
    for (const p of ps) v[Math.floor(p / B)] |= 1 << (p % B);
    made.set(c, v);
    if (code < 128) ascii[code] = v;
    return v;
  };
  const endW = Math.floor(m / B); const endB = 1 << (m % B);
  let pl = mask(); let np = mask(); const ins = mask();
  // The words holding a live place, in order; only they and the word after each are walked, so a
  // glob whose live places stay few costs a few numbers per character however long it is, even
  // with a place held at its start (a leading `**`) and another far ahead.
  const act = new Int32Array(W); let nAct = 0;
  const nxt = new Int32Array(W + 1); const seen = new Uint8Array(W);
  // From word w on, a run of wildcards reaches forward: the carry is followed past the given words.
  const closeAt = (x, w) => {
    let carry = 0;
    for (; w < W; w++) {
      let v = x[w] | carry;
      for (;;) { const add = ((v & skip[w]) << 1) & FULL; if (!(add & ~v)) break; v |= add; }
      x[w] = v;
      carry = ((v & skip[w]) >>> (B - 1)) & 1;
      if (!carry) return w;
    }
    return W - 1;
  };
  // Words a closure from w reached that now hold a place are listed (the list is put in order after).
  const enlist = (w, e) => { for (let x = w; x <= e; x++) { ins[x] |= pl[x] & dirs[x]; if ((pl[x] | ins[x]) && !seen[x]) { seen[x] = 1; act[nAct++] = x; } } };
  return (s) => {
    pl.fill(0); np.fill(0); ins.fill(0); seen.fill(0); nAct = 0;
    pl[0] = 1;
    const e0 = closeAt(pl, 0);
    for (let w = 0; w <= e0; w++) ins[w] = pl[w] & dirs[w];
    for (let w = 0; w <= e0; w++) if (pl[w] | ins[w]) { seen[w] = 1; act[nAct++] = w; }
    const st = js.length ? pieceState(js) : null;
    let due = -1;
    for (let i = 0; ; i++) {
      if (st) {
        let came = false;
        for (let k = 0; k < js.length; k++) {
          const x = st[k];
          if (x.h < x.due.length && x.due[x.h] === i) { x.h++; const j = js[k]; pl[j.ow] |= j.ob; enlist(j.ow, closeAt(pl, j.ow)); came = true; }
        }
        if (came) act.subarray(0, nAct).sort();
        for (let k = 0; k < js.length; k++) {
          const j = js[k];
          if ((pl[j.w] & j.b) && fits(j.j, st[k], s, i)) { const t = i + j.j.len; st[k].due.push(t); if (t > due) due = t; }
        }
      }
      if (i === s.length) break;
      const code = s.charCodeAt(i);
      const lineEnd = code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
      const slash = code === 47;
      const l = (code < 128 && ascii[code]) || litOf(code, s[i]);
      // The words to walk: each live word and the one after it, in order.
      let n = 0;
      for (let k = 0; k < nAct; k++) {
        const w = act[k];
        if (!n || nxt[n - 1] < w) nxt[n++] = w;
        if (w + 1 < W && nxt[n - 1] < w + 1) nxt[n++] = w + 1;
      }
      let live = 0; let prev = -2; let carry = 0;
      for (let k = 0; k < n; k++) {
        const w = nxt[k];
        if (w !== prev + 1) carry = 0;
        const tw = (pl[w] & (l[w] | (slash ? 0 : q[w]))) | (slash ? ins[w] : 0);
        let v = ((tw << 1) & FULL) | carry;
        carry = (tw >>> (B - 1)) & 1;
        if (!slash) v |= pl[w] & star[w];
        if (!lineEnd) v |= pl[w] & any[w];
        np[w] = v;
        live |= v | (lineEnd ? 0 : ins[w]);
        prev = w;
      }
      if (!live && due <= i) return false;
      // Close each run of walked words; a closure may carry past the last of them.
      let ends = -1;
      for (let k = 0; k < n; k++) { const w = nxt[k]; if (w > ends) ends = closeAt(np, w); }
      // The old places are cleared where they were; the new live words are listed in order.
      for (let k = 0; k < nAct; k++) { pl[act[k]] = 0; seen[act[k]] = 0; }
      const swap = pl; pl = np; np = swap;
      nAct = 0;
      // Words that may hold a place now: the walked ones and those a closure reached.
      for (let k = 0; k < n; k++) {
        const w = nxt[k];
        ins[w] = (lineEnd ? 0 : ins[w]) | (pl[w] & dirs[w]);
        if ((pl[w] | ins[w]) && !seen[w]) { seen[w] = 1; act[nAct++] = w; }
        const stop = k + 1 < n ? nxt[k + 1] - 1 : ends;
        for (let x = w + 1; x <= Math.min(stop, ends); x++) {
          ins[x] = (lineEnd ? 0 : ins[x]) | (pl[x] & dirs[x]);
          if ((pl[x] | ins[x]) && !seen[x]) { seen[x] = 1; act[nAct++] = x; }
        }
      }
    }
    return (pl[endW] & endB) !== 0;
  };
}

// Paths no rules file can demote: rewriting them is how an agent would grant itself authority. Only
// a permission typed for the path itself reaches them, never a change's approved scope.
const PROTECTED = [FILE, '.git/devanity/**'].map((glob) => ({ glob, re: globToRegExp(glob) }));

// Specificity: literal characters win over wildcards; ties go to the later declaration.
function specificity(glob) { return glob.replace(/\*+|\?/g, '').length; }

function validate(raw) {
  const errors = [];
  const bad = (m) => errors.push(m);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['rules must be a JSON object'];
  if (raw.version !== 1) bad('version must be 1');
  // The same closed shape as reference/rules.schema.json: an unknown key is a typo or a field this
  // loader would silently ignore.
  const known = (obj, keys, where) => { for (const k of Object.keys(obj || {})) if (!keys.includes(k)) bad(`${where}: unknown key "${k}"`); };
  known(raw, ['version', 'defaults', 'paths', 'tests', 'commands', 'autonomy', 'verifiers'], 'rules');
  if (raw.verifiers !== undefined && !(Array.isArray(raw.verifiers) && raw.verifiers.every((g) => typeof g === 'string' && g.trim()))) bad('verifiers must be an array of non-empty globs');
  const checkTier = (t, where) => { if (t !== undefined && !TIERS.includes(t)) bad(`${where}: tier must be one of ${TIERS.join('|')}`); };
  const checkAuth = (a, where, allowed = AUTHORITIES) => { if (a !== undefined && !allowed.includes(a)) bad(`${where}: authority must be one of ${allowed.join('|')}`); };
  if (raw.defaults !== undefined) {
    if (!raw.defaults || typeof raw.defaults !== 'object') bad('defaults must be an object');
    else {
      known(raw.defaults, ['tier', 'authority'], 'defaults');
      checkTier(raw.defaults.tier, 'defaults'); checkAuth(raw.defaults.authority, 'defaults');
      if (raw.defaults.tier === 'trivial') bad('defaults: tier trivial covers instruction files (CLAUDE.md); an instruction file is never trivial');
    }
  }
  const principleIds = new Map();
  if (raw.paths !== undefined) {
    if (!raw.paths || typeof raw.paths !== 'object' || Array.isArray(raw.paths)) bad('paths must be an object of glob → rule');
    else for (const [glob, rule] of Object.entries(raw.paths)) {
      if (!rule || typeof rule !== 'object') { bad(`paths["${glob}"] must be an object`); continue; }
      // No hook ever applied a per-path authority; name where command authority is set instead.
      const { authority, ...fields } = rule;
      if (authority !== undefined) bad(`paths["${glob}"]: a path carries no authority; command authority is set per session (defaults.authority, autonomy.authority) and per command (commands)`);
      known(fields, ['tier', 'check', 'delta', 'purpose', 'invariants', 'core', 'write'], `paths["${glob}"]`);
      if (rule.write !== undefined && !WRITES.includes(rule.write)) bad(`paths["${glob}"].write must be one of ${WRITES.join('|')}`);
      // An oracle is a check: without one there is nothing to stand in for the permission.
      else if (rule.write === 'oracle' && !(typeof rule.check === 'string' && rule.check.trim())) bad(`paths["${glob}"]: write oracle needs a check on the same entry`);
      checkTier(rule.tier, `paths["${glob}"]`);
      if (rule.tier === 'trivial') {
        const re = globToRegExp(glob);
        const hit = INSTRUCTION_SAMPLES.find((f) => re.test(f));
        if (hit) bad(`paths["${glob}"]: tier trivial covers instruction files (${hit}); an instruction file is never trivial`);
      }
      if (rule.check !== undefined && (typeof rule.check !== 'string' || !rule.check.trim())) bad(`paths["${glob}"].check must be a non-empty string`);
      // The map: what the path is, and what never changes there.
      if (rule.purpose !== undefined && !(typeof rule.purpose === 'string' && rule.purpose.trim() && rule.purpose.length <= PURPOSE_MAX)) bad(`paths["${glob}"].purpose must be a non-empty string of at most ${PURPOSE_MAX} characters`);
      if (rule.invariants !== undefined) {
        if (!Array.isArray(rule.invariants)) bad(`paths["${glob}"].invariants must be an array of non-empty strings or principle objects`);
        else rule.invariants.forEach((v, i) => {
          if (typeof v === 'string') { if (!v.trim()) bad(`paths["${glob}"].invariants[${i}] must be a non-empty string`); return; }
          // A principle (A2.1): a rule with an id and a provenance, so a decision that recurs can
          // be derived instead of asked again. `from` names the decisions it was induced from;
          // `declared` marks one a human wrote directly. One id means one rule, map-wide.
          if (!v || typeof v !== 'object' || Array.isArray(v)) { bad(`paths["${glob}"].invariants[${i}] must be a string or a principle object`); return; }
          const where = `paths["${glob}"].invariants[${i}]`;
          known(v, ['id', 'rule', 'kind', 'from', 'check', 'declared'], where);
          if (!(typeof v.id === 'string' && /^\S+$/.test(v.id))) bad(`${where}.id must be a non-empty token`);
          if (!(typeof v.rule === 'string' && v.rule.trim())) bad(`${where}.rule must be a non-empty string`);
          if (v.kind !== undefined && !(typeof v.kind === 'string' && v.kind.trim())) bad(`${where}.kind must be a non-empty string`);
          if (v.kind === 'order' && rule.invariants.slice(0, i).some((w) => w && w.kind === 'order')) bad(`${where}: an area holds one order; extend the first`);
          if (v.kind === 'order' && typeof v.rule === 'string' && !orderDrivers(v.rule)) bad(`${where}: an order ranks two drivers or more, each once ("correctness > simplicity > speed")`);
          if (v.check !== undefined && !(typeof v.check === 'string' && v.check.trim())) bad(`${where}.check must be a non-empty string`);
          if (v.declared !== undefined && typeof v.declared !== 'boolean') bad(`${where}.declared must be true or false`);
          const derived = Array.isArray(v.from) && v.from.length > 0 && v.from.every((f) => typeof f === 'string' && f.trim());
          if (v.from !== undefined && !derived) bad(`${where}.from must be a non-empty array of decision ids`);
          if (!derived && v.declared !== true) bad(`${where}: a principle names the decisions it comes from (from: [...]) or is declared: true`);
          if (typeof v.id === 'string') {
            const seen = principleIds.get(v.id);
            if (seen) bad(`principle ${v.id} is declared twice (${seen} and ${where}); one id, one rule, one place`);
            else principleIds.set(v.id, where);
          }
        });
      }
      if (rule.core !== undefined && typeof rule.core !== 'boolean') bad(`paths["${glob}"].core must be true or false`);
      if (rule.delta !== undefined && (!rule.delta || typeof rule.delta !== 'object' || Array.isArray(rule.delta))) bad(`paths["${glob}"].delta must be an object {files?, lines?}`);
      else if (rule.delta !== undefined) {
        known(rule.delta, ['files', 'lines', 'entropy'], `paths["${glob}"].delta`);
        for (const k of ['files', 'lines']) if (rule.delta[k] !== undefined && !(Number.isInteger(rule.delta[k]) && rule.delta[k] >= 1)) bad(`paths["${glob}"].delta.${k} must be an integer >= 1`);
        // The entropy ratchet (A3.3): the reference CI job fails a change that leaves this glob with
        // more duplication, suppressions or casts than its base had. Opt-in, one value.
        if (rule.delta.entropy !== undefined && rule.delta.entropy !== 'ratchet') bad(`paths["${glob}"].delta.entropy must be "ratchet"`);
      }
    }
  }
  if (raw.tests !== undefined && !(Array.isArray(raw.tests) && raw.tests.every((t) => typeof t === 'string' && t.trim()))) bad('tests must be an array of non-empty globs');
  if (raw.commands !== undefined) {
    if (!raw.commands || typeof raw.commands !== 'object' || Array.isArray(raw.commands)) bad('commands must be an object of regex → authority');
    else for (const [re, a] of Object.entries(raw.commands)) {
      try { new RegExp(re); } catch (e) { bad(`commands["${re}"] is not a valid regular expression`); }
      checkAuth(a, `commands["${re}"]`);
    }
  }
  if (raw.autonomy !== undefined) {
    if (!raw.autonomy || typeof raw.autonomy !== 'object') bad('autonomy must be an object');
    else {
      checkAuth(raw.autonomy.authority, 'autonomy', AUTONOMY_AUTHORITIES);
      known(raw.autonomy, ['authority', 'high-risk', 'irreversible'], 'autonomy');
      if (raw.autonomy['high-risk'] !== undefined && raw.autonomy['high-risk'] !== 'queue') bad('autonomy.high-risk can only be "queue"');
      if (raw.autonomy.irreversible !== undefined && !['queue', 'default'].includes(raw.autonomy.irreversible)) bad('autonomy.irreversible must be queue|default');
    }
  }
  return errors;
}

function normalize(raw) {
  const paths = Object.entries(raw.paths || {}).map(([glob, rule], order) => ({
    glob, rule, order, re: globToRegExp(glob), spec: specificity(glob),
  }));
  return {
    defaults: { tier: 'normal', authority: 'commit', ...(raw.defaults || {}) },
    paths,
    tests: (raw.tests && raw.tests.length ? raw.tests : DEFAULT_TESTS).map((g) => ({ glob: g, re: globToRegExp(g) })),
    commands: { ...BUILTIN_COMMANDS, ...(raw.commands || {}) },
    autonomy: { authority: 'prepare', 'high-risk': 'queue', irreversible: 'queue', ...(raw.autonomy || {}) },
  };
}

// Loads <root>/devanity.rules.json. Returns {present, errors, rules, file}; `rules` is always
// usable (defaults when absent or invalid) so a caller never branches on undefined.
function loadRules(root) {
  const file = path.join(root || process.cwd(), FILE);
  if (!fs.existsSync(file)) return { present: false, errors: [], rules: normalize({ version: 1 }), file };
  // Read only as a file: a directory or a pipe is a map that does not read, said as an error like
  // any other, never thrown and never waited on. No size is refused here: a map that loaded keeps
  // loading, since a map that does not load is one the guard cannot hold anything to.
  let text;
  try {
    if (!fs.statSync(file).isFile()) throw new Error('not a file');
    text = fs.readFileSync(file, 'utf8');
  } catch (e) { return { present: true, errors: [`${FILE} could not be read: ${e.message}`], rules: normalize({ version: 1 }), file }; }
  return { ...parseRules(text), file };
}

// The same result from the file's text (the Stop oracle reads the rules committed at HEAD).
function parseRules(text) {
  let raw;
  try { raw = JSON.parse(stripBom(text)); }
  catch (e) { return { present: true, errors: [`${FILE} is not valid JSON: ${e.message}`], rules: normalize({ version: 1 }) }; }
  const errors = validate(raw);
  return { present: true, errors, rules: normalize(errors.length ? { version: 1 } : raw), raw: errors.length ? null : raw };
}

// Repository-relative POSIX path, or null when the path is outside the root.
function relPath(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(root, target)).split(path.sep).join('/');
  if (!rel || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return null;
  return rel;
}

// The rule for one path: the most specific matching glob, ties to the later declaration,
// defaults filled in. Always returns {tier, authority, check?, delta?, glob?}.
function ruleFor(rules, rel) {
  let best = null;
  for (const p of rules.paths) {
    if (!p.re.test(rel)) continue;
    if (!best || p.spec > best.spec || (p.spec === best.spec && p.order > best.order)) best = p;
  }
  return { tier: rules.defaults.tier, ...(best ? best.rule : {}), glob: best ? best.glob : null };
}

// Whether a declared path (a glob, an exact path or a directory prefix) covers `rel`: the one
// reading the guard, the ledger and the oracle share.
function globCovers(glob, rel) {
  return globToRegExp(glob).test(rel) || rel === glob || rel.startsWith(glob.replace(/\/?$/, '/'));
}

// ---- a declared scope against the map ------------------------------------------------------------
// A change's `scope:` as the globs it names.
function scopeGlobs(scope) {
  return String(scope || '').split(/[,\s]+/).filter(Boolean);
}

// Two globs compared segment by segment. `**` alone in a segment is zero or more segments before a
// `/`, one or more at the end; anything else is one segment. A glob this reading cannot follow (a
// `**` glued to text, too many segments or `**`) is never taken for narrow: `globWithin` says no,
// `globsMeet` says yes.
const SCOPE_SEGMENTS_MAX = 32;
const SCOPE_DEEP_MAX = 4;
const wild = (s) => /[*?]/.test(s);
function segments(glob) {
  const segs = String(glob).split('/');
  const ok = segs.length <= SCOPE_SEGMENTS_MAX && segs.filter((s) => s === '**').length <= SCOPE_DEEP_MAX && !segs.some((s) => s !== '**' && s.includes('**'));
  return ok ? segs : null;
}
function within(a, b) {
  if (!b.length) return !a.length;
  if (b[0] === '**') return b.length === 1 ? a.length > 0 : within(a, b.slice(1)) || (a.length > 0 && within(a.slice(1), b));
  if (!a.length || a[0] === '**') return false;
  const seg = b[0] === '*' || (wild(a[0]) ? a[0] === b[0] : globToRegExp(b[0]).test(a[0]));   // two patterns: the same text, or no
  return seg && within(a.slice(1), b.slice(1));
}
function meets(a, b) {
  if (!a.length || !b.length) return !a.length && !b.length;
  if (a[0] !== '**' && b[0] === '**') return meets(b, a);
  if (a[0] === '**') return a.length === 1 || meets(a.slice(1), b) || meets(a, b.slice(1));
  const seg = wild(a[0]) ? (wild(b[0]) || globToRegExp(a[0]).test(b[0])) : globToRegExp(b[0]).test(a[0]);   // two patterns: maybe
  return seg && meets(a.slice(1), b.slice(1));
}
// Every path `inner` matches is matched by `outer`. Sound, not complete: false when it cannot tell.
// Whether this reading follows a glob at all; one it does not is compared some other way by the caller.
const globFollowed = (glob) => Boolean(segments(glob));
function globWithin(inner, outer) {
  const a = segments(inner); const b = segments(outer);
  return Boolean(a && b) && within(a, b);
}
// Some path may match both. Complete, not sound: true when it cannot tell.
function globsMeet(g, h) {
  const a = segments(g); const b = segments(h);
  return !(a && b) || meets(a, b);
}

// What a declared scope reaches in the map's high-risk tier, glob by glob: `areas` are the globs
// inside one high-risk entry (what approving the scope grants there), `wide` the ones that may
// reach an entry without staying inside any (what `/devanity go` refuses). A name with no wildcard
// covers itself and what is under it (globCovers), so both readings are judged.
// An entry with no tier has the default's. Under a high-risk default every unmapped path is high-risk
// too, so a glob is narrow only inside an explicit high-risk entry.
// The guard also reads any declared path as a prefix (globCovers), wildcard or not: both readings are judged.
function footprint(rules, globs) {
  const risky = rules.paths.filter((p) => (p.rule.tier || rules.defaults.tier) === 'high-risk').map((p) => p.glob);
  if (rules.defaults.tier === 'high-risk') risky.push('**');
  const areas = []; const wide = [];
  for (const glob of globs) {
    const forms = [glob.replace(/\/+$/, '') || glob, glob.replace(/\/*$/, '/**')];
    // Granted, a glob reaches every high-risk entry it meets; it is narrow only when each reading
    // that meets one sits inside one. All the entries it reaches are listed.
    const reached = new Set(); let over = null;
    for (const f of forms) {
      const met = risky.filter((e) => globsMeet(f, e));
      if (!met.length) continue;
      if (!risky.some((e) => e !== '**' && globWithin(f, e))) { over = over || met[0]; continue; }
      met.filter((e) => e !== '**').forEach((e) => reached.add(e));
    }
    if (over) wide.push({ glob, area: over });
    else for (const area of reached) areas.push({ glob, area });
  }
  return { areas, wide };
}

// An order of drivers (FASE-B §3.5, `kind: order`): "a > b > c", two or more, each once; null otherwise.
function orderDrivers(rule) {
  const d = String(rule).split('>').map((x) => x.trim());
  // a driver is a name of a few words, so prose with a `>` in it ("latency > 2s") is no order
  return d.length >= 2 && d.every((x) => /^[A-Za-z][A-Za-z' -]*$/.test(x) && x.split(/\s+/).length <= 4) && new Set(d.map((x) => x.toLowerCase())).size === d.length ? d : null;
}

// Two orders made one: the union of their rankings, sorted. A cycle contradicts; two drivers neither
// ranks against the other leave it unplaced (a total order or nothing: a guess would decide a trade).
function mergeOrder(existing, added) {
  const key = (x) => x.toLowerCase();
  const name = new Map(); const after = new Map(); const indeg = new Map();
  for (const chain of [existing, added]) for (const x of chain) if (!name.has(key(x))) { name.set(key(x), x); after.set(key(x), new Set()); indeg.set(key(x), 0); }
  for (const chain of [existing, added]) for (let i = 1; i < chain.length; i++) {
    const a = key(chain[i - 1]); const b = key(chain[i]);
    if (!after.get(a).has(b)) { after.get(a).add(b); indeg.set(b, indeg.get(b) + 1); }
  }
  const order = [];
  while (order.length < name.size) {
    const free = [...indeg].filter(([k, v]) => v === 0 && !order.includes(k)).map(([k]) => k);
    if (!free.length) return { cycle: true };
    if (free.length > 1) return { unranked: free.slice(0, 2).map((k) => name.get(k)) };
    order.push(free[0]);
    for (const b of after.get(free[0])) indeg.set(b, indeg.get(b) - 1);
  }
  return { order: order.map((k) => name.get(k)) };
}

// An invariant as the model and the human read it: a string as written, a principle as `id: rule`.
function invariantText(inv) {
  return inv && typeof inv === 'object' ? `${inv.id}: ${inv.rule}` : String(inv);
}

// ---- who certifies (FASE-C, C1) -------------------------------------------------------------------
// The paths of a change whose proof needs a probe: those the map reads as high-risk, unless a human
// declared there that the tests stand in (`write: oracle`, FASE-B), where the check is the certifier.
function unprobedPaths(rules, paths) {
  return paths.filter((rel) => { const r = ruleFor(rules, rel); return r.tier === 'high-risk' && r.write !== 'oracle'; });
}

// How many probes a proof's `probes:` field says ran (`<run>/<survived>`); none when it says nothing.
// deferred: the count is the author's own line, so a typed `7/7` passes; the verifier's signed
// attestation replaces it as the evidence once C-3's CI key exists.
function probesRun(value) {
  const m = /^\s*(\d+)\s*\/\s*\d+/.exec(String(value == null ? '' : value));
  return m ? parseInt(m[1], 10) : 0;
}

function isTestPath(rules, rel) {
  const base = rel.split('/').pop();
  return rules.tests.some((t) => t.re.test(rel) || (!t.glob.includes('/') && t.re.test(base)));
}

// ---- what a Bash command runs -------------------------------------------------------------------
// The simple commands a shell runs for `src`: {commands, dynamic}. Each command is {op, words, at,
// writes, reads, shown}: a word's `value` is its text without quotes, `at` the index of the command
// word (past assignments and runners like sudo), `writes`/`reads` the files of its `>`/`<`
// redirects, and `shown` the command with each quoted part as "" (a quoted argument is data, not a
// command word). Comments are dropped; `$( )`, backticks, `<( )`, `>( )` and the substitutions of an
// unquoted heredoc run (shown as `$_`, a word a path can hold: `$(pwd)/deploy.sh`). Precision only ever removes data: a command that hands data, or a file this
// command wrote, to an interpreter (a shell's -c, stdin or `<`, eval, source, ssh, a container's
// shell) runs what no reader can follow, so the input is `dynamic`: every datum is read as commands
// too, and the patterns read the raw text. Lenient: an unterminated quote, substitution or heredoc
// ends with the text. Bounded: past MAX_DEPTH nested readings, or once re-reading costs WORK times
// the input, the rest counts as raw text, so a hook never runs past its budget.
const SHELL = /^(?:ba|z|da|k)?sh$/;
const SHELL_VALUED = /^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/;   // -o pipefail, -eo pipefail, -euxo pipefail
// Commands that print their own arguments: a substitution of them prints this command's text.
const PRINTERS = new Set(['echo', 'printf']);
// A word that is one substitution and nothing else: `"$(pyenv init -)"`.
const ONLY_SUB = /^(?:\$\([\s\S]*\)|`[\s\S]*`)$/;
// Words that open or close a compound command: the command proper is the word after them.
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'case', 'esac', '!', '{', '}']);
// Words that run the command after them: [options that take a value, operands before the command].
// (combined flags: the last letter takes the value, as in `sudo -iu app`)
const PREFIXES = new Map([['sudo', [/^-[A-Za-z]*[ugCDhpRrT]$/, 0]], ['env', [/^-[uCS]$/, 0]], ['nice', [/^-n$/, 0]], ['exec', [/^-a$/, 0]],
  ['timeout', [/^-[sk]$/, 1]], ['time', [null, 0]], ['nohup', [null, 0]]]);
// Commands that run text as a script: eval, ssh's remote side, a trap, a scheduled job, another
// user's shell, a repeated command. (`source`/`.` run a file, as a shell does its operand.)
const INTERPRETERS = new Set(['eval', 'trap', 'at', 'batch', 'su', 'watch', 'parallel', 'script']);
const SSH_VALUED = /^-[bcDEeFIiJLlmOopQRSWw]$/;
// Runners: commands that run another command, and where that command's word is. A shell or ssh
// there runs; anywhere else it is an argument (`shellcheck -s bash`, `rsync -e ssh`, `which bash`).
const skipOpts = (v, i, valued) => {
  let k = i + 1;
  while (k < v.length && v[k].startsWith('-') && v[k] !== '--') k += valued && valued.test(v[k]) ? 2 : 1;
  return v[k] === '--' ? k + 1 : k;
};
const inContainer = (v, i) => {   // docker|podman [compose] exec|run [opts] CONTAINER|IMAGE cmd: a shell or ssh there is its command
  const e = v.findIndex((a, k) => k > i && (a === 'exec' || a === 'run'));
  return e < 0 ? -1 : v.findIndex((a, k) => k > e && (SHELL.test(base(a)) || base(a) === 'ssh') && v[k - 1] !== '--entrypoint');
};
const RUNNERS = {
  xargs: (v, i) => skipOpts(v, i, /^-[IdEaLnPs]$|^--(?:delimiter|eof|arg-file|max-lines|max-args|max-procs|max-chars|replace)$/),
  stdbuf: (v, i) => skipOpts(v, i, /^-[ioe]$/),
  setsid: (v, i) => skipOpts(v, i, null),
  unbuffer: (v, i) => skipOpts(v, i, null),
  busybox: (v, i) => skipOpts(v, i, null),
  ionice: (v, i) => skipOpts(v, i, /^-[cnp]$/),
  doas: (v, i) => skipOpts(v, i, /^-[uC]$/),
  runuser: (v, i) => skipOpts(v, i, /^-[ug]$/),
  flock: (v, i) => skipOpts(v, i, /^-[wE]$|^--(?:timeout|conflict-exit-code)$/) + 1,
  chroot: (v, i) => skipOpts(v, i, null) + 1,
  find: (v, i) => { const e = v.findIndex((a, k) => k > i && /^-(?:exec|execdir|ok|okdir)$/.test(a)); return e < 0 ? -1 : e + 1; },
  docker: inContainer,
  podman: inContainer,
  kubectl: (v, i) => { const d = v.indexOf('--', i); return d < 0 ? -1 : d + 1; },
};
// The index of the command a runner at `at` runs, through runners and prefixes; -1 when none.
function runnedAt(v, at) {
  let k = at;
  for (let hops = 0; RUNNERS[base(v[k])] && hops < MAX_DEPTH; hops++) {
    const n = RUNNERS[base(v[k])](v, k);
    if (n < 0 || n >= v.length) return -1;
    k = n + commandAt(v.slice(n));
  }
  return k === at || k >= v.length ? -1 : k;
}
const MAX_DEPTH = 16;
const WORK = 4;
const REDIRECT = /(?:\d*|&)(<<<|<<-|<<|<&|<|>>|>\||>&|>|&>>|&>)/y;
const base = (v) => String(v || '').split('/').pop();

// The guard asks twice per command (authority, then writes): the last reading is kept.
let lastRead = { text: null, result: null };
function shellCommands(src) {
  const text = String(src || '');
  if (lastRead.text === text) return lastRead.result;
  const out = [];
  out.data = [];          // what quotes, heredocs and here-strings hold
  out.depth = 0; out.work = 0; out.budget = WORK * text.length + 4096;
  parseShell(text, 0, false, out);
  // a file this command wrote, run by name from wherever (`cd d && bash x.sh`, `mv x.sh d/ && d/x.sh`),
  // or under the name a copy, move, install or link of it gives it
  const written = new Set(out.flatMap((c) => c.files.map(base)));
  for (const c of out) {
    const v = c.words.map((x) => x.value);
    if (!['cp', 'mv', 'install', 'ln'].includes(base(v[c.at]))) continue;
    const ops = v.slice(c.at + 1).filter((a) => !a.startsWith('-'));
    const dest = ops.pop();
    if (ops.some((o) => written.has(base(o)))) { written.add(base(dest)); ops.forEach((o) => written.add(base(o))); }
  }
  // a substitution uses this command's text: a printer of its arguments, input, quoted text, a written file
  const ownText = (c) => PRINTERS.has(base((c.words[c.at] || {}).value)) || c.reads.length || c.op === '|' || c.op === '|&'
    || c.words.some((x) => x.quoted || written.has(base(x.value)));
  const dynamic = out.some((c) => c.interprets || (c.script && written.has(base(c.script))) || (c.printedBy && (!c.printedBy.length || c.printedBy.some(ownText))));
  // `\n` as printf and echo -e print it: data handed to a shell runs line by line
  if (dynamic) for (const d of out.data.slice()) parseShell(d.replace(/\\n/g, '\n'), 0, false, out);
  // ssh runs on another host: its remote command is read as a command, and an ssh that runs
  // something from this command (a remote command, or input it is given) makes the command count
  // raw, every datum read as a command: for the authority patterns only, never as a local write
  const runsRemote = out.some((c) => c.ssh && (c.remote || c.reads.length || c.op === '|' || c.op === '|&'));
  const remote = [...out.filter((c) => c.remote).map((c) => c.remote), ...(runsRemote ? [...new Set(out.data)].map((d) => d.replace(/\\n/g, '\n')) : [])];
  const result = { dynamic: dynamic || runsRemote, remote, commands: out.map(({ op, words, at, writes, reads, shown }) => ({ op, words, at, writes, reads, shown })) };
  lastRead = { text, result };
  return result;
}

// Index of the command word in a simple command's values: past assignments and runners like sudo.
function commandAt(v) {
  let k = 0;
  for (;;) {
    while (k < v.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(v[k])) k++;
    const name = base(v[k]);   // `/usr/bin/env bash` as `env bash`
    if (name === 'command' && !/^-[vV]$/.test(v[k + 1] || '')) { k++; while (/^-p$/.test(v[k] || '')) k++; continue; }   // `command -v x` names x
    if (!PREFIXES.has(name)) return k;
    const [valued, operands] = PREFIXES.get(name); k++;
    while (k < v.length && v[k].startsWith('-')) k += valued && valued.test(v[k]) ? 2 : 1;
    k += operands;
  }
}

// A shell's arguments after its name at j: its -c script, whether it only checks syntax (-n),
// reads its script from stdin (-s, `-`, or no operand), or runs a file.
function shellArgs(v, j) {
  let noexec = false; let stdin = false;
  for (let k = j + 1; k < v.length; k++) {
    const a = v[k];
    if (SHELL_VALUED.test(a)) { k++; continue; }
    if (a === '--') return { noexec, stdin: stdin || !v[k + 1], operand: v[k + 1] || null };
    if (a === '-') return { noexec, stdin: true, operand: null };
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return { noexec: noexec || a.includes('n'), script: k + 1 };
    if (/^[-+]./.test(a)) { if (/^-[A-Za-z]*n/.test(a)) noexec = true; if (/^-[A-Za-z]*s/.test(a)) stdin = true; continue; }
    return { noexec, stdin, operand: a };
  }
  return { noexec, stdin: true, operand: null };
}

// The sources and destination of cp, install or mv (`-t DIR` or the last operand), past options
// that take a value wherever they stand (`install a b -m 644`). dest is null when none is named;
// `whole` when -T makes the destination itself the target, never a directory to copy into.
function copyTargets(args) {
  const t = args.findIndex((a) => a === '-t' || a.startsWith('--target-directory'));
  const operands = [];
  for (let k = 0; k < args.length; k++) {
    if (/^-[mogSt]$|^--(?:owner|group|mode|suffix|strip-program)$/.test(args[k])) { k++; continue; }
    if (!args[k].startsWith('-')) operands.push(args[k]);
  }
  const dest = t >= 0 ? (args[t].includes('=') ? args[t].split('=')[1] : args[t + 1]) || null : operands.pop() || null;
  const whole = args.some((a) => /^-[A-Za-z]*T[A-Za-z]*$|^--no-target-directory$/.test(a));
  return { sources: operands, dest, whole };
}

// How a finished command runs code: `interprets` when it hands a script to an interpreter,
// `script` the file it runs (its own path, or a shell's operand), `files` the files it writes.
function analyse(cmd) {
  const v = cmd.words.map((x) => x.value);
  const at = commandAt(v); const name = base(v[at]);
  cmd.at = at;
  const rest = v.slice(at + 1);
  // the files it writes: redirects, tee, a cp/install/mv destination (`cp /dev/stdin x.sh <<EOF`), dd of=
  const copied = ['cp', 'install', 'mv'].includes(name) ? copyTargets(rest).dest : null;
  cmd.files = [...cmd.writes, ...(name === 'tee' ? rest.filter((a) => !a.startsWith('-')) : []), ...(copied ? [copied] : []),
    ...(name === 'dd' ? rest.filter((a) => a.startsWith('of=')).map((a) => a.slice(3)) : [])];
  cmd.script = v[at];
  const fed = Boolean(cmd.reads.length || cmd.op === '|' || cmd.op === '|&');
  // `sudo -i`, `sudo -s` with no command: a root shell reading its script from what it is given
  if (at >= v.length && v.includes('sudo') && v.some((a) => /^-(?:[A-Za-z]*[is][A-Za-z]*|-login|-shell)$/.test(a))) { cmd.interprets = fed; return; }
  if (name === 'source' || name === '.') { cmd.script = rest[0]; cmd.interprets = /^(?:[<>]\(|\/dev\/(?:stdin|fd\/))/.test(rest[0] || ''); return; }
  // `eval "$(pyenv init -)"`, `bash -c "$(curl …)"`: the text is what a program on disk prints, as
  // unseen as a script on disk. Decided once the written files are known (shellCommands): it is
  // this command's text when the substitution uses anything of it.
  const printed = (words) => (words.length && words.every((x) => ONLY_SUB.test(x.value)) ? words.flatMap((x) => x.subs || []) : null);
  if (name === 'eval' && (cmd.printedBy = printed(cmd.words.slice(at + 1)))) return;
  const ran = runnedAt(v, at);
  const sshAt = name === 'ssh' ? at : ran >= 0 && base(v[ran]) === 'ssh' ? ran : -1;
  if (sshAt >= 0) {
    // runs on another host: its remote command, or the script it reads on stdin, counts for the
    // authority patterns and never as a local write
    let k = sshAt + 1;
    while (k < v.length && v[k].startsWith('-')) k += SSH_VALUED.test(v[k]) ? 2 : 1;
    cmd.ssh = true;
    // options may follow the host too (`ssh host -t cmd`), up to a `--`
    let r = k + 1;
    while (r < v.length && v[r].startsWith('-') && v[r] !== '--') r += SSH_VALUED.test(v[r]) ? 2 : 1;
    if (v[r] === '--') r++;
    if (r < v.length) cmd.remote = v.slice(r).join(' ');
    return;
  }
  if (INTERPRETERS.has(name) || v.slice(0, at).some((a) => /^(?:-S|--split-string)/.test(a))   // env -S splits its text into a command
    || (name === 'git' && (rest.some((a) => /^(?:-x|--exec)(?:=|$)/.test(a)) || /^bisect run\b/.test(rest.slice(0, 2).join(' '))))) { cmd.interprets = true; return; }
  // a shell at the command word, or the command a runner runs (`xargs bash`, `docker exec -i c sh`,
  // `find … -exec sh -c`): it runs its -c, its operand or its stdin
  const j = SHELL.test(name) ? at : ran >= 0 && SHELL.test(base(v[ran])) ? ran : -1;
  if (j < 0) return;
  const a = shellArgs(v, j);
  cmd.script = a.noexec ? null : a.operand;
  if (a.script !== undefined && (cmd.printedBy = printed(cmd.words.slice(a.script, a.script + 1)))) return;
  // after a runner, a shell runs its -c, or the input it is given (`echo x.sh | xargs bash`,
  // `docker exec -i c sh <<EOF`); its operand is a file, as at the command word; a last word
  // `bash` is a name (`direnv export bash`)
  if (j !== at) { cmd.interprets = !a.noexec && Boolean(a.script || (!a.operand && fed)); return; }
  cmd.interprets = !a.noexec && Boolean(a.script || a.stdin || cmd.reads.length || /^[<>]\(/.test(a.operand || ''));
}

// Reads `s` from `i` into `out`; with `inner`, stops after the `)` that closes a substitution.
// Returns the index where it stopped.
function parseShell(s, i, inner, out) {
  if (!inner) out.work += s.length - i + 64;   // a new text read, and its fixed cost (a `$( )` continues the one being read)
  if (out.depth >= MAX_DEPTH || out.work > out.budget) {
    // dynamic: the raw text counts for the patterns; a substitution is skipped to its `)`, so what
    // follows it is still read
    out.push({ op: ';', words: [], at: 0, writes: [], reads: [], files: [], shown: '', interprets: true });
    return inner ? closingParen(s, i) : s.length;
  }
  out.depth++;
  const end = readShell(s, i, inner, out);
  out.depth--;
  return end;
}

function readShell(s, i, inner, out) {
  let cmd = null; let word = null; let redirect = null; let op = ';'; let depth = 0;
  const heredocs = [];
  const w = () => (word = word || { value: '', shown: '', quoted: false });
  const startCmd = () => (cmd = cmd || { op, words: [], writes: [], reads: [] });
  const endWord = () => {
    if (!word) return;
    const r = redirect; redirect = null;
    if (word.quoted) out.data.push(word.value);
    if (!r) { if (word.quoted || (cmd && cmd.words.length) || !RESERVED.has(word.value)) startCmd().words.push(word); }
    else if (r === 'write') startCmd().writes.push(word.value);
    else if (r === 'in') startCmd().reads.push(word.value);
    else if (r === 'herestring') { startCmd().reads.push(''); out.data.push(word.value); }
    else { startCmd().reads.push(''); heredocs.push({ delim: word.value, strip: r === 'heredoc-', expand: !word.quoted }); }
    word = null;
  };
  const endCmd = (next) => {
    endWord(); redirect = null;
    if (cmd && (cmd.words.length || cmd.writes.length || cmd.reads.length)) {
      cmd.shown = [...cmd.words.map((x) => x.shown), ...cmd.writes.map((t) => `> ${t}`)].join(' ');
      analyse(cmd);
      out.push(cmd);
    }
    cmd = null; op = next;
  };
  // `$( )`, `<( )` and `>( )` from j (at the `(`): the commands inside, and the index after.
  const sub = (j) => { const from = out.length; const k = parseShell(s, j + 1, true, out); (w().subs = w().subs || []).push(...out.slice(from)); return k; };
  // A double-quoted string from j (at the `"`): its text into the word, and the index after.
  const dquote = (j) => {
    const x = w(); x.quoted = true; x.shown += '""';
    for (j++; j < s.length && s[j] !== '"'; j++) {
      if (s[j] === '\\') { j++; if (s[j] !== '\n') x.value += '$`"\\'.includes(s[j]) ? s[j] : `\\${s[j] || ''}`; }
      else if (s[j] === '$' && s[j + 1] === '(' && s[j + 2] === '(') { const k = arithEnd(s, j + 3); substitutionsIn(s.slice(j + 3, k), out); x.value += s.slice(j, k); j = k - 1; }
      else if (s[j] === '$' && s[j + 1] === '(') { const k = sub(j + 1); x.value += s.slice(j, k); j = k - 1; }
      else if (s[j] === '`') { const k = backtick(j); x.value += s.slice(j, k); j = k - 1; }
      else x.value += s[j];
    }
    return j + 1;
  };
  const backtick = (j) => {
    let k = j + 1;
    while (k < s.length && s[k] !== '`') k += s[k] === '\\' ? 2 : 1;
    parseShell(s.slice(j + 1, k).replace(/\\(.)/g, '$1'), 0, false, out);
    return k + 1;
  };

  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { endWord(); i++; }
    else if (c === '\n') {
      endCmd(';'); i++;
      for (const h of heredocs.splice(0)) {
        const lines = [];
        while (i < s.length) {
          const e = s.indexOf('\n', i); const line = s.slice(i, e < 0 ? s.length : e);
          // `EOF)` ends both the heredoc and the `$( )` it sits in
          if (inner && line.startsWith(h.delim) && /^\s*\)/.test(line.slice(h.delim.length))) { i += h.delim.length + line.slice(h.delim.length).indexOf(')'); break; }
          i = e < 0 ? s.length : e + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
          lines.push(line);
        }
        const body = lines.join('\n');
        out.data.push(body);
        if (h.expand) substitutionsIn(body, out);
      }
    } else if (c === '#' && !word) { const e = s.indexOf('\n', i); i = e < 0 ? s.length : e; }
    else if (c === ';') { endCmd(';'); i += s[i + 1] === ';' ? 2 : 1; }
    else if (c === '&' && s[i + 1] === '&') { endCmd('&&'); i += 2; }
    else if (c === '|' && s[i + 1] === '|') { endCmd('||'); i += 2; }
    else if (c === '|') { const both = s[i + 1] === '&'; endCmd(both ? '|&' : '|'); i += both ? 2 : 1; }
    else if (c === '&' && s[i + 1] !== '>') { endCmd('&'); i++; }
    else if (c === '(' && s[i + 1] === '(' && !word) { const k = arithEnd(s, i + 2); substitutionsIn(s.slice(i + 2, k), out); i = k; }   // `(( y = 1 << 2 ))`: arithmetic, no heredoc
    else if (c === '(' && !word) { if (cmd) endCmd(';'); depth++; i++; }   // `| ( … )` stays a pipe
    else if (c === ')') {
      if (depth) { endCmd(';'); depth--; i++; }
      else if (inner) { i++; break; }
      else { endCmd(';'); i++; }
    } else if (c === '<' && s[i + 1] === '<' && cmd && cmd.words.length && cmd.words[0].value === 'let') { const x = w(); x.value += '<<'; x.shown += '<<'; i += 2; }   // `let x=1<<2`: a shift
    else if ((c === '<' || c === '>') && s[i + 1] === '(') { const k = sub(i + 1); w().value += s.slice(i, k); w().shown += '$_'; i = k; }
    else if (c === '<' || c === '>' || (c === '&' && s[i + 1] === '>') || (/\d/.test(c) && !word && /^\d+[<>]/.test(s.slice(i, i + 12)))) {
      endWord();
      REDIRECT.lastIndex = i;
      const m = REDIRECT.exec(s);
      const tok = m[1]; i += m[0].length;
      if (tok === '<<<') redirect = 'herestring';
      else if (tok === '<<' || tok === '<<-') redirect = tok === '<<' ? 'heredoc' : 'heredoc-';
      else if (tok === '<' || tok === '<&') redirect = 'in';
      else if (tok === '>&' && /^[\d-]/.test(s[i] || '')) { i++; while (/\d/.test(s[i] || '')) i++; }   // a descriptor copy writes no file
      else redirect = 'write';
    } else if (c === "'") {
      const e = s.indexOf("'", i + 1); const stop = e < 0 ? s.length : e;
      const x = w(); x.value += s.slice(i + 1, stop); x.shown += '""'; x.quoted = true; i = stop + 1;
    } else if (c === '$' && s[i + 1] === "'") {
      let k = i + 2; while (k < s.length && s[k] !== "'") k += s[k] === '\\' ? 2 : 1;
      const x = w(); x.value += s.slice(i + 2, k); x.shown += '""'; x.quoted = true; i = k + 1;
    } else if (c === '"') i = dquote(i);
    else if (c === '$' && s[i + 1] === '[') { const e = s.indexOf(']', i); const k = e < 0 ? s.length : e + 1; substitutionsIn(s.slice(i + 2, k), out); w().value += s.slice(i, k); w().shown += '$_'; i = k; }   // `$[ ]`: arithmetic
    else if (c === '$' && s[i + 1] === '(' && s[i + 2] === '(') { const k = arithEnd(s, i + 3); substitutionsIn(s.slice(i + 3, k), out); w().value += s.slice(i, k); w().shown += '$_'; i = k; }
    else if (c === '$' && s[i + 1] === '(') { const k = sub(i + 1); w().value += s.slice(i, k); w().shown += '$_'; i = k; }
    else if (c === '$' && s[i + 1] === '{') { const e = s.indexOf('}', i); const stop = e < 0 ? s.length : e + 1; w().value += s.slice(i, stop); w().shown += s.slice(i, stop); i = stop; }
    else if (c === '`') { const k = backtick(i); w().value += s.slice(i, k); w().shown += '$_'; i = k; }
    else if (c === '\\') {
      if (s[i + 1] !== '\n') { const x = w(); x.value += s[i + 1] || ''; x.shown += '""'; x.quoted = true; }
      i += 2;
    } else { const x = w(); x.value += c; x.shown += c; i++; }
  }
  endCmd(';');
  return i;
}

// The index after the `))` that closes an arithmetic expression whose text starts at i; the end if none.
function arithEnd(s, i) {
  let depth = 2;
  for (let k = i; k < s.length; k++) if (s[k] === '(') depth++; else if (s[k] === ')' && --depth === 0) return k + 1;
  return s.length;
}

// The index after the `)` that closes the substitution open at i, quotes skipped; the end if none.
function closingParen(s, i) {
  let depth = 1;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') k++;
    else if (c === "'" || c === '"') { const e = s.indexOf(c, k + 1); k = e < 0 ? s.length : e; }
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return k + 1;
  }
  return s.length;
}

// `$( )` and backticks inside an unquoted heredoc body or an arithmetic expression: they run.
function substitutionsIn(body, out) {
  for (let j = 0; j < body.length; j++) {
    if (body[j] === '\\') j++;
    else if (body[j] === '$' && body[j + 1] === '(') j = parseShell(body, j + 2, true, out) - 1;
    else if (body[j] === '`') { const e = body.indexOf('`', j + 1); const stop = e < 0 ? body.length : e; parseShell(body.slice(j + 1, stop), 0, false, out); j = stop; }
  }
}

// The command as the shell runs it, for the `commands` patterns: each simple command after the
// operator that joins it to the one before, and again from its command word when runners or a
// quoted name come first (`sudo ./deploy.sh`, `"git" push`); a dynamic input adds its raw text.
function commandText(command, hops = 0, left = { work: String(command || '').length + 4096, root: String(command || '') }) {   // remote re-reads: once the input
  if (hops >= MAX_DEPTH) return String(command);   // ssh inside ssh: past the bound, the raw text
  const { dynamic, commands, remote } = shellCommands(command);
  const parts = [];
  commands.forEach((c, i) => {
    parts.push(i ? `${c.op} ${c.shown}` : c.shown);
    const head = c.words[c.at];
    if (head && (c.at > 0 || head.quoted)) parts.push(`; ${[head.value, ...c.words.slice(c.at + 1).map((x) => x.shown)].join(' ')}`);
  });
  if (dynamic) parts.push(`; ${String(command)}`);
  // one budget for every hop: past it, the whole command counts raw, once
  for (const r of remote) {
    if ((left.work -= r.length) >= 0) parts.push(`; ${commandText(r, hops + 1, left)}`);
    else if (!left.spent) { left.spent = true; parts.push(`; ${left.root}`); }
  }
  return parts.join(' ');
}

// The authority a Bash command needs (highest matching pattern), or null when none matches. The
// patterns read what the shell runs, so text that is data (`grep "git push" docs`, a heredoc
// written to a file, a comment) never matches.
function commandAuthority(rules, command) {
  let need = null;
  const text = commandText(command);
  for (const [re, a] of Object.entries(rules.commands)) {
    let hit = false;
    try { hit = new RegExp(re).test(text); } catch (e) { hit = false; }
    if (hit && (need === null || authorityRank(a) > authorityRank(need))) need = a;
  }
  return need;
}

module.exports = {
  orderDrivers,
  mergeOrder,
  AUTHORITIES, AUTONOMY_AUTHORITIES, FILE, PROTECTED, TIERS, WRITES,
  authorityRank, commandAuthority, copyTargets, footprint, globCovers, globFollowed, globToRegExp, globWithin, globsMeet, invariantText, isTestPath, loadRules, parseRules, probesRun, relPath, ruleFor, scopeGlobs, shellCommands, unprobedPaths, validate,
};
