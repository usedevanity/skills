#!/usr/bin/env node
'use strict';
// devanity — Stop hook: the proof oracle.
//
// Fires only when the last assistant message carries a `devanity-proof:` block. If that block
// claims VERIFIED, the oracle measures the claim instead of trusting it: the declared check must
// FAIL on a baseline (HEAD in a detached worktree, with the current test files overlaid) and PASS
// in the working tree. A claim the measurement does not support is rewritten to NOT_VERIFIED with
// the reason, recorded as `false_ready` in the ledger, and the end of the turn is blocked ONCE so
// the agent re-emits the corrected block (stop_hook_active tells us this is the second pass).
//
// What it never does: run when there is no block, police prose, block a claim it cannot measure
// (outside git, no check, guards recording), re-run an honest NOT_VERIFIED, or hang the session.
//
// The same pass persists a `devanity-contract:` block (the change's lifecycle phase) to
// contracts.jsonl. It is recorded, never measured or blocked; CONTRACT_KEYS below is its grammar.
//
// Host contract confirmed against Claude Code 2.1.281: the payload carries last_assistant_message,
// transcript_path, stop_hook_active, cwd, session_id; `{"decision":"block","reason":…}` on stdout
// with exit 0 blocks the stop; the host's own guidance is "check stop_hook_active in the input and
// return success while it's true".

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const crypto = require('crypto');

const rt = require('./devanity-runtime');
const rulesMod = require('./devanity-rules');
const state = require('./devanity-state');
const ledger = require('./devanity-ledger');
const sensor = require('./devanity-sensor');

// One budget, the host's: the `timeout` of the Stop entries in hooks.json, less the time to remove
// the baseline and answer. Past it the host cancels the hook and discards what it found, so the
// environment only shortens it (DEVANITY_ORACLE_TIMEOUT_MS).
const HOST_MARGIN_MS = 30000;
function budgetMs(env, file = path.join(__dirname, 'hooks.json')) {
  let host = NaN;
  try {
    const entries = JSON.parse(fs.readFileSync(file, 'utf8')).hooks;
    const own = (h) => String(h.command).includes(path.basename(__filename));   // its own entry, wherever it sits
    host = Math.min(...['Stop', 'SubagentStop'].flatMap((e) => entries[e]).flatMap((g) => g.hooks).filter(own).map((h) => h.timeout));
  } catch (e) { /* the old budget below */ }
  // An entry that cannot be read keeps what the entries held before they were read: a packaging error adds no time.
  const most = Math.max(1000, (Number.isFinite(host) && host > 0 ? host : 150) * 1000 - HOST_MARGIN_MS);
  const asked = parseInt(env.DEVANITY_ORACLE_TIMEOUT_MS, 10);
  return asked > 0 ? Math.max(1000, Math.min(asked, most)) : most;
}
const BLOCK_KEYS = ['contract', 'check', 'baseline', 'failed_before', 'passed_after', 'probes', 'status', 'pending', 'pending_decisions'];
// The lifecycle block, a compact projection of the Change Contract; persisted, never enforced.
const CONTRACT_KEYS = ['id', 'phase', 'intent', 'scope', 'forbidden', 'proof', 'pending', 'parent'];
const REASONS = {
  passedBefore: 'check passed before the fix (no oracle)',
  failsAfter: 'check fails after',
  noBaseline: 'no baseline',
  noCheck: 'no check',
  noDeclaredCheck: 'no declared check (devanity.rules.json at HEAD names none for the changed paths)',
  timeout: 'timeout',
  sharedTree: 'the tree is the session\'s to measure',
  oldTestChanged: 'old test changed',
  noProbe: 'no probe on a high-risk change',
  noSurfaceProbe: 'no probe on a new surface',
  noSurfaceReview: 'no review on a new surface',
  redeclared: 'the change declares what Balance reads it by',
};

// ---------------------------------------------------------------- the block

// The FIRST `<name>:` block in `text` whose keys are `keys`: {fields, start, end} or null.
// Tolerates any indentation, `key : value` spacing, CRLF, and a surrounding fence (the fence ends
// the block).
function findBlock(text, name, keys) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const startRe = new RegExp(`^\\s*${name}\\s*:\\s*$`);
  const start = lines.findIndex((l) => startRe.test(l));
  if (start < 0) return null;
  const fields = {};
  let end = start;
  const keyRe = new RegExp(`^\\s*(${keys.join('|')})\\s*:\\s*(.*?)\\s*$`);
  for (let i = start + 1; i < lines.length; i++) {
    const m = keyRe.exec(lines[i]);
    if (!m) break;
    if (!(m[1] in fields)) fields[m[1]] = m[2];
    end = i;
  }
  return { fields, start, end };
}

function findProofBlock(text) {
  const b = findBlock(text, 'devanity-proof', BLOCK_KEYS);
  if (b && b.fields.pending === undefined && b.fields.pending_decisions !== undefined) b.fields.pending = b.fields.pending_decisions;
  return b;
}

// The `devanity-contract:` block, with `phase` upper-cased. A block without an id or with a phase
// outside the lifecycle is not a contract and is ignored (null).
function findContractBlock(text) {
  const b = findBlock(text, 'devanity-contract', CONTRACT_KEYS);
  if (!b) return null;
  const id = String(b.fields.id || '').trim();
  const phase = String(b.fields.phase || '').trim().toUpperCase();
  if (!id || !ledger.CONTRACT_PHASES.includes(phase)) return null;
  b.fields.id = id;
  b.fields.phase = phase;
  return b;
}

// Appends the contract record: the block's seven fields, latest per id wins (see ledger.contracts).
// `[DECIDE]` blocks (reference/vocabulary.md, Decision): a blocking one becomes a pending decision
// carrying its question, options and recommendation, so the human who answers later, from
// `/devanity pending` or a new session, decides from the block and not from an id. Dormant ones
// may sleep and are not queued. Recorded by the agent, as pending: it authorizes nothing.
// Line-anchored and backtracking-free: the headline's prefix is matched, and its closing `**` is
// checked by string, so no line can make the Stop hook spin. Lines inside a code fence are examples;
// a fence closes only on its opener's character, at least as long, alone on the line (CommonMark).
// A block's fields are the indented lines right under it, up to the next headline: linear in the
// message, however many headlines it holds.
// Any `<letters>-<token>` id is recorded: a session that numbers its questions `D-111c` instead of
// `G-001` asked them all the same, and a question the parser drops is calibration lost in silence.
const DECIDE_HEAD = /^\s*-\s+\*\*\[DECIDE\]\[(blocking|provisional|dormant)\]\[([A-Z]{1,2}-[A-Za-z0-9_.-]{1,40})\]\[([a-z]+)\]/;
const DECIDE_ANY = /^\s*-\s+\*\*\[DECIDE\]/;   // a headline that reads as a decision but not as the form
const DECIDE_FIELD = /^\s+-\s+(axis|rule|decision|derivation|context|options|recommendation|acted|if undecided):/;
// A decision with a real id written where the form is not read (a code fence, a heading, a quote, a
// table, another kind of list item, mid-sentence): a
// template (`[<id>]`) is an example; an id is a question somebody meant to ask.
const DECIDE_MEANT = /\[DECIDE\]\[(?:blocking|provisional)\]\[([A-Z]{1,2}-[A-Za-z0-9_.-]{1,40})\]/g;
const meantIds = (line) => [...line.matchAll(DECIDE_MEANT)].map((m) => m[1]);   // every marker on the line
const DECIDE_LINE_MAX = 2000;
const DECIDE_FIELDS_MAX = 20;   // lines read under a headline: 10 until options could be nested items (one per line)
const DECIDE_PER_MESSAGE = 20;   // pending records one message may add; the rest are a flood, not questions
const FENCE_OPEN = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/;   // a backtick fence's info string holds no backtick
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
// A review's report (modes/review.md) opens with its verdict as a heading. The last one a message
// carries outside a code fence is the review it ends with; one in a fence or a quote is an example.
// Line-anchored and linear, like the decision headline above.
const VERDICT_HEAD = /^ {0,3}#{1,6} +Verdict +(PASS_WITH_ACCEPTED_RISK|PASS_WITH_FIXES|PASS|BLOCK|none)(?![\p{L}\p{N}_])/u;
const REVIEW_PASSES = new Set(['PASS', 'PASS_WITH_ACCEPTED_RISK']);
// A fence starts and ends within three spaces of the margin: a run further in is text of the block
// it sits in, and closes nothing.
const AT_MARGIN = /^ {0,3}\S/;
function findReview(text) {
  let fence = null;
  let verdict = null;
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    if (fence) {
      const c = AT_MARGIN.test(line) ? FENCE_CLOSE.exec(line) : null;
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
      continue;
    }
    const o = AT_MARGIN.test(line) ? FENCE_OPEN.exec(line) : null;
    if (o) { fence = o[1] || o[2]; continue; }
    const h = line.length <= DECIDE_LINE_MAX ? VERDICT_HEAD.exec(line) : null;
    if (h) verdict = h[1];
  }
  return verdict;
}

// A fix's report (modes/improve.md) opens each unit with `### Finding fixed [G-###] (Key: <Key>)`,
// or `[G-###, <Key>]`. The Keys it names outside a code fence, at the margin, are the findings the
// turn says it closed. A Key is `<path>:<symbol>:<dimension>:<rule>`: four parts or more, one
// printable line, no bracket; anything else names nothing.
const FIXED_HEAD = /^ {0,3}#{1,6}[ \t]+Finding fixed\b(.*)$/;
const FIXED_PER_MESSAGE = 10;
// What a fix's report closes is read with the containers CommonMark reads it with: list items
// (each with the column its text begins at), fences (opened at an item's column, closed by a run of
// their character, at least as long, indented zero to three columns past it), thematic breaks and
// the paragraph a line may continue. Columns count a tab to the next multiple of four and a
// no-break space as text. A fence line whose indentation holds a tab is one this reading does not
// follow: the message then closes nothing (the closure is left to the next report).
const FENCE_RUN = /^(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// Only a space or a tab is blank to CommonMark: a no-break space is text.
const BLANK = /^[ \t]*$/;
// Blocks that may end a paragraph this reading does not follow: an HTML block, a setext underline.
const HTML_START = /^<[A-Za-z/!?]/;
const SETEXT = /^(=+|-+)[ \t]*$/;
const columns = (ws) => { let c = 0; for (const ch of ws) c = ch === '\t' ? c + 4 - (c % 4) : c + 1; return c; };
function findFixed(text) {
  const keys = new Map();   // by identity: a Key in another case is the same record
  const items = [];   // the columns the open list items' text begins at
  let fence = null;
  let para = false;   // the line before was paragraph text a new block may have to interrupt
  const lines = String(text || '').split(/\r\n|\r|\n/);   // CommonMark's line endings: a lone CR ends one too
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ws = /^[ \t]*/.exec(line)[0];
    const lead = columns(ws);
    const rest = line.slice(ws.length);
    const found = FENCE_RUN.exec(rest);
    const run = found && !(found[1][0] === '`' && found[2].includes('`')) ? found : null;   // a backtick run with a backtick after it is inline code
    if (run && ws.includes('\t')) return [];
    if (fence) {
      if (rest === '') continue;
      if (lead < fence.col) { fence = null; while (items.length && items[items.length - 1] > lead) items.pop(); }   // the item ended, and its fence
      else {
        if (run && lead <= fence.col + 3 && run[1][0] === fence.mark[0] && run[1].length >= fence.mark.length && BLANK.test(run[2])) fence = null;
        continue;
      }
    }
    if (rest === '') { para = false; continue; }
    if (HTML_START.test(rest) || (para && SETEXT.test(rest))) return [];
    const li = LIST_ITEM.exec(rest);
    const empty = Boolean(li) && BLANK.test(rest.slice(li[0].length));
    const starts = Boolean(li) && !(para && (empty || (/\d/.test(li[1]) && !/^1[.)]$/.test(li[1]))));   // what may interrupt a paragraph
    // A marker that may not interrupt the paragraph before it may still continue a list: not followed.
    if (li && !starts && lead - (items.length ? items[items.length - 1] : 0) < 4) return [];
    // A line less indented than an item's text ends it, unless it continues that item's paragraph.
    const lazy = para && !run && !BREAK.test(rest) && !/^#{1,6}([ \t]|$)/.test(rest) && !starts && !rest.startsWith('>');
    if (!lazy) while (items.length && items[items.length - 1] > lead) items.pop();
    const base = items.length ? items[items.length - 1] : 0;
    if (lead - base >= 4) { if (!para) continue; }   // indented code, or the paragraph it continues
    else if (run) { fence = { mark: run[1], col: base }; para = false; continue; }
    else if (BREAK.test(rest)) { para = false; continue; }
    else if (rest.startsWith('>')) {
      // A quote is followed only as a paragraph of text: any other block in it is a reading not followed.
      const q = rest.slice(1); const c = q.startsWith(' ') ? q.slice(1) : q;
      const block = /^[ \t]/.test(c) || BLANK.test(c) || FENCE_RUN.test(c) || LIST_ITEM.test(c) || c.startsWith('>') || /^#{1,6}([ \t]|$)/.test(c);
      if (block || BREAK.test(c) || HTML_START.test(c) || SETEXT.test(c)) return [];
      para = true; continue;
    } else if (starts) {
      const gap = li[2].length;
      if (li[2].includes('\t') || empty) return [];   // an empty item, or one whose text a tab places: a reading not followed
      const col = lead + li[1].length + (gap > 4 ? 1 : gap);
      const body = rest.slice(li[1].length + (gap > 4 ? 1 : gap));
      // A block in a list's first line: a reading not followed.
      const block = LIST_ITEM.test(body) || BREAK.test(body) || body.startsWith('>') || /^#{1,6}([ \t]|$)/.test(body) || HTML_START.test(body);
      if (gap <= 4 && block) return [];
      items.push(col);
      const r = FENCE_RUN.exec(body);
      if (r && gap <= 4 && !(r[1][0] === '`' && r[2].includes('`'))) { fence = { mark: r[1], col }; para = false; continue; }
      para = gap <= 4;
      continue;
    }
    para = !/^#{1,6}([ \t]|$)/.test(rest) || lead - base >= 4;
    const h = line.length <= DECIDE_LINE_MAX ? FIXED_HEAD.exec(line) : null;
    if (!h) continue;
    // The Key runs to the last closing mark of its form: a path may hold `[id]` or `(group)`.
    const m = /\(Key:\s*(.+)\)/.exec(h[1]) || /\[[^\],[\]]*,\s*(.+)\]/.exec(h[1]);
    const key = m ? m[1].trim() : '';
    if (state.isKey(key) && !keys.has(key.toLowerCase()) && keys.size < FIXED_PER_MESSAGE) keys.set(key.toLowerCase(), key);
  }
  return [...keys.values()];
}
// A finding is closed in the tree when the proof that ends its fix was measured: the session's own
// turn, a `VERIFIED` the declared check backed. The record carries the commit the fix stood on; the
// commit that brings the record is the one a later session is shown.
function closeFindings(root, message, head, check, probes, sid) {
  for (const key of findFixed(message)) {
    const rec = { key, closed: new Date().toISOString() };
    if (head) rec.head = head;
    if (check) rec.check = rt.clip(check, 400);
    if (probes) rec.probes = rt.clip(String(probes), 40);
    state.write(root, 'closed', rec, sid);
  }
}

function findDecideBlocks(text, onUnparsed) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    // Fences first, on every line: a long line still opens or closes one (both patterns are linear).
    if (fence) {
      const c = FENCE_CLOSE.exec(lines[i]);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = null;
      else if (onUnparsed && lines[i].length <= DECIDE_LINE_MAX) for (const id of meantIds(lines[i])) onUnparsed(lines[i], id);
      continue;
    }
    const o = FENCE_OPEN.exec(lines[i]);
    if (o) { fence = o[1] || o[2]; continue; }
    if (lines[i].length > DECIDE_LINE_MAX) continue;
    const h = DECIDE_HEAD.exec(lines[i]);
    const rest = h ? lines[i].slice(h[0].length).trim() : '';
    if (!h || !rest.endsWith('**')) {
      const meant = onUnparsed ? meantIds(lines[i]) : [];
      for (const id of meant) onUnparsed(lines[i], id);
      if (onUnparsed && !meant.length && DECIDE_ANY.test(lines[i])) onUnparsed(lines[i], null);
      continue;
    }
    const b = { status: h[1], id: h[2], kind: h[3], question: rt.clip(rest.slice(0, -2), 300) };
    let field = null;
    let depth = 0;
    for (let j = i + 1; j < lines.length && j <= i + DECIDE_FIELDS_MAX && /^\s+\S/.test(lines[j]); j++) {
      if (lines[j].length > DECIDE_LINE_MAX) continue;
      if (DECIDE_HEAD.test(lines[j])) break;
      const f = DECIDE_FIELD.exec(lines[j]);
      if (f) { field = f[1].replace(' ', '_'); depth = /^\s*/.exec(lines[j])[0].length; b[field] = rt.clip(lines[j].slice(f[0].length).trim(), 400); continue; }
      // A field written as nested items (`- options:` then one `- a → …` per line) reads as the one-line form, joined by ` · `.
      const item = /^(\s+)-\s+(.*)$/.exec(lines[j]);
      if (field && item && item[1].length > depth) b[field] = rt.clip(b[field] ? `${b[field]} · ${item[2].trim()}` : item[2].trim(), 400);
      else field = null;
    }
    out.push(b);
  }
  return out;
}

// `held`: blocks refused this pass (axisRefusals). Each takes its place as if queued (its id, its
// question, one of the message's twenty), so the blocks left alone are queued as they would be
// without it; nothing of it is written.
function persistDecisions(root, blocks, sid, held = new Set()) {
  const all = ledger.decisions(root);   // read once: many blocks must not re-read the ledger each time
  const ids = new Set(all.map((d) => d.id));
  // Compared as they read: a question stored before clipping, or with other spacing, is the same one.
  const asked = new Set(all.map((d) => rt.clip(d.question, 300)).filter(Boolean));
  // The same id on the same axis is the same question, reworded or translated: a recap, not a new one.
  // An axis is read as the ledger stores it: empty is none; spacing and case do not make another.
  const axisKey = (id, axis) => { const a = typeof axis === 'string' ? axis.replace(/\s+/g, ' ').trim().toLowerCase() : ''; return a ? `${id}\u0000${a}` : null; };
  // A question stored under a suffix (its id was taken) is recapped under the id as written: `asked_as`.
  const askedAxis = new Set(all.flatMap((d) => [axisKey(d.id, d.axis), axisKey(d.asked_as, d.axis)]).filter(Boolean));
  let added = 0;
  for (const b of blocks) {
    if (added >= DECIDE_PER_MESSAGE) break;
    // Asked before, pending or answered: a recap never reopens a question a human already answered.
    if (!(b.status === 'blocking' || b.status === 'provisional') || !b.question || asked.has(b.question) || askedAxis.has(axisKey(b.id, b.axis))) continue;
    // Never append over an id that holds another question or an answer: the latest record per id
    // wins, so reusing it would rewrite a decision a human already made.
    // deferred: no lock, like every ledger write; two Stop hooks in the same instant on one ledger can
    // take the same free id and the later question replaces the earlier. Revisit when parallel
    // sessions share a ledger in practice (worktrees of one repository do).
    let id = b.id;
    for (let k = 2; ids.has(id); k++) id = `${b.id}-${k}`;
    // A provisional decision is pending like a blocking one (the human still answers it), acted on
    // already: `acted` says where, and `/devanity accept` answers the batch with its recommendations.
    const rec = { id, status: 'pending', by: 'agent', kind: 'human', decide_kind: b.kind, question: b.question };
    if (held.has(b)) { ids.add(id); asked.add(b.question); if (axisKey(b.id, b.axis)) askedAxis.add(axisKey(b.id, b.axis)); added++; continue; }
    if (b.status === 'provisional') rec.provisional = true;
    if (id !== b.id) rec.asked_as = b.id;
    for (const k of ['axis', 'rule', 'decision', 'derivation', 'context', 'options', 'recommendation', 'acted', 'if_undecided']) if (b[k]) rec[k] = b[k];
    if (!ledger.append(root, 'decisions', rec, sid)) break;   // an unwritable ledger fails the same way for the next one
    ids.add(id); asked.add(b.question); if (axisKey(b.id, b.axis)) askedAxis.add(axisKey(b.id, b.axis)); added++;
  }
}

// A decision whose answer becomes a rule of the map must name its area by a key of the map: the
// answer is written under that key (`decide`), and a nickname would leave the rule in the ledger
// only, said after a human had already answered. Read when the block is rendered, so the agent
// writes it again before anybody sees it. Only where some key would resolve the name: an area the
// map lacks, a risk acceptance (never written to the map) and a question already asked are left.
const AXIS_REFUSED_MAX = 20;   // as many as one message may queue
const AXIS_TIME_MS = 2000;      // the stop's share for this reading: past it, the rest is left alone
const AXIS_MAP_MAX = 1 << 20;   // a map larger is not read for it: its parse alone would outrun the share
const asked = (b) => (b.status === 'blocking' || b.status === 'provisional') && b.question;
const asksRule = (b, knownIds) => asked(b) && b.kind !== 'acceptance' && b.rule && !knownIds.has(b.id);
function axisRefusals(root, blocks, knownIds) {
  const deadline = Date.now() + AXIS_TIME_MS;
  // The map is read only for a message that asks a rule question, and only within its size.
  const queued = blocks.filter(asked).slice(0, DECIDE_PER_MESSAGE);
  if (!queued.some((b) => asksRule(b, knownIds))) return [];
  let text;
  try {
    const st = fs.statSync(path.join(root, rulesMod.FILE));
    if (!st.isFile() || st.size > AXIS_MAP_MAX) return [];
    text = fs.readFileSync(path.join(root, rulesMod.FILE), 'utf8');
  } catch { return []; }
  // Only the keys are read: no glob of the map is run against a path here.
  const loaded = rulesMod.parseRules(text, { samples: false });
  const paths = loaded.present && !loaded.errors.length && loaded.raw && loaded.raw.paths;
  if (!paths || typeof paths !== 'object') return [];
  const keys = Object.keys(paths);
  const out = [];
  let seen = 0;   // the blocks one message may queue: no block past them is read
  for (const b of blocks) {
    if (!(b.status === 'blocking' || b.status === 'provisional') || !b.question) continue;
    if (++seen > DECIDE_PER_MESSAGE || Date.now() > deadline) break;
    if (b.kind === 'acceptance' || !b.rule || knownIds.has(b.id)) continue;
    const { area, slug } = rulesMod.axisParts(b.axis, keys);
    if (!area || Object.prototype.hasOwnProperty.call(paths, area)) continue;
    const named = rulesMod.keysNamed(keys, area, deadline);
    if (named.length) out.push({ block: b, id: b.id, named: area, slug, keys: named.slice(0, 3) });
    if (out.length >= AXIS_REFUSED_MAX) break;   // the rest is queued as it is: a bounded trace, and every refusal named
  }
  return out;
}

function persistContract(root, fields, sid, agentId) {
  const rec = { id: fields.id, phase: fields.phase };
  // `parent`: a child change of a milestone names it; nothing else about composition is enforced here.
  for (const k of ['intent', 'scope', 'forbidden', 'proof', 'pending', 'parent']) if (fields[k] !== undefined && fields[k] !== '') rec[k] = fields[k];
  if (agentId) rec.agent = agentId;   // the node that declared it: the guard's one writer per area, the inject's own change
  return ledger.append(root, 'contracts', rec, sid);
}

// A gated node: on SubagentStop the proof is the subagent's, in its transcript, and the
// tree it is measured in is the node's worktree (`isolation: worktree` puts it under
// .claude/worktrees/agent-<id>, measured on 2.1.296) when that directory exists, else the payload's cwd.
const AGENT_ID = /^[A-Za-z0-9_-]+$/;   // a token from the host; a path in it never chooses the tree
function nodeId(payload) {
  return payload.hook_event_name === 'SubagentStop' && AGENT_ID.test(String(payload.agent_id || '')) ? String(payload.agent_id) : null;
}
function nodeCwd(payload, agentId) {
  const cwd = payload.cwd && typeof payload.cwd === 'string' ? payload.cwd : process.cwd();
  if (!agentId) return cwd;
  const top = rt.gitToplevel(cwd);
  const wt = top ? path.join(top, '.claude', 'worktrees', `agent-${agentId}`) : null;
  try { if (wt && fs.statSync(wt).isDirectory()) return wt; } catch (e) { /* no worktree: the node wrote in place */ }
  return cwd;
}
// A node outside the plan's own roles, in a tree that is not its own worktree. N of them in one tree
// would each run every check twice over the same diff, at once, on work that may be none of theirs.
// The session's Stop measures that tree; the plan's nodes are few and end on their proof.
function sharesTree(payload, agentId, cwd) {
  if (!agentId || ['implementer', 'oracle-author'].includes(rt.agentRole(payload.agent_type))) return false;
  return path.basename(rt.gitToplevel(cwd) || '') !== `agent-${agentId}`;
}

// The declared scope over the real diff: how many changed paths the change's `scope`
// covers and how many fall outside. The scope is the block's in this message, else the ledger's
// for the proof's contract; with none declared nothing is claimed.
function scopeCoverage(scope, paths) {
  const globs = String(scope || '').split(/[,\s]+/).filter(Boolean);
  if (!globs.length) return {};
  const inScope = paths.filter((rel) => globs.some((g) => rulesMod.globCovers(g, rel))).length;
  // Declared and not touched: a scope wider than the work, the review trigger.
  const untouched = globs.filter((g) => !paths.some((rel) => rulesMod.globCovers(g, rel))).length;
  return { in_scope: inScope, out_of_scope: paths.length - inScope, declared: globs.length, untouched };
}

// The last assistant message of a Claude Code transcript (JSONL), used only when the payload
// lacks last_assistant_message.
function lastAssistantFromTranscript(file) {
  let text;
  try { text = rt.stripBom(fs.readFileSync(file, 'utf8')); } catch (e) { return ''; }
  let last = '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (e) { continue; }
    if (!rec || rec.type !== 'assistant' || !rec.message) continue;
    const content = rec.message.content;
    const parts = Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text) : [String(content || '')];
    const joined = parts.join('\n').trim();
    if (joined) last = joined;
  }
  return last;
}

function yesNo(v) { return v === true ? 'yes' : v === false ? 'no' : 'n/a'; }

function renderProofBlock(f) {
  const out = ['devanity-proof:'];
  if (f.contract) out.push(`  contract: ${f.contract}`);
  out.push(`  check: ${f.check || '<none>'}`);
  if (f.baseline) out.push(`  baseline: ${f.baseline}`);
  out.push(`  failed_before: ${f.failed_before}`);
  out.push(`  passed_after: ${f.passed_after}`);
  if (f.probes) out.push(`  probes: ${f.probes}`);
  out.push(`  status: ${f.status}`);
  out.push(`  pending: ${f.pending}`);
  return out.join('\n');
}

// ---------------------------------------------------------------- enforcement

// ---------------------------------------------------------------- git

const NO_GRAFTS = os.devNull;   // always empty, and what a session writes to it is discarded
function git(cwd, args, opts = {}) {
  try {
    // History from the objects alone: no replace refs, no grafts file, no commit-graph, the three
    // files a session can write that make git report other parents than a commit's own.
    // deferred: git does not re-hash an object it reads, so a forged pack entry still lies; the
    // ceiling is CI and branch protection.
    return spawnSync('git', ['--no-replace-objects', '-c', 'core.commitGraph=false', ...args], { cwd, encoding: 'utf8', timeout: opts.timeout || 10000, maxBuffer: 16 * 1024 * 1024, ...opts, env: { ...(opts.env || process.env), GIT_GRAFT_FILE: NO_GRAFTS } });
  } catch (e) { return { status: -1, stdout: '', stderr: String(e && e.message || e), error: e }; }
}

// Where the session start meets the main branch (G-012, P-004): only what main had then grants.
// Computed once, at SessionStart, and recorded with the start; the guard reads only the record.
// Main is asked of the remote itself (`origin`, else the only remote): its HEAD, else main|master.
// A local ref is a cache any session can rewrite, so it is never trusted while a remote exists;
// with no remote, a local main|master. Unreachable, absent or unfetched → null: nothing is granted.
// Asked only when the map at the start declares some `write: oracle`: no one else pays the call.
// deferred: a session can still point the remote elsewhere through config (`git remote set-url`,
// `remote add origin`, `url.<x>.insteadOf`) or rewrite
// the ledger from an interpreter; the ceiling is CI and branch protection.
function reviewedBase(root, start) {
  const declared = declaredRules(root, start);
  if (!declared.rules.paths.some((p) => p.rule && p.rule.write === 'oracle')) return null;
  const main = remoteMain(root);
  if (!main) return null;
  const base = git(root, ['merge-base', start, main]);
  return base.status === 0 && base.stdout.trim() ? base.stdout.trim() : null;
}
// The commit main is at, asked of the remote (reviewedBase): null when it cannot be known. `local`:
// with no remote, the local main|master; a session can commit there, so it never stands for a review.
function remoteMain(root, local = true) {
  const remotes = git(root, ['remote']).stdout.split('\n').filter(Boolean);
  const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null;
  let main = null;
  if (remote) {
    // Inside SessionStart's 5 s: a remote that does not answer in 2 s grants nothing; never a prompt.
    const r = git(root, ['ls-remote', remote, 'HEAD', 'refs/heads/main', 'refs/heads/master'], { timeout: 2000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (r.status !== 0) return null;
    const at = new Map(r.stdout.split('\n').map((l) => l.split('\t')).filter((x) => x.length === 2).map(([sha, ref]) => [ref, sha]));
    main = at.get('HEAD') || at.get('refs/heads/main') || at.get('refs/heads/master') || null;
  } else if (remotes.length === 0 && local) {
    main = ['refs/heads/main', 'refs/heads/master'].find((ref) => git(root, ['show-ref', '--verify', '--quiet', ref]).status === 0) || null;
  }
  return main;
}
// Whether the working tree's `rel` is the very file `commit` holds. A commit or object this clone
// lacks, or a file gone from the tree, is not.
function sameAs(root, commit, rel) {
  if (!commit) return false;
  const at = git(root, ['rev-parse', '--verify', '-q', `${commit}:${rel}`]);
  const now = git(root, ['hash-object', '--', rel]);
  return at.status === 0 && now.status === 0 && Boolean(at.stdout.trim()) && at.stdout.trim() === now.stdout.trim();
}
// The paths of `rels` that are the very files `commit` holds, asked in two spawns whatever their count.
// What is not a file (a directory, a submodule, a link to either, a dangling link) never is: git cannot
// hash it. A name the line protocols cannot carry (a line break, a leading quote git would unquote) is
// asked alone, and so is every path when the batch fails (a file that cannot be read, a required filter
// that fails): one failure then costs only its own path its excuse.
function sameAsMany(root, commit, rels) {
  const same = new Set();
  if (!commit || !rels.length) return same;
  const files = rels.filter((rel) => { try { return fs.statSync(path.join(root, rel)).isFile(); } catch (e) { return false; } });
  const odd = (rel) => /[\n\r]/.test(rel) || rel.startsWith('"');
  const alone = (list) => { for (const rel of list) if (sameAs(root, commit, rel)) same.add(rel); };
  alone(files.filter(odd));
  const plain = files.filter((rel) => !odd(rel));
  if (!plain.length) return same;
  const at = git(root, ['cat-file', '--batch-check=%(objectname)'], { input: plain.map((rel) => `${commit}:${rel}\n`).join('') });
  const now = git(root, ['hash-object', '--stdin-paths'], { input: plain.join('\n') + '\n' });
  if (at.status !== 0 || now.status !== 0) { alone(plain); return same; }
  const a = at.stdout.split('\n'); const n = now.stdout.split('\n');
  plain.forEach((rel, k) => { if (/^[0-9a-f]{40,64}$/.test(a[k] || '') && a[k] === n[k]) same.add(rel); });
  return same;
}

// G-033 = a: a test question closes when its premise is measured gone: the test is back as at the start
// of the session that asked, or is what main holds (a human merged it). The reason is recorded; the
// question's records stay. Main is asked only when some question is left open by the first reading.
function expireTestQuestions(root, sid, main) {
  const expire = (d, reason) => ledger.append(root, 'decisions', { id: d.id, status: 'expired', reason }, sid);
  const left = [];
  for (const d of ledger.pendingDecisions(root).filter(ledger.isTestQuestion)) {
    const start = d.base || (d.session_id ? ledger.sessionHead(root, d.session_id) : null);
    if (sameAs(root, start, d.path)) expire(d, 'the test is back as at the session start that asked');
    else left.push(d);
  }
  if (!left.length) return main;
  const m = main === undefined ? remoteMain(root, false) : main;
  for (const d of left) if (sameAs(root, m, d.path)) expire(d, `the test is what main holds (${String(m).slice(0, 12)})`);
  return m;
}
function repoInfo(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0 || !top.stdout.trim()) return null;
  const root = path.resolve(top.stdout.trim());
  const head = git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return { root, head: head.status === 0 ? head.stdout.trim() : null };
}

// Repository-relative paths that differ from `head` (tracked) plus untracked files; ignored files
// never appear, so build output and node_modules are not overlaid.
function changedPaths(root, head) {
  const set = new Set();
  if (head) {
    const d = git(root, ['diff', '--name-only', '-z', head]);
    if (d.status === 0) for (const p of d.stdout.split('\0')) if (p) set.add(p);
  }
  if (head) {
    // Untracked files only: a tracked path differs from the start exactly when the diff above
    // names it; git status reads against HEAD, which the session may have moved.
    const u = git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
    if (u.status === 0) for (const p of u.stdout.split('\0')) if (p) set.add(p);
    // The state in the tree is judged whether or not the repository ignores it (C4).
    const s = git(root, ['ls-files', '--others', '-z', '--', state.DIR]);
    if (s.status === 0) for (const p of s.stdout.split('\0')) if (p) set.add(p);
    // An index flag (assume-unchanged, skip-worktree) hides an edit from the diff: a flagged record is
    // compared by its content with the start.
    const v = git(root, ['ls-files', '-v', '-z', '--', state.DIR]);
    const flagged = v.status === 0 ? v.stdout.split('\0').filter((e) => /^([a-z]|S) /.test(e)).map((e) => e.slice(2)) : [];
    for (const p of flagged.slice(0, 4000)) {
      const now = git(root, ['hash-object', '--', p]);
      const then = git(root, ['rev-parse', '-q', '--verify', `${head}:${p}`]);
      if (now.status !== 0 || then.status !== 0 || now.stdout.trim() !== then.stdout.trim()) set.add(p);
    }
    return [...set];
  }
  // No start commit: every file is the change, committed by the session or not.
  const all = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  if (all.status === 0) { for (const p of all.stdout.split('\0')) if (p) set.add(p); return [...set]; }
  const s = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (s.status === 0) {
    const parts = s.stdout.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      set.add(entry.slice(3));
      if (xy[0] === 'R' || xy[0] === 'C') i++;   // the original path follows as its own field
    }
  }
  return [...set];
}

// The rules that choose the check: devanity.rules.json as committed at HEAD, the version a human
// reviewed; before the first commit, the working tree's. A working-tree edit never chooses the check
// that judges the same change (verifier sovereignty).
function declaredRules(root, head) {
  if (!head) return rulesMod.loadRules(root);
  const shown = git(root, ['show', `${head}:${rulesMod.FILE}`]);
  return shown.status === 0 ? rulesMod.parseRules(shown.stdout) : { present: false, errors: [], rules: rulesMod.parseRules('{"version":1}').rules };
}

// The check the repository's rules declare for the change. Every touched high-risk or core area
// is measured by its own check, in order of specificity: the most specific glob's check never
// stands in for another area's (G-030). Each is run on its own, never composed into one shell line. With none of those touched, the most specific
// touched path with a check.
function ruleChecksFor(rules, paths) {
  const found = new Map();
  const add = (rule, glob) => {
    if (!rule.check || rule.tier === 'trivial') return;
    const owed = rule.tier === 'high-risk' || rule.core === true;
    const rank = (owed ? 1000 : 0) + (glob ? glob.replace(/\*+|\?/g, '').length : 0);
    const seen = found.get(rule.check);
    if (!seen || rank > seen.rank) found.set(rule.check, { rank, owed, check: rule.check });
  };
  for (const rel of paths) {
    const r = rulesMod.ruleFor(rules, rel);
    add(r, r.glob);
    // A path the map itself reads as high-risk or core answers to every such area it falls in,
    // nested ones too (`billing/tax/x` to `billing/**` as well). A carve-out (a trivial or normal
    // entry inside one) is what its own entry says: it inherits no check.
    if (r.tier === 'trivial' || !(r.tier === 'high-risk' || r.core === true)) continue;
    for (const p of rules.paths) {
      const area = { tier: rules.defaults.tier, ...p.rule };
      if (p.re.test(rel) && (area.tier === 'high-risk' || area.core === true)) add(area, p.glob);
    }
  }
  const byRank = [...found.values()].sort((x, y) => y.rank - x.rank || (x.check < y.check ? -1 : 1));
  const owed = byRank.filter((c) => c.owed);
  return (owed.length ? owed : byRank.slice(0, 1)).map((c) => c.check);
}

// ---------------------------------------------------------------- the oracle run

function shellFor(command) {
  return process.platform === 'win32' ? ['cmd', ['/d', '/s', '/c', command]] : ['sh', ['-c', command]];
}

// Runs `command` in `cwd` within the remaining budget: {code, timedOut, tail}.
function runCheck(command, cwd, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { code: null, timedOut: true, tail: '' };
  const [bin, args] = shellFor(command);
  // NODE_TEST_CONTEXT would make a `node --test` check report to a parent runner and exit 0
  // regardless of its result; a check that cannot fail is no oracle.
  const env = { ...process.env, DEVANITY_ORACLE: '1' };
  delete env.NODE_TEST_CONTEXT;
  try {
    const r = spawnSync(bin, args, {
      cwd, encoding: 'utf8', timeout: remaining, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
      env, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
    const tail = String((r.stderr || '') + (r.stdout || '')).trim().slice(-400);
    return { code: timedOut ? null : (r.status === null ? 1 : r.status), timedOut, tail };
  } catch (e) {
    return { code: 1, timedOut: false, tail: String(e && e.message || e) };
  }
}

// The cost of the change: files, lines (added plus deleted; an untracked file counts its
// lines) and the distinct map areas the diff touches. It rides on every proof record, honest or
// measured, so `stats` can say what an intent costs in this repository.
function changeCost(root, head, rules, paths) {
  const lines = new Map();
  if (head) {
    const r = git(root, ['diff', '--numstat', '-z', '--no-renames', head]);
    if (r.status === 0) for (const rec of r.stdout.split('\0')) {
      const m = /^([^\t]*)\t([^\t]*)\t([\s\S]+)$/.exec(rec);
      if (m) lines.set(m[3], (m[1] === '-' ? 0 : parseInt(m[1], 10) || 0) + (m[2] === '-' ? 0 : parseInt(m[2], 10) || 0));
    }
  }
  let total = 0; const areas = new Set(); let unmapped = 0;
  for (const rel of paths) {
    if (lines.has(rel)) total += lines.get(rel);
    else { try { const t = fs.readFileSync(path.join(root, rel), 'utf8'); total += t.split('\n').length - (t.endsWith('\n') ? 1 : 0); } catch (e) { /* gone or unreadable: nothing to count */ } }
    const glob = rulesMod.ruleFor(rules, rel).glob;
    if (glob) areas.add(glob); else unmapped++;
  }
  return { files: paths.length, lines: total, areas: [...areas].sort(), unmapped };
}

// Tests that existed at HEAD are frozen: the overlay lets a NEW test fail on HEAD, but an
// OLD test edited (or deleted) to match the change is a contract question, not a proof. The
// changed test paths present in HEAD, minus those a human decision already covers.
function changedOldTests(root, rules, head = 'HEAD') {
  // Without rename detection a `git mv` shows its source as deleted; `changedPaths` would list only
  // the destination, and the HEAD test that left the tree would never be seen.
  const d = git(root, ['diff', '--name-only', '-z', '--no-renames', head]);
  if (d.status !== 0) return [];
  const events = ledger.read(root, 'events');
  return [...new Set(d.stdout.split('\0').filter(Boolean))].filter((rel) => rulesMod.isTestPath(rules, rel)
    && !state.isOwn(root, rel, events)   // a record a hook wrote is no test, whatever the globs say
    && git(root, ['cat-file', '-e', `${head}:${rel}`]).status === 0
    && !ledger.humanDecisionFor(root, rel, rulesMod.globToRegExp));
}

// The case before and after, for the one who answers: the test's removed and added lines, on one line.
function testDiff(root, rel, base = 'HEAD') {
  const r = git(root, ['diff', '--no-color', '--no-renames', '-U0', base, '--', rel]);
  if (r.status !== 0) return { text: '' };
  // The hunks only: a removed line that itself starts with `-- ` is a line; the headers of each
  // section (a type change has two) are not.
  let inHunk = false;
  const lines = r.stdout.split('\n').filter((l) => {
    if (l.startsWith('diff --git ')) inHunk = false; else if (l.startsWith('@@')) inHunk = true;
    return inHunk && /^[-+]/.test(l);
  });
  // The counts are of the whole diff; the text is a clip of it.
  const count = (sign) => lines.filter((l) => l.startsWith(sign)).length;
  return { text: rt.clip(lines.join(' ⏎ '), 600), added: count('+'), removed: count('-') };
}

// ---------------------------------------------------------------- write: oracle

// The writes the guard let through on an oracle (`"write": "oracle"` in the map at the session's start) that this
// session has not yet paid for: its `oracle_write` events since the last measured proof, or since
// the debt was last called (`proof_owed`), so a turn is stopped for it once. A write is owed by who
// made it: a node's stop answers for the node's writes and is called by its own `proof_owed` only;
// the session's answers for every write, a node's unpaid one too, and no node's call spends its own.
// Payment is the same: the session's proof pays for every write, a node's for its own alone (it may
// have been measured in another tree), and neither for a write that landed while its check ran.
function owedWrites(cwd, sid, agentId = null) {
  // A record speaks for what stood when its stop began: the time it was written is later.
  const at = (r) => (r && r.session_id === sid ? [r.began, r.ts].find((t) => t && typeof t === 'string') || '' : '');
  const lastBy = (rows) => rows.reduce((m, r) => (at(r) > (m.get(r.node || null) || '') ? m.set(r.node || null, at(r)) : m), new Map());
  const paidBy = lastBy(ledger.read(cwd, 'proofs').filter((p) => p.measured === true));
  const events = ledger.read(cwd, 'events');
  const called = lastBy(events.filter((e) => e.kind === 'proof_owed')).get(agentId) || '';
  const paid = paidBy.get(null) || '';
  const owed = new Map();
  for (const e of events) {
    if (e.kind !== 'oracle_write' || e.session_id !== sid || (agentId && e.node !== agentId)) continue;
    if (typeof e.path !== 'string' || typeof e.ts !== 'string' || e.ts <= called || e.ts <= paid) continue;
    if (!e.node || e.ts > (paidBy.get(e.node) || '')) owed.set(e.path, e);
  }
  return [...owed.values()];
}
function owe(cwd, owed, sid, agentId, began) {
  const paths = owed.map((e) => e.path);
  ledger.append(cwd, 'events', { kind: 'proof_owed', began, paths: paths.slice(0, 20), ...(agentId ? { node: agentId } : {}) }, sid);
  return { action: 'owe', paths, checks: [...new Set(owed.map((e) => e.check).filter((c) => typeof c === 'string' && c))] };
}

// One pending decision per frozen test, with the ledger id a human answers; never queued twice for
// a path, and never under an id another path already holds (the latest record per id wins).
function queueTestDecisions(root, frozen, sid, from = 'HEAD') {
  const all = ledger.decisions(root);
  for (const rel of frozen) {
    if (all.some((d) => d.path === rel && d.status !== 'expired')) continue;   // queued, answered or rejected before: not asked again
    const base = `T-${rel.replace(/[^A-Za-z0-9_-]+/g, '-')}`;
    let id = base;
    for (let k = 2; all.some((d) => d.id === id); k++) id = `${base}-${k}`;
    const at = git(root, ['rev-parse', '--verify', '-q', `${from}^{commit}`]).stdout.trim();   // the start it was asked against (G-033)
    const rec = { id, path: rel, kind: 'human', status: 'pending', by: 'agent', decide_kind: 'scope', ...(at ? { base: at } : {}),
      question: `A test that existed at the session's start changed: ${rel}. A contract change, or a regression to restore?` };
    const diff = testDiff(root, rel, from);
    if (diff.text) Object.assign(rec, { diff: diff.text, added: diff.added, removed: diff.removed });
    if (ledger.append(root, 'decisions', rec, sid)) all.push(rec);
  }
}

// Baseline = HEAD in a detached worktree (or an empty directory when HEAD is unborn), with the
// working tree's test files overlaid. Returns {dir, cleanup, error}.
function makeBaseline(root, head, rules, paths, deadline) {
  let tmp;
  try { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devanity-oracle-')); } catch (e) { return { error: REASONS.noBaseline }; }
  const dir = path.join(tmp, 'wt');
  let worktree = false;
  const cleanup = () => {
    if (worktree) { git(root, ['worktree', 'remove', '--force', dir], { timeout: 15000 }); git(root, ['worktree', 'prune'], { timeout: 5000 }); }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  };
  if (head) {
    const r = git(root, ['worktree', 'add', '--detach', dir, head], { timeout: Math.max(1000, deadline - Date.now()) });
    if (r.status !== 0) { cleanup(); return { error: r.error && r.error.code === 'ETIMEDOUT' ? REASONS.timeout : REASONS.noBaseline }; }
    worktree = true;
  } else {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { cleanup(); return { error: REASONS.noBaseline }; }
  }
  for (const rel of paths) {
    if (!rulesMod.isTestPath(rules, rel)) continue;
    const src = path.join(root, rel);
    try {
      if (!fs.statSync(src).isFile()) continue;
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    } catch (e) { /* deleted or unreadable test file: nothing to overlay */ }
  }
  return { dir, cleanup, error: null };
}

// Measures one claim. Returns {failed_before, passed_after, status, reason, head, tail}.
// Several checks are several runs: a `cd`, `||` or `;` in one never reaches another. The change
// failed before when any of them fails in the baseline, and passes now only when every one does.
function measure({ root, head, cwd, rules, checks, paths, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  const base = makeBaseline(root, head, rules, paths, deadline);
  if (base.error) return { failed_before: null, passed_after: null, status: `NOT_VERIFIED: ${base.error}`, reason: base.error, head };
  const timedOut = (failed_before) => ({ failed_before, passed_after: null, status: `NOT_VERIFIED: ${REASONS.timeout}`, reason: REASONS.timeout, head });
  try {
    const sub = path.relative(root, cwd);
    const baseCwd = sub && !sub.startsWith('..') ? path.join(base.dir, sub) : base.dir;
    let failed_before = false;
    for (const c of checks) {
      const before = runCheck(c, baseCwd, deadline);
      if (before.timedOut) return timedOut(null);
      if (before.code !== 0) { failed_before = true; break; }
    }
    let failing = null;
    for (const c of checks) {
      const after = runCheck(c, cwd, deadline);
      if (after.timedOut) return timedOut(failed_before);
      if (after.code !== 0) { failing = after; break; }
    }
    const passed_after = !failing;
    let reason = null;
    // Broken now says more than never failing: a regression (green at HEAD, red here) reads as one.
    if (!passed_after) reason = REASONS.failsAfter;
    else if (!failed_before) reason = REASONS.passedBefore;
    return { failed_before, passed_after, status: reason ? `NOT_VERIFIED: ${reason}` : 'VERIFIED', reason, head, tail: passed_after ? '' : failing.tail };
  } finally {
    base.cleanup();
  }
}

// ---------------------------------------------------------------- main

// `systemMessage` is the line the host shows the human; `reason` is what the model reads.
function block(reason, systemMessage) {
  const data = JSON.stringify({ decision: 'block', reason, ...(systemMessage ? { systemMessage } : {}) });
  try { process.stdout.write(data, () => rt.exitSoon(0)); } catch (e) { rt.exitSoon(0); }
}

// The judgment, and beside it the decisions the form did not carry (`form`): both reach the agent in
// the one block a Stop gets, so a question nobody could answer never costs a false "ready" its correction.
// The approved scope: once a human decision with a path is tied to the open change, the
// union of those paths and the change's declared scope is the write ceiling. An agent-declared
// scope alone limits nothing: the authority is the human's `allow <glob>` (or `decide --path`).
// Approved with `/devanity go`, the ceiling is the scope as the human saw it plus what they allowed
// since: a scope declared afterwards widens nothing.
function approvedScope(root, c) {
  if (!c) return null;
  const str = (g) => typeof g === 'string' && g !== '';
  // Past a grant's 24 h the scope it approved still bounds the open change (G-013): the cap ends the
  // permission, never the restriction.
  const granted = ledger.inForce(root, { capped: false }).filter((d) => d.contract === c.id && (str(d.path) || Array.isArray(d.paths)));
  if (!granted.length) return null;
  const go = granted.some((d) => Array.isArray(d.paths));
  const paths = granted.flatMap((d) => [d.path, ...(Array.isArray(d.paths) ? d.paths : [])]).filter(str);
  const approved = [...new Set([...paths, ...(go ? [] : rulesMod.scopeGlobs(c.scope))])];
  return { contract: c.id, go, named: [...new Set(paths)], decisions: granted.map((d) => d.id), approved };
}
function inCeiling(ceiling, rel) {
  return ceiling.approved.some((g) => rulesMod.globCovers(g, rel));
}
// The ceiling every open change sets once a human tied a decision to it: declaring another change
// never lifts it. Once any of them was approved with `go`, only what humans named counts: no
// change's declared scope widens a ceiling a human approved as seen. Null: no ceiling.
function writeCeiling(root, open = ledger.openContracts(root)) {
  const parts = open.map((c) => approvedScope(root, c)).filter(Boolean);
  if (!parts.length) return null;
  const anyGo = parts.some((p) => p.go);
  const approved = [...new Set(parts.flatMap((p) => (anyGo ? p.named : p.approved)))];
  return { contract: parts[0].contract, go: anyGo, decisions: parts.flatMap((p) => p.decisions), approved };
}

// What the guard could not name before the write (G-031) is judged here on the exact diff: a path this
// session changed that the map at its start reads as high-risk (or a protected file), or that lies
// outside the approved ceiling, with no human permission and no `write: oracle` grant. A file whose
// mtime predates the session's start is not its write. Told once per set of paths per session.
// The filesystem stamps mtime from a coarse clock, a few ms behind the ledger's: a write right after
// the start can read as older than it.
const MTIME_SLACK_MS = 2000;
function committedForeign(root, anchor, events) {
  const out = new Set();
  const d = git(root, ['diff', '--name-only', '-z', '--no-renames', anchor, 'HEAD', '--', state.DIR]);
  if (d.status !== 0) return out;
  for (const rel of d.stdout.split('\0').filter(Boolean).slice(0, 4000)) {
    const blob = git(root, ['show', `HEAD:${rel}`]);
    if (blob.status === 0 && !state.wroteAs(rel, blob.stdout, events)) out.add(rel);
  }
  return out;
}
// `at` is where it is told: 'stop', or 'tool' right after a Bash call. Each tells a set of paths once, so a
// set told after a tool still holds the Stop.
function unpermittedWrites(cwd, sid, env, at = 'stop') {
  const info = repoInfo(cwd);
  if (!info || !sid) return [];
  const root = info.root;
  const anchor = ledger.sessionHead(root, sid);
  if (!anchor) return [];   // deferred: a session begun unborn is not judged here; the guard and CI still are
  const loaded = declaredRules(root, anchor);
  if (loaded.errors.length || !rt.guardsEnforcing(loaded, env)) return [];
  const events = ledger.read(root, 'events');
  const start = Date.parse((events.find((e) => e.kind === 'session_start' && e.session_id === sid) || {}).ts);
  if (!Number.isFinite(start)) return [];
  const granted = new Set(events.filter((e) => e.kind === 'oracle_write' && typeof e.path === 'string').map((e) => e.path));
  const ceiling = writeCeiling(root);
  let out = [];   // the remote's main is asked once, only when some path is left to judge
  // A record committed since the start is judged by what HEAD holds too: the tree may hold the
  // hook's bytes again over a commit no hook wrote.
  const forged = committedForeign(root, anchor, events);
  for (const rel of new Set([...changedPaths(root, anchor), ...forged])) {
    if (!forged.has(rel) && state.isOwn(root, rel, events)) continue;   // a record a hook wrote, as it wrote it
    // What the map does not hold is passed first: the costlier excuses below are asked only of a path
    // that would be named, and the remote's main of all of them together (sameAsMany says which are asked
    // alone), so this loop costs no spawn per ordinary file.
    const prot = rulesMod.PROTECTED.find((p) => p.re.test(rel));
    const rule = prot ? { tier: 'high-risk', glob: prot.glob } : rulesMod.ruleFor(loaded.rules, rel);
    const w = rule.tier === 'high-risk' ? { path: rel, glob: rule.glob || rel }
      : ceiling && !inCeiling(ceiling, rel) ? { path: rel, glob: rel, contract: ceiling.contract } : null;
    if (!w) continue;
    let mtime = Infinity;   // gone: deleted by this session
    try { mtime = fs.statSync(path.join(root, rel)).mtimeMs; } catch (e) { /* deleted */ }
    // A record no hook wrote is the session's to answer for, whatever its mtime says: it is read as settled.
    if ((mtime < start - MTIME_SLACK_MS && !state.isState(rel)) || granted.has(rel) || ledger.humanDecisionFor(root, rel, rulesMod.globToRegExp)) continue;
    out.push(w);
  }
  if (out.length) {   // a human merged it (G-033)
    const merged = sameAsMany(root, remoteMain(root, false), out.map((w) => w.path));
    out = out.filter((w) => !merged.has(w.path));
  }
  const key = (ps) => ps.slice().sort().join('\0');
  const toldHere = (e) => e.kind === 'unpermitted_write' && e.session_id === sid && Array.isArray(e.paths) && (e.at || 'stop') === at;
  const told = new Set(events.filter(toldHere).map((e) => key(e.paths)));
  if (!out.length || told.has(key(out.map((w) => w.path)))) return [];
  ledger.append(root, 'events', { kind: 'unpermitted_write', paths: out.map((w) => w.path), ...(at === 'tool' ? { at } : {}) }, sid);
  return out;
}
const unpermittedNote = (ws) => [
  'devanity: this session changed what needs a human\'s permission, and none is recorded:',
  ...ws.slice(0, 10).map((w) => {
    const why = w.contract ? `outside the scope approved for change ${w.contract}` : `high-risk (${w.glob})`;
    return `  ${w.path}: ${why}; a human allows it with: /devanity allow ${w.glob}`;
  }),
  ...(ws.length > 10 ? [`  … and ${ws.length - 10} more`] : []),
  'Revert what was not meant (`git restore <path>`, or remove a new file), or stop and ask for the permission: the agent does not record it.',
];

function decide(payload, env = process.env) {
  const out = {};
  const here = payload.cwd && String(payload.cwd).trim() ? String(payload.cwd) : process.cwd();
  const top = !nodeId(payload) && rt.readState() !== 'off' ? rt.gitToplevel(here) : null;
  if (top) out.main = expireTestQuestions(top, payload.session_id || null);
  const d = judge(payload, env, out);
  // judged only on a first stop: with stop_hook_active the host is already re-running the turn
  const unpermitted = payload.stop_hook_active !== true && rt.readState() !== 'off' && !nodeId(payload)
    ? unpermittedWrites(payload.cwd && String(payload.cwd).trim() ? String(payload.cwd) : process.cwd(), payload.session_id || null, env) : [];
  const some = (k, v) => (v && v.length ? { [k]: v } : {});
  return { ...d, ...some('form', out.form), ...some('axis', out.axis), ...some('unpermitted', unpermitted) };
}

// What a change is, as one name: every path it touches with what is there now, read from the disk
// itself so a name is the file it names however git would write it. A directory git lists as one
// entry (a repository inside the tree) is named by everything it holds, and a link by where it
// points and by the file behind it. A review is of the change it read, so one that moved since is
// another change. Null when the change cannot be read whole: nothing is then taken for reviewed.
// deferred: a name that is not UTF-8 reads as no name, so no review counts there; revisit when one is met.
const DIFF_FILES_MAX = 20000;                    // files inside one change's listed directories
const DIFF_BYTES_MAX = 1024 * 1024 * 1024;       // read inside the hook's time, and never held whole
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);
// Opened without waiting (a pipe put where a file was must not hold the hook) and read only while
// it is a regular file; what is counted is what was read, never the size the file states.
function hashFile(abs, left) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error('not a file');
    if (st.size > left.bytes) throw new Error('too much to read');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    for (let n = fs.readSync(fd, chunk, 0, chunk.length, null); n > 0; n = fs.readSync(fd, chunk, 0, chunk.length, null)) {
      if ((left.bytes -= n) < 0) throw new Error('too much to read');
      hash.update(n === chunk.length ? chunk : chunk.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
const LINK_ALONE = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);   // dangling, or a loop: the link is all there is
function heldAt(abs, left, inside) {
  let st;
  try { st = fs.lstatSync(abs); } catch (e) { if (ABSENT.has(e && e.code)) return null; throw e; }   // gone, or not readable
  if (st.isSymbolicLink()) {
    let behind = null;
    try { behind = fs.statSync(abs); } catch (e) { if (!LINK_ALONE.has(e && e.code)) throw e; }
    return ['link', fs.readlinkSync(abs), behind && behind.isFile() ? hashFile(abs, left) : null];
  }
  if (st.isDirectory()) {
    const names = fs.readdirSync(abs).filter((n) => n !== '.git').sort();
    if (names.some((n) => n.includes('\uFFFD'))) throw new Error('unreadable name');
    return names.map((n) => [n, heldAt(path.join(abs, n), left, true)]);
  }
  if (!st.isFile()) return 'other';
  if (inside && --left.files < 0) throw new Error('too many files');
  return hashFile(abs, left);
}
function diffId(root, paths) {
  const sorted = [...paths].sort();
  if (sorted.some((rel) => rel.includes('\uFFFD'))) return null;
  const left = { files: DIFF_FILES_MAX, bytes: DIFF_BYTES_MAX };
  try {
    return crypto.createHash('sha256').update(JSON.stringify(sorted.map((rel) => [rel, heldAt(path.join(root, rel), left, false)]))).digest('hex');
  } catch (e) { return null; }
}
// Where the session's change is measured from: its start commit, or nothing before a first commit.
function sessionFrom(info, root, sid) {
  const unborn = !!(info && info.head && ledger.startedUnborn(root, sid));
  const anchor = unborn ? null : (info && ledger.sessionHead(root, sid)) || (info ? info.head : null);
  return { unborn, anchor, from: unborn ? null : anchor || (info ? info.head : null) };
}
// A review that ran leaves a record: its verdict, and the change it was of. Written by
// the agent's own report, as `probes` is: the oracle records that it was said and of what.
function recordReview(standing, sid, verdict) {
  if (standing) ledger.append(standing.root, 'events', { kind: 'review', verdict, head: standing.head, diff: standing.diff }, sid);
}
// The change as it stands when the turn ends, named once and before the check runs: a check that
// writes as it runs must not move the change away from the review that read it.
function standingChange(cwd, sid) {
  const info = repoInfo(cwd);
  if (!info) return null;
  const { from } = sessionFrom(info, info.root, sid);
  // A record a hook wrote is no part of the change a review read: closing a finding moves nothing.
  const events = ledger.read(info.root, 'events');
  const paths = changedPaths(info.root, from).filter((rel) => !state.isOwn(info.root, rel, events));
  return { root: info.root, head: info.head, diff: diffId(info.root, paths) };
}
// The last review of this very change passed.
function reviewPassed(root, diff) {
  if (!diff) return false;
  const last = ledger.read(root, 'events').filter((e) => e.kind === 'review' && e.diff === diff).pop();
  return !!last && REVIEW_PASSES.has(last.verdict);
}

// The surface facts the sensor reads that no high-risk entry of the map already covers. The sensor
// has a time of its own, short enough that the check's and its own end inside the hook's deadline.
const SENSOR_TIMEOUT_MS = 20000;
// One reading per turn: a failed one leaves one trace. Its events hold nothing here (balance's M3:
// 12 of 40 were not actionable on fresh histories); the situation states them.
function sensing(root, base, env, timeoutMs, sid) {
  let read = null;
  const sense = () => {
    if (!read) {
      read = sensor.surface(root, base, env, Math.min(SENSOR_TIMEOUT_MS, timeoutMs));
      const why = read.sensor === 'unavailable' ? read.why : read.sensor === 'balance' && !read.events ? read.unread : null;
      if (why) ledger.append(root, 'events', { kind: 'sensor_error', why: rt.clip(why, 200) }, sid);
    }
    return read;
  };
  sense.asked = () => read !== null;
  return sense;
}
function openedSurface(sense, rules) {
  const read = sense();
  return read.sensor === 'balance' ? sensor.outsideHighRisk(rules, read.added) : [];
}
function judge(payload, env, out) {
  if (rt.readState() === 'off') return { action: 'exit' };
  // A node's stop: a read-only role never owes a proof, a malformed agent id names no node,
  // and the message judged is the node's own (its transcript), never the session's.
  if (payload.hook_event_name === 'SubagentStop') {
    const role = rt.agentRole(payload.agent_type);
    if (role === 'verifier' || role === 'worker' || !nodeId(payload)) return { action: 'exit' };
  }
  const agentId = nodeId(payload);
  const cwd = nodeCwd(payload, agentId);
  const transcript = agentId ? payload.agent_transcript_path : payload.transcript_path;
  const message = typeof payload.last_assistant_message === 'string' && payload.last_assistant_message
    ? payload.last_assistant_message
    : (transcript ? lastAssistantFromTranscript(transcript) : '');
  const found = findProofBlock(message);
  const contract = findContractBlock(message);
  // Counted when the form dropped it: every malformed headline, and a real id the ledger never saw
  // (a recap of a known question inside a fence is a quote).
  let unparsed = 0;
  const dropped = [];
  const knownIds = new Set(ledger.decisions(nodeCwd(payload, nodeId(payload))).flatMap((d) => [d.id, d.asked_as]));
  const decides = findDecideBlocks(message, (line, id) => { if (!id) unparsed++; else if (!knownIds.has(id)) { unparsed++; dropped.push(id); } });
  const formed = new Set(decides.map((b) => b.id));
  const meant = [...new Set(dropped)].filter((id) => !formed.has(id));
  out.form = meant;
  const sid = payload.session_id || null;
  const began = new Date().toISOString();   // what is written from here on, no proof of this stop has seen
  // A write the guard let through on an oracle owes a measured proof in the same turn. A node whose
  // proof would not be measured is not asked for one: the debt stays the session's.
  const shared = sharesTree(payload, agentId, cwd);
  const owed = shared ? [] : owedWrites(cwd, sid, agentId);
  // Recorded before anything is judged: a review and the proof it closes may end the same turn.
  const review = agentId ? null : findReview(message);
  const standing = !agentId && (review || found) ? standingChange(cwd, sid) : null;
  if (review) recordReview(standing, sid, review);
  if (!found && !contract && !decides.length && !unparsed) {
    return owed.length && payload.stop_hook_active !== true ? owe(cwd, owed, sid, agentId, began) : { action: 'exit' };
  }
  const info = repoInfo(cwd);
  const root = info ? info.root : cwd;
  // Held for one pass only: a second stop queues the block as it is, as before.
  const refused = payload.stop_hook_active !== true && decides.length ? axisRefusals(root, decides, knownIds) : [];
  if (refused.length) {
    out.axis = refused.map(({ id, named, slug, keys }) => ({ id, named, slug, keys }));
    for (const r of out.axis) ledger.append(root, 'events', { kind: 'decide_axis_refused', id: r.id, named: rt.clip(r.named, 120), keys: r.keys }, sid);
  }
  if (decides.length) persistDecisions(root, decides, sid, new Set(refused.map((r) => r.block)));
  // A decision the form did not carry is a question nobody will see: traced, so `stats` and `debt`
  // can say why answers went unscored, never silently dropped.
  if (unparsed) ledger.append(root, 'events', { kind: 'decide_unparsed', count: unparsed }, sid);
  // The lifecycle block is persisted first and independently of the proof: a message that only
  // declares a phase records it and lets the turn end.
  if (contract) persistContract(root, contract.fields, sid, agentId);
  if (!found) return owed.length && payload.stop_hook_active !== true ? owe(root, owed, sid, agentId, began) : { action: 'exit' };
  const agent = found.fields;
  const agentStatus = String(agent.status || '').trim();
  // The whole judgment (enforcing or not, the test overlay, the check) comes from the rules a human
  // reviewed: HEAD's, or the working tree's before the first commit.
  // Read at the session's start commit when one is recorded (G-011): a commit the session made cannot
  // swap the check it is measured with.
  // No start recorded means no tool call ran this session (the guard infers it on the first), so HEAD
  // has not moved and is the start.
  // A session begun before the first commit is measured from the empty tree, as if nothing it
  // committed existed; its rules are the working tree's, the pre-commit policy (greenfield floor).
  const { unborn, anchor, from } = sessionFrom(info, root, sid);
  // The change measured is the session's, from its start commit: a session that commits before its
  // Stop is measured over what it committed too, never over an empty diff against a HEAD it moved.
  const loaded = info ? declaredRules(root, anchor) : rulesMod.loadRules(root);
  const enforce = rt.guardsEnforcing(loaded, env);
  const pending = agent.pending !== undefined ? agent.pending : String(ledger.pendingDecisions(root).length);
  // A proof without a `contract` field links to the contract declared in the same message.
  const contractId = agent.contract || (contract ? contract.fields.id : null) || 'adhoc';
  // `probes` is the verifier's count (run/survived); the oracle records it and never measures it.
  // A record a hook wrote, as it wrote it, is no part of the change the proof judges.
  const stateEvents = info ? ledger.read(root, 'events') : [];
  const paths = info ? changedPaths(root, from).filter((rel) => !state.isOwn(root, rel, stateEvents)) : [];
  // The block's scope, else the ledger's: an empty `scope:` line records nothing, so it decides nothing either.
  const scope = (contract && contract.fields.scope) || (ledger.contracts(root).find((c) => c.id === contractId) || {}).scope;
  const base = { kind: 'proof', began, contract: contractId, check: null, agent_check: agent.check || null, head: info ? info.head : null, agent_status: agentStatus, probes: agent.probes || null, pending, enforce, ...(agentId ? { node: agentId } : {}), ...(info ? { ...changeCost(root, from, loaded.rules, paths), ...scopeCoverage(scope, paths) } : {}) };

  // An honest NOT_VERIFIED, or a status that claims nothing, needs no re-run. One of them asks:
  // `NOT_VERIFIED: impossible: <conflict>` says the obligation and the declared check contradict
  // each other, so the conflict joins the pending queue as a scope decision, never as a
  // false_ready: the agent that says so instead of bending a test is doing the right thing.
  // The exception: an oracle-granted write is measured whatever the block claims, because the check
  // is what stood in for the permission.
  const claimed = /^VERIFIED\b/i.test(agentStatus);
  if (!claimed) {
    const impossible = /^NOT_VERIFIED:\s*impossible\s*:\s*(.+)$/i.exec(agentStatus);
    if (impossible) persistDecisions(root, [{ status: 'blocking', id: `I-${contractId}`, kind: 'scope', question: rt.clip(`Impossible as stated: ${impossible[1].trim()}. Change the contract, or the obligation?`, 300) }], sid);
    if (!owed.length) {
      ledger.append(root, 'proofs', { ...base, failed_before: agent.failed_before || null, passed_after: agent.passed_after || null, status: agentStatus || null, measured: null }, sid);
      return { action: 'exit' };
    }
  }

  // A gated node's `VERIFIED` in a tree it shares with the session is measured over the whole of that tree,
  // the session's diff included: nothing read here tells what the node wrote from what it found (an
  // ignored file, an index flag, a mode, a start record anyone can append), so no claim is waved through
  // as "not the node's". deferred: a node pays for the session's diff, until the host attributes writes.
  // Only the check the repository declares is ever run (verifier sovereignty): the one
  // the agent wrote is kept as `agent_check` and never executed. A claim the oracle cannot measure
  // is recorded, never enforced: outside git there is no baseline and no ledger; with guards
  // recording there is no authority to block; with no declared check there is nothing the agent
  // could fix, so the claim is recorded as unmeasured and `debt` proposes declaring one.
  // An oracle-granted write is judged by the check of the entry that granted it, whatever more
  // specific path the diff also touches: the one declared at the reviewed base the grant was read
  // from (G-015, P-004), never the start commit's, which an unmerged work-branch commit can weaken.
  // Every oracle-granted write still in the diff counts, paid or not, whichever session it was
  // granted to: a later Stop, or another session, measures the same changed path. The ledger names
  // the base commit only; the check is re-read from git there, never run as the string a line
  // carries (P-008). A base counts only when it existed before this session: its start commit or a
  // commit that one descends from (the reviewed base always does). A commit the session made, or a
  // name git cannot show, yields no check. A recorded check only adds to the start commit's (`&&`),
  // so admitting an older commit never weakens the measurement; dropping one would.
  const changed = new Set(paths);
  const startHead = anchor;   // the start the measurement reads: recorded, or HEAD when no tool call ran yet
  const bases = new Map();
  const grantedChecks = new Set();
  for (const e of ledger.read(root, 'events')) {
    if (!startHead || e.kind !== 'oracle_write' || !changed.has(e.path) || typeof e.base !== 'string' || !/^[0-9a-f]{40,64}$/.test(e.base)) continue;
    if (!bases.has(e.base)) {
      const ok = git(root, ['merge-base', '--is-ancestor', e.base, startHead]).status === 0;
      const r = ok ? declaredRules(root, e.base) : null;
      bases.set(e.base, r && r.present !== false && !r.errors.length ? r.rules : null);
    }
    const at = bases.get(e.base) && rulesMod.ruleFor(bases.get(e.base), e.path);
    if (at && at.write === 'oracle' && typeof at.check === 'string' && at.check.trim()) grantedChecks.add(at.check);
  }
  const granted = [...grantedChecks];
  // `check` is how the proof names them; each one is run on its own (`checks`).
  const checks = info ? [...new Set([...granted, ...ruleChecksFor(loaded.rules, paths)].filter(Boolean))] : [];
  const check = checks.join(' && ') || null;
  const oracleNote = owed.length ? `This session wrote to ${owed.slice(0, 5).map((e) => e.path).join(', ')} under \`write: oracle\`: the declared check is measured whatever the block claims.` : '';
  if (!enforce || !info || !check) {
    const reason = !info ? REASONS.noBaseline : !check ? REASONS.noDeclaredCheck : null;
    ledger.append(root, 'proofs', { ...base, check, failed_before: null, passed_after: null, status: agentStatus, measured: null, reason }, sid);
    if (enforce && info && !check) ledger.append(root, 'events', { kind: 'unmeasured', agent_check: base.agent_check, paths: paths.slice(0, 20) }, sid);
    return { action: 'exit' };
  }

  // Never waved through and never refuted: the claim is lowered at once, and nothing runs.
  if (shared) {
    const status = `NOT_VERIFIED: ${REASONS.sharedTree}`;
    ledger.append(root, 'proofs', { ...base, check, failed_before: null, passed_after: null, status, measured: null, reason: REASONS.sharedTree }, sid);
    return { action: 'correct', unmeasured: true, block: renderProofBlock({ ...agent, status, pending }) };
  }

  const baseline = from ? `${from === info.head ? 'HEAD' : 'session start'}@${from.slice(0, 12)} + tests overlay` : 'empty tree + tests overlay';
  // A test that is what main holds is no question: a human merged it (G-033).
  let frozen = info.head && !unborn ? changedOldTests(root, loaded.rules, anchor || 'HEAD') : [];
  if (frozen.length) { const main = out.main !== undefined ? out.main : remoteMain(root, false); frozen = frozen.filter((rel) => !sameAs(root, main, rel)); }
  if (frozen.length) {
    const status = `NOT_VERIFIED: ${REASONS.oldTestChanged} (${frozen.join(', ')})`;
    ledger.append(root, 'proofs', { ...base, check, failed_before: null, passed_after: null, status, measured: true, reason: REASONS.oldTestChanged, paths: frozen }, sid);
    if (claimed) ledger.append(root, 'events', { kind: 'false_ready', check, agent_status: agentStatus, status, reason: REASONS.oldTestChanged, head: info.head }, sid);
    queueTestDecisions(root, frozen, sid, anchor || 'HEAD');
    const corrected = renderProofBlock({ ...agent, check, baseline, failed_before: 'n/a', passed_after: 'n/a', status, pending: String(ledger.pendingDecisions(root).length) });
    const note = `Tests that existed at the session's start changed: ${frozen.join(', ')}. The oracle cannot measure a claim against a test the change rewrote. A regression: restore the test. A changed contract: raise a [DECIDE][scope] naming it; a human takes the edit as the contract with \`/devanity allow ${frozen[0]}\` (recorded as a decision with \`--path ${frozen[0]}\`), and the next measurement treats the edited test as it is.`;
    return { action: 'correct', block: corrected, reason: REASONS.oldTestChanged, note, claimed };
  }

  const timeoutMs = budgetMs(env);
  const m = measure({ root, head: from, cwd, rules: loaded.rules, checks, paths, timeoutMs });
  // Who certifies: the check measured the change, but on a high-risk path the author's
  // `VERIFIED` also needs a probe somebody ran. The measurement of the check stays as it is.
  const noProbes = m.status === 'VERIFIED' && claimed && !rulesMod.probesRun(agent.probes);
  const unprobed = noProbes ? rulesMod.unprobedPaths(loaded.rules, paths) : [];
  if (unprobed.length) { m.status = `NOT_VERIFIED: ${REASONS.noProbe} (${unprobed.slice(0, 5).join(', ')})`; m.reason = REASONS.noProbe; }
  // The sensor picks the rung: a surface the change opens outside the map's high-risk
  // entries owes what such an entry owes. Asked only where the answer can change the verdict; a
  // sensor that is absent or fails changes nothing, and a failure leaves a trace.
  const sense = from ? sensing(root, from, env, timeoutMs, sid) : null;
  const opened = noProbes && !unprobed.length && sense ? openedSurface(sense, loaded.rules) : [];
  if (opened.length) {
    m.status = `NOT_VERIFIED: ${REASONS.noSurfaceProbe} (${opened.slice(0, 5).map(sensor.describe).join(', ')})`;
    m.reason = REASONS.noSurfaceProbe;
  }
  // Probed, such a change still owes a review of what it is now. One that passed is on record, so
  // the sensor is asked only when none is. The session's own turn only: a node's report is never
  // read, so a node could not pay it.
  const probed = m.status === 'VERIFIED' && claimed && !noProbes && from && !agentId;
  const reviewed = (probed || (m.status === 'VERIFIED' && claimed && from && !agentId)) && reviewPassed(root, standing && standing.diff);
  const unreviewed = probed && !reviewed ? openedSurface(sense, loaded.rules) : [];
  if (unreviewed.length) {
    m.status = `NOT_VERIFIED: ${REASONS.noSurfaceReview} (${unreviewed.slice(0, 5).map(sensor.describe).join(', ')})`;
    m.reason = REASONS.noSurfaceReview;
  }
  // A change that declares its own profile or boundaries declares what Balance reads it by: a
  // person's act (Balance's 0002, D8), never the agent's. Read from the comparison the rows above
  // asked for, never one more call: a probed change whose review passed, the declaration in it,
  // asks nothing of the sensor, and an unprobed one is asked for its surface and read here too.
  // Held once per session, so that the person is told and nothing loops on a declaration they want.
  const redeclared = m.status === 'VERIFIED' && claimed && sense && sense.asked() && !agentId && sense().sensor === 'balance' && sense().redeclared
    && !ledger.read(root, 'events').some((e) => e.kind === 'redeclared' && e.session_id === (sid || null));
  if (redeclared) {
    ledger.append(root, 'events', { kind: 'redeclared', head: info.head }, sid);
    m.status = `NOT_VERIFIED: ${REASONS.redeclared}`;
    m.reason = REASONS.redeclared;
  }
  const declareNote = redeclared ? [
    'The declared check passes. The change also declares what Balance reads it by: its profile or its boundaries.',
    'That is a person\'s to declare, never the agent\'s whose change is read: undo that part of the change,',
    'or tell the user what it declares and why, and leave the decision to them. This is said once.',
  ].join(' ') : '';
  const reviewNote = !unreviewed.length ? '' : [
    'The declared check passes and probes ran. A change that opens a new surface also owes a review of what it is now:',
    'run `/devanity review` on the change and end your reply with its report and this block.',
    'A verdict of PASS is what closes it; fix what the review requires and review again. No human answer is needed for this.',
  ].join(' ');
  // The way out is the agent's own, never a human act: it runs the verifier and writes what it counted.
  const owes = unprobed.length ? 'On a high-risk path' : 'A change that opens a new surface is in the high-risk class: there';
  const probeNote = !unprobed.length && !opened.length ? '' : [
    `The declared check passes. ${owes} your own \`VERIFIED\` also needs probes somebody ran:`,
    'run the fresh-context verifier on this change now and write its `probes: <run>/<survived>`,',
    `then \`status: VERIFIED\` stands.${opened.length ? ' Then run `/devanity review` on the change.' : ''} No human answer is needed for this.`,
  ].join(' ');
  ledger.append(root, 'proofs', { ...base, check, failed_before: m.failed_before, passed_after: m.passed_after, status: m.status, measured: true, reason: m.reason }, sid);
  const corrected = renderProofBlock({ ...agent, check, baseline, failed_before: yesNo(m.failed_before), passed_after: yesNo(m.passed_after), status: m.status, pending });
  if (m.status === 'VERIFIED') {
    if (claimed && !agentId) closeFindings(root, message, info.head, check, agent.probes, sid);
    return { action: 'exit', block: corrected };
  }
  // An honest status over an oracle write: the contract held (the check passes), so the turn ends.
  if (!claimed && m.passed_after) return { action: 'exit', block: corrected };
  if (claimed) ledger.append(root, 'events', { kind: 'false_ready', check, agent_status: agentStatus, status: m.status, reason: m.reason, head: info.head }, sid);
  const timeoutNote = m.reason !== REASONS.timeout ? ''
    : `The declared check did not finish within ${timeoutMs / 1000} s, all the time the oracle has for both runs: the change was not measured.`;
  const note = [oracleNote, timeoutNote, probeNote, reviewNote, declareNote].filter(Boolean).join(' ');
  return { action: 'correct', block: corrected, reason: m.reason, tail: m.tail, note, claimed };
}

const formNote = (ids) => [
  `devanity: ${ids.slice(0, 10).join(', ')} reads as a decision but was not queued:`,
  'a [DECIDE] is read only as a list item outside a code fence, so nobody can answer this one.',
  'Write it again in the form, the fields indented under the headline:',
  ...ids.slice(0, 10).map((id) => `- **[DECIDE][blocking][${id}][rule] <the question>**`),
  '  - axis: <what the answer governs>',
  '  - rule: <the rule one answer settles>',
  '  - options: <label> → <consequence> · <label> → <consequence>',
  '  - recommendation: <label>, p=<0..1>',
];

const axisNote = (refused) => [
  'devanity: a decision names its area by a name that is no key of the map, so its answer could not be written there as a rule. It was not queued.',
  'Write the block again, whole, with the key of the map first in `axis:`:',
  ...refused.flatMap((r) => [
    `- ${rt.clip(r.id, 48)} names \`${rt.clip(r.named, 120)}\`:`,
    ...r.keys.map((k) => `  - axis: ${k} × ${rt.clip(r.slug || '<slug>', 120)}`),
  ]),
];

// After a Bash call: what the command wrote is judged by its effect on the diff, not by the form the shell
// gave it; the guard before it reads only the forms it can name. What the Stop does not see is not seen
// here either: a file left with an mtime before the session's start (`git mv`, `cp -p`, a link), or one
// the diff does not show (an index flag, `.git/info/exclude`, a gitignored path), or one outside the checkout
// the payload's cwd is in. Calls that overlap may each tell the same set. A subagent's call is not judged
// after it: what it wrote in the session's tree, like a write that lands after its call returns (a
// background job, a failed call), is named by the session's next Bash call or its Stop; a subagent in its
// own worktree is judged by neither until its work reaches the session's tree.
function afterTool(payload) {
  let ws = [];
  try {
    const cwd = payload.cwd && String(payload.cwd).trim() ? String(payload.cwd) : process.cwd();
    if (rt.readState() !== 'off' && !payload.agent_id) ws = unpermittedWrites(cwd, payload.session_id || null, process.env, 'tool');
  } catch (e) {
    ledger.append(payload.cwd || process.cwd(), 'events', { kind: 'oracle_error', ...rt.errorTrace(e) }, payload.session_id || null);
  }
  if (ws.length) block(unpermittedNote(ws).join('\n')); else rt.exitSoon(0);
}

function main() {
  rt.readStdinJson((payload) => {
    if (payload.hook_event_name === 'PostToolUse') { afterTool(payload); return; }
    let d;
    try { d = decide(payload); } catch (e) {
      ledger.append(payload.cwd || process.cwd(), 'events', { kind: 'oracle_error', ...rt.errorTrace(e) }, payload.session_id || null);
      d = { action: 'exit' };
    }
    const first = payload.stop_hook_active !== true;
    const noted = (v, note) => (first && v ? ['', ...note(v)] : []);
    const form = [...noted(d.form, formNote), ...noted(d.axis, axisNote), ...noted(d.unpermitted, unpermittedNote)];
    if (d.action === 'owe' && first) {
      block([
        `devanity oracle: this session wrote to ${d.paths.slice(0, 10).join(', ')}${d.paths.length > 10 ? ', …' : ''} with no permission asked: the map at the session's start says its tests stand in for it (\`write: oracle\`).`,
        `Such a write owes a measured proof in the same turn. Run the declared check${d.checks.length ? ` (${d.checks.join(' && ')})` : ''} and end with a devanity-proof block saying what it returned; the oracle measures it. Or revert the write.`,
        ...form,
      ].join('\n'));
      return;
    }
    if (d.action !== 'correct' || !first) {
      if (form.length) block(form.slice(1).join('\n')); else rt.exitSoon(0);
      return;
    }
    const lines = d.unmeasured ? [
      'devanity oracle: nothing was measured, so nothing was found wrong. You share the session\'s tree,',
      'and `VERIFIED` there is the session\'s to earn when it stops. Your block, with the status it can have:',
      '',
      d.block,
      '',
      'Give your report again, whole, with this block in place of yours. What you ran and what it returned',
      'belongs in the report as you measured it. There is nothing to fix or run again for this.',
    ] : [
      'devanity oracle: the proof block you wrote does not match what was measured. Corrected block:',
      '',
      d.block,
      '',
      'Re-emit this devanity-proof block verbatim in your final message and, if you can, fix the cause first (then run the check again and write what it returned).',
    ];
    if (d.note) lines.push('', d.note);
    if (d.tail) lines.push('', 'check output (tail):', d.tail);
    lines.push(...form);
    block(lines.join('\n'), d.claimed ? `devanity caught a "ready" the check did not back: ${d.reason}.` : null);
  });
}

module.exports = { NO_GRAFTS, REASONS, budgetMs, changedOldTests, inCeiling, writeCeiling, reviewedBase, decide, declaredRules, findContractBlock, findDecideBlocks, findFixed, findReview, findProofBlock, lastAssistantFromTranscript, renderProofBlock, repoInfo };

if (require.main === module) {
  try { main(); } catch (e) { rt.exitSoon(0); }
}
