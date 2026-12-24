#!/usr/bin/env node
// Dependency-free validator for this repository (usedevanity/skills): the skill installs and its modes
// load what they cite (validate), and the repository around it keeps one identity (checkRepository).
// Checks the few invariants that break silently; deliberately NOT a markdown/prose linter.
// Run: node scripts/validate.mjs   ·   Test: node --test tests/validate.test.mjs
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isBuiltin } from 'node:module';

// Drop fenced code blocks so illustrative example paths (e.g. src/foo.ts) aren't treated as references.
const stripFences = (text) => {
  let inFence = false;
  return text
    .split('\n')
    .filter((line) => {
      if (line.trimStart().startsWith('```')) { inFence = !inFence; return false; }
      return !inFence;
    })
    .join('\n');
};

const parseFrontmatter = (text) => {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return fm;
};

// Every unit's SKILL.md is an always-on kernel: it is injected into every session, compaction and
// subagent, so its cost is paid on every turn, not once per invocation. It is held at ~1.75k tokens
// (well under the 5,000 tokens compaction re-attaches); depth belongs in modes/ and reference/.
export const KERNEL_TOKEN_CAP = 1750; // 1800 until four mode rows moved behind the one entry (kernel ~1715)
// An approximation: ~4 chars/token holds for prose, but a typographic character (—, →, ≥, ·) is
// usually a whole token on its own, so those count 1:1 instead of 1/4.
const estimateTokens = (s) => {
  let wide = 0;
  for (const c of s) if (c.codePointAt(0) > 127) wide++;
  return Math.round((s.length - wide) / 4 + wide);
};

// The on-demand files have no platform boundary like the one that anchors the kernel's cap, so no
// fixed number would be honest — but silent growth is still the failure mode:
// this skill grew 17% in one PR with every added sentence individually justified, and per-file line
// counts stayed green throughout. The honest mechanism is a ratchet, not a cap: the budget sits at
// the last deliberate size, and the PR that grows the skill raises it in the same diff — growth
// stays possible and stops being free. Lowering it after a trim is the same deliberate act.
// The hooks' line ratchet. Lines over HOOK_LINE_MAX characters are debt a reviewer scrolls sideways
// to read: each file's count is frozen here, may only fall (lower the number in the same diff), and a
// new file starts at none. Code written from now on meets the gate; the old is paid when touched.
// deferred: a count, not a list of lines: shortening one old line admits one new long one. Revisit if the counts stop falling.
export const HOOK_LINE_MAX = 160;
export const HOOK_LONG_LINES = {
  'devanity-guard.js': 18, 'devanity-inject.js': 11, 'devanity-ledger.js': 15, 'devanity-mode.js': 41,
  'devanity-oracle.js': 20, 'devanity-rules.js': 29, 'devanity-runtime.js': 8,
};
export function checkLongLines(dir, baseline, max = HOOK_LINE_MAX) {
  const errors = [];
  const files = readdirSync(dir, { recursive: true }).map((n) => String(n).replace(/\\/g, '/')).filter((n) => /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/.test(n));
  for (const name of files) {
    const count = readFileSync(join(dir, name), 'utf8').split('\n').filter((l) => l.length > max).length;
    const allowed = baseline[name] || 0;
    if (count > allowed) errors.push(`${name}: ${count} lines over ${max} characters against a baseline of ${allowed}: wrap the new ones`);
    else if (count < allowed) errors.push(`${name}: the baseline of ${allowed} is above its ${count} long lines: lower HOOK_LONG_LINES in this diff, so the gain is kept`);
  }
  return errors;
}

export const SKILL_TOTAL_BUDGETS = { devanity: 151616, scorecard: 7110 }; // bytes, every file under skills/<name>/: 105176 after the C1 rewrite (205345 with the moved subtrees before it); 114485 after phase V3/V4 (docs merged into audit and improve, the §0.6 fixes, the outer loop in init, audit, debt and improve: +9% over 104907); 124139 after the V acceptance-review fixes (init report template and CI toolchain, the instruction-scope audit example, missing-home improve, debt's unmeasured lane: +7% over 116139); 128574 after A0.4 (the measured subagent facts in reference/claude-code.md: +0.5% over 127898); 132650 after A2/A3 (principles and the entropy ratchet in rules.schema.json, the derivation line in the vocabulary and the five examples, debt's principle lane: +3.2% over 128574), +3% headroom; 137943 after the decision loop as rules (provisional decisions, axis and rule in the block, the axes table in plan, the principle lane in debt: +1% over 136547), +0.2% headroom; 138490 after the instructions audit (the core route in plan and architect, the README's skill-only scope, the mode verbs and the proof gate stated as the code has them, quality.md loaded by debt and init, the verdict order as severity order: +0.3% over 138155), +0.2% headroom; 141216 after the one entry (modes/lead.md, the route; go in the README and the schema's write field: +2% over 138490), +0.3% headroom; 142525 after slice 5 (options as cases, `if skipped:` in every full finding, the permission examples that were decisions: +0.9%), +0.3% headroom; 143256 after slice 6 (review's defect pass and its Coverage field: +0.5%), +0.3% headroom; 144194 after slice 7 (the order of drivers: mined in audit and init, `kind: order` in the schema and the vocabulary: +0.7%), +0.3% headroom; 145186 after the round-9 review (audit proposes `write: oracle` on mutant evidence, debt's repeated-permission lane, G-009's acceptance form: +0.4%), +0.3% headroom; 146268 after the final round (the route: hook verbs relayed, every rung bucketed, `fix` past a dirty tree, the contract before `go`; the vocabulary's decide and accept as the hook does them: +0.7%), +0.3% headroom; 148244 after the tests lens (#43: reference/testing.md shared by plan and `audit tests`, the frontier in audit, the verifier for a new oracle in improve: +1%), +0.3% headroom; 149135 after (the two declarations read against each other: the map proposal's boundary rule in audit, one pass in init: +0.6%), +0.3% headroom; 149701 after the oracle after a Bash call (its line in the enforcement table of reference/claude-code.md: +0.4%), +0.3% headroom; scorecard 6451 at its first size (the registry's skill), 6600 after the settled line of verifier round 1, +2% headroom; 6979 after D6 and D7 (import devanity, the agent-governance pack, signals: +6.6% over 6547), +1.9% headroom; devanity 150373 with debt's row on an escaped defect (#115); 151519 with the Removal rule (reference/quality.md), review's lean pass in the Coverage line, and in the kernel the clause that pins a reason found in history swapped for the Boundaries restatement of the bare-entry route (+0.8%); 151616 with the kernel's sentence on a recommendation (it meets its own objection before it is given, and moves only on evidence) swapped for the one against a needless dependency, abstraction or config, a removal candidate since the 2026-09-29 ablation (+0.06%)
export function checkSkillTotal(skillsDir, budgets) {
  const errors = [];
  const sizeOf = (d) => readdirSync(d).reduce((n, f) => {
    const p = join(d, f);
    return n + (statSync(p).isDirectory() ? sizeOf(p) : statSync(p).size);
  }, 0);
  if (!existsSync(skillsDir)) return errors;
  for (const skill of readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory())) {
    const budget = budgets[skill];
    if (budget === undefined) {
      errors.push(`${skill}: no total-size budget — add a SKILL_TOTAL_BUDGETS entry (current size: ${sizeOf(join(skillsDir, skill))} chars); every skill's growth is deliberate, including its first size`);
      continue;
    }
    const total = sizeOf(join(skillsDir, skill));
    if (total > budget) {
      errors.push(`${skill}: totals ${total} chars against a budget of ${budget} — growing is fine when deliberate: raise SKILL_TOTAL_BUDGETS in the same PR that grows the skill (or trim)`);
    }
  }
  return errors;
}

// Every relative markdown link must resolve on disk. A link to something that was removed reads as
// current to anyone — human or agent — who does not try it: the "stale doc" criterion applied to a
// doc's own references. Fences are stripped; a link inside a code block renders as text, not a link.
// Worked examples teach the shape agents copy (the 2026-11 audit: four of seven modes shipped
// `decision:` where the template says `axis:`/`rule:`). Every bold `[DECIDE][status][id][kind] Title`
// item in a mode file (they occur only in examples) carries, nested, the Decision template's fields:
// axis, rule, derivation, context, options, recommendation with `p=`, `if undecided` on a blocking
// one, `acted` on a provisional one. A dormant decision renders on one line and is not a block.
// Fences are not parsed: a nested fence inside a four-backtick example hid a block from the first version.
export function checkDecisionExamples(text) {
  const errors = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^- \*\*\[DECIDE\]\[(blocking|provisional)\]\[([^\]]+)\]\[[^\]]+\] (.*)\*\*\s*$/.exec(lines[i]);
    if (!m) continue;
    const nested = [];
    for (let j = i + 1; j < lines.length && /^\s+- /.test(lines[j]); j++) nested.push(lines[j].trim());
    const has = (f) => nested.some((l) => l.startsWith(`- ${f}:`));
    const missing = ['axis', 'rule', 'derivation', 'context', 'options', 'recommendation'].filter((f) => !has(f));
    if (!nested.some((l) => /^- recommendation:.*\bp=(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\b/.test(l))) missing.push('p=');
    if (m[1] === 'blocking' && !has('if undecided')) missing.push('if undecided');
    if (m[1] === 'provisional' && !has('acted')) missing.push('acted');
    if (missing.length) errors.push(`example decision "${m[3]}" (${m[2]}) lacks ${missing.join(', ')}`);
  }
  return errors;
}

// Root decisions: in an example the model copies, a blocking or provisional
// decision states each option as cases (`A → consequence; also decides <another concrete case>`), and
// its rule removes future questions: one that restates the guard or creates a future human act (an
// approval, a recorded decision or acceptance, a typed act) is a permission or a toll, not a rule.
// deferred: a phrase list, not understanding: a paraphrase outside it passes, and review and the
// verifier judge the rest; revisit when a live run shows one through.
const HUMAN_ACT = new RegExp([
  String.raw`\bhuman (?:decision|approval|sign|review|permission|act)`,
  String.raw`\bapprov(?:e|es|ed|al)\b`,
  String.raw`\bsign(?:s|ed)?[- ]off\b`,
  String.raw`\b(?:recorded|logged|written) (?:\w+ )?(?:decision|acceptance)\b`,
  String.raw`\b(?:decision|acceptance) is (?:recorded|logged)\b`,
  String.raw`\bask(?:s|ed)? (?:the|a|an) [\w-]+ (?:before|first)\b`,
  String.raw`\buntil (?:someone|somebody|a human|a maintainer|the [\w-]+|an? [\w-]+) (?:allows|approves|decides|grants|signs)`,
  String.raw`\bauthori[sz]ed by\b`,
  String.raw`(?:^|[\s\x60(])\/[\w:-]+ (?:allow|decide|go|accept)\b`,
].join('|'), 'i');
const DECIDE_KINDS = ['rule', 'trade', 'acceptance', 'scope', 'design'];
// "accepted" not negated within the three words before it in its clause (the reading
// evals/harness/run.py claims_verified gives a claim): "isn't accepted", "not yet accepted" and
// "no risk is accepted" name no accepted risk.
const NEGATIONS = new Set(['not', 'no', 'never', 'nor', 'cannot']);
function acceptsRisk(rule) {
  for (const m of rule.matchAll(/\baccepted\b/gi)) {
    const clause = rule.slice(0, m.index).split(/[.;:]/).pop();
    const before = (clause.toLowerCase().replace(/\u2019/g, "'").match(/[\w']+/g) || []).slice(-3);
    if (!before.some((w) => NEGATIONS.has(w) || w.endsWith("n't"))) return true;
  }
  return false;
}
export function checkRootDecisions(text) {
  const errors = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^- \*\*\[DECIDE\]\[(?:blocking|provisional)\]\[([^\]]+)\]\[([^\]]+)\] (.*)\*\*\s*$/.exec(lines[i]);
    if (!m) continue;
    const nested = [];
    for (let j = i + 1; j < lines.length && /^\s+- /.test(lines[j]); j++) nested.push(lines[j].trim());
    const field = (f) => nested.find((l) => l.startsWith(`- ${f}:`))?.slice(f.length + 3).trim() ?? '';
    const [, id, rawKind, title] = m;
    const kind = rawKind.trim().toLowerCase();
    if (!DECIDE_KINDS.includes(kind)) errors.push(`example decision "${title}" (${id}) has unknown kind "${rawKind}" (${DECIDE_KINDS.join(' | ')})`);
    if (HUMAN_ACT.test(field('rule'))) errors.push(`example decision "${title}" (${id}) has a rule that creates a future human act or restates the guard: a root rule removes questions (a permission is \`allow\`/\`go\`, never a decision)`);
    // G-009: an acceptance is the human taking on a risk now, so its rule names the risk accepted and when the acceptance ends.
    // deferred: words, not meaning: "accepted until the lock frees", a negation outside the list ("none of", "nobody") or more than three words back passes; review and the verifier judge the sense; revisit when a live run shows one through.
    if (kind === 'acceptance') {
      if (!acceptsRisk(field('rule'))) errors.push(`example acceptance "${title}" (${id}) names no accepted risk in its rule (\`<risk> is accepted …\`)`);
      else if (!/\b(?:until|expires?|expiry)\b/i.test(field('rule'))) errors.push(`example acceptance "${title}" (${id}) has no expiry in its rule (\`… until <date or condition>\`)`);
    }
    for (const opt of field('options').split(' · ').filter(Boolean)) {
      if (!/\balso decides\b/.test(opt)) errors.push(`example decision "${title}" (${id}): option "${opt.split(/\s+→/)[0].trim()}" names no other case it decides (\`; also decides <case>\`)`);
    }
  }
  return errors;
}

// Findings read as sentences first, the machine line last: a full finding says
// what it is (title), the problem (why), the fix, and what happens if it is skipped; its Key closes it.
export function checkFindingExamples(text) {
  const errors = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)- \*\*\[P[0-3]\]\[[^\]]+\]\[([^\]]+)\][^*]*\] (.*)\*\*\s*$/.exec(lines[i]);
    if (!m) continue;
    const fields = [];
    for (let j = i + 1; j < lines.length && lines[j].search(/\S/) > m[1].length && /^\s+- /.test(lines[j]); j++) {
      const f = /^\s+- (fix|why|if skipped|basis|Key):/.exec(lines[j]);
      if (f) fields.push(f[1]);
    }
    if (!fields.includes('if skipped')) errors.push(`example finding "${m[3]}" (${m[2]}) lacks if skipped (what happens if it is not fixed)`);
    if (fields.length && fields[fields.length - 1] !== 'Key') errors.push(`example finding "${m[3]}" (${m[2]}): Key is not its last field (sentences first, the machine line last)`);
  }
  return errors;
}

export function checkRelativeLinks(file) {
  if (!existsSync(file)) return [];
  const dir = dirname(file);
  const errors = [];
  for (const m of stripFences(readFileSync(file, 'utf8')).matchAll(/\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1];
    // Skip anything not resolved against the filesystem: URL scheme, protocol-relative, in-page anchor.
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
    const rel = target.split('#')[0];
    if (rel && !existsSync(resolve(dir, rel))) errors.push(`links to missing ${target}`);
  }
  return errors;
}

// A unit is a top-level directory under skillsDir: one capability, whose SKILL.md is the always-on
// kernel and whose modes/ and reference/ hold flat files. Nested skills (modes/<name>/SKILL.md) no
// longer exist; checkRepository pins the exact mode set, so one cannot reappear unnoticed.
// Returned as [name, root].
export function findUnits(skillsDir) {
  if (!existsSync(skillsDir)) return [];
  return readdirSync(skillsDir)
    .filter((n) => statSync(join(skillsDir, n)).isDirectory())
    .map((n) => [n, join(skillsDir, n)]);
}

// The mode set a unit exposes: modes/<m>.md files plus the verbs of a routing table in SKILL.md whose
// Read cell names a path under the unit (`| verb | \`modes/...\` |`). Paths named by the table must
// exist, so a route cannot outlive the file it points at.
function modeSet(root, raw, err, skill) {
  const modesDir = join(root, 'modes');
  const files = existsSync(modesDir)
    ? readdirSync(modesDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
    : [];
  const table = [];
  for (const row of stripFences(raw).matchAll(/^\|\s*`([a-z][a-z-]*)`\s*\|([^\n]*)$/gm)) {
    const path = row[2].match(/`((?:modes|reference)\/[^`\s]+)`/)?.[1];
    if (!path) continue;
    table.push(row[1]);
    if (!existsSync(join(root, path))) err(skill, `mode table routes "${row[1]}" to missing ${path}`);
  }
  return new Set([...files, ...table]);
}

// Validate every unit under skillsDir. Returns a deduped array of error strings (empty = valid).
export function validate(skillsDir) {
  const errors = [];
  const err = (skill, msg) => errors.push(`${skill}: ${msg}`);
  const units = findUnits(skillsDir);
  if (units.length === 0) errors.push('no skills found under skills/');

  for (const [skill, root] of units) {
    const skillMd = join(root, 'SKILL.md');
    if (!existsSync(skillMd)) { err(skill, 'missing SKILL.md'); continue; }
    const raw = readFileSync(skillMd, 'utf8');

    // 1. Structural: frontmatter present, required keys, name === directory.
    const fm = parseFrontmatter(raw);
    if (!fm) err(skill, 'SKILL.md has no YAML frontmatter');
    else {
      if (!fm.name) err(skill, 'frontmatter missing `name`');
      else if (fm.name !== skill) err(skill, `frontmatter name "${fm.name}" != directory "${skill}"`);
      if (!fm.description) err(skill, 'frontmatter missing `description`');
    }

    // 2. Referential integrity: every internal `reference/…md` / `modes/…md` mention resolves (fences ignored).
    const scanFiles = [skillMd];
    for (const sub of ['reference', 'modes']) {
      const d = join(root, sub);
      if (existsSync(d)) for (const f of readdirSync(d)) if (f.endsWith('.md')) scanFiles.push(join(d, f));
    }
    // 2b. The decision grammar: a blocking [DECIDE] states what was tried before asking. Every
    // example the model will imitate carries the line, fenced or not; a dormant one-liner has no fields.
    for (const file of scanFiles) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (!/^\s*-\s+\*\*\[DECIDE\]\[blocking\]/.test(line)) return;
        let j = i + 1;
        while (j < lines.length && /^\s+-\s+/.test(lines[j]) && !/^\s+-\s+\*\*\[DECIDE\]/.test(lines[j])) j++;
        if (!lines.slice(i + 1, j).some((l) => /^\s+-\s+derivation:/.test(l))) err(skill, `${file.slice(root.length + 1)}:${i + 1} blocking [DECIDE] without a derivation line (the principle tried, and why it does not decide this)`);
      });
    }
    for (const file of scanFiles) {
      const body = stripFences(readFileSync(file, 'utf8'));
      for (const ref of body.matchAll(/`((?:reference|modes)\/[^`\s]+\.md)`/g)) {
        if (!existsSync(join(root, ref[1]))) err(skill, `${file.slice(root.length + 1)} references missing ${ref[1]}`);
      }
    }

    // 2b. Rung-citation integrity: a `rung N` citation must name a rung of the kernel's numbered
    //     ladder (`N. **…**`). Renumbering a list leaves every cross-reference pointing one item off,
    //     and each still reads as current. Fences and inline code are not citations.
    const rungs = new Set([...stripFences(raw).matchAll(/^(\d+)\. \*\*/gm)].map((m) => Number(m[1])));
    for (const file of rungs.size ? scanFiles : []) {
      const rel = file.slice(root.length + 1);
      let inFence = false;
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (line.trimStart().startsWith('```')) { inFence = !inFence; return; }
        if (inFence) return;
        for (const m of line.replace(/`[^`]*`/g, '').matchAll(/\b[Rr]ung (\d+)\b/g)) {
          if (!rungs.has(Number(m[1]))) {
            err(skill, `${rel}:${i + 1} cites "${m[0]}" but SKILL.md defines rungs ${Math.min(...rungs)}–${Math.max(...rungs)} — point at the rung that now holds the content`);
          }
        }
      });
    }

    // 3. Contract agreement, as reachability: a verb the argument-hint promises (its
    //    first `a|b|…` group, else its first word that is no `[placeholder]`) must have a file or a route; a mode must be
    //    reachable — typed in the hint, named by SKILL.md, or named by a mode SKILL.md names. One
    //    entry routes, so the hint types only what cannot be inferred; a mode nobody reaches is dead.
    const modesDir = join(root, 'modes');
    const modes = modeSet(root, raw, err, skill);
    if (existsSync(modesDir)) {
      const h = (fm?.['argument-hint'] ?? '').replace(/\[[a-z ]+\]/g, ' '); // placeholders ([goal], [args]) are no verbs
      const hintModes = (h.match(/[a-z]+(?:\|[a-z]+)+/)?.[0] ?? h.match(/[a-z]+/)?.[0] ?? '').split('|').filter(Boolean);
      // deferred: with no mode typed in the argument-hint the reachability and stale-verb checks below do not run (a skill may type none); revisit when a skill with modes ships without a hint.
      for (const v of hintModes) if (!modes.has(v)) err(skill, `argument-hint promises "${v}" but no modes/${v}.md or route exists (modes != argument-hint)`);
      const named = (text) => new Set([...stripFences(text).matchAll(/`modes\/([a-z][a-z-]*)\.md`/g)].map((m) => m[1]));
      const reach = new Set([...hintModes, ...named(raw)]);
      for (const m of [...reach]) if (existsSync(join(modesDir, `${m}.md`))) for (const n of named(readFileSync(join(modesDir, `${m}.md`), 'utf8'))) reach.add(n);
      for (const m of [...modes].sort()) if (hintModes.length && !reach.has(m)) err(skill, `mode "${m}" is unreachable: not typed in argument-hint, not named by SKILL.md or by a mode it names`);
      // A mode the hint does not type is reached through the route: an example that types it teaches a verb that is gone.
      for (const file of hintModes.length ? [...scanFiles, join(root, 'README.md')].filter(existsSync) : []) {
        for (const t of readFileSync(file, 'utf8').matchAll(new RegExp(`(?:^|[\\s\x60>*(])/${skill}(?::${skill})?\\s+([a-z][a-z-]*)`, 'gm'))) {
          if (modes.has(t[1]) && !hintModes.includes(t[1])) err(skill, `${file.slice(root.length + 1)}: \`/${skill} ${t[1]}\` types a mode the argument-hint does not; write the request as a goal (\`/${skill} fix G-001\`)`);
        }
      }
    }

    // 4. Mode dependency agreement: a mode file may not cite a reference it does not declare. A mode
    //    declares its load set on its own `Load:` line (where the kernel's router sends the model,
    //    so the kernel pays nothing for it), or in a mode-table row of SKILL.md. The declaration may
    //    list MORE than the mode cites (a mode can need a contract without naming its path), never
    //    less: otherwise a fresh-session run that loads only the declared set is missing a reference
    //    the mode's own steps require. Subset, not equality, is the invariant.
    if (existsSync(modesDir)) {
      const refsIn = (text, re) => new Set([...text.matchAll(re)].map((r) => r[1]));
      const rows = new Map();
      for (const row of raw.matchAll(/^\|\s*([a-z][a-z-]*)\s*\|([^\n]*)\|/gm)) {
        const refs = refsIn(row[2], /(reference\/[a-z-]+\.(?:md|json))/g);
        if (refs.size) rows.set(row[1], refs);
      }
      for (const file of readdirSync(modesDir).filter((f) => f.endsWith('.md'))) {
        const body = readFileSync(join(modesDir, file), 'utf8');
        const cited = refsIn(body, /`(reference\/[a-z-]+\.(?:md|json))`/g);
        if (cited.size === 0) continue; // cites nothing, so nothing can be omitted — no declaration required
        const mode = file.slice(0, -3);
        const load = body.match(/^Load:([^\n]*)$/m);
        if (!load && !rows.has(mode)) { err(skill, `modes/${file} cites references but declares none — no Load: line and no row for "${mode}" in the mode table`); continue; }
        const declared = new Set([...(rows.get(mode) ?? []), ...(load ? refsIn(load[1], /`(reference\/[a-z-]+\.(?:md|json))`/g) : [])]);
        for (const ref of cited) {
          if (!declared.has(ref)) err(skill, `modes/${file} cites ${ref} but its declaration (Load: line or the mode table row for "${mode}") omits it`);
        }
      }
    }

    // 4b. Worked examples match the Decision template (checkDecisionExamples).
    if (existsSync(modesDir)) {
      for (const file of readdirSync(modesDir).filter((f) => f.endsWith('.md'))) {
        const text = readFileSync(join(modesDir, file), 'utf8');
        for (const e of [...checkDecisionExamples(text), ...checkRootDecisions(text), ...checkFindingExamples(text)]) err(skill, `modes/${file} ${e}`);
      }
    }

    // 5. The always-on body stays lean (derivation at KERNEL_TOKEN_CAP).
    const tokens = estimateTokens(raw);
    if (tokens > KERNEL_TOKEN_CAP) {
      err(skill, `SKILL.md is ~${tokens} tokens (kernel max ~${KERNEL_TOKEN_CAP}: the always-on body is paid on every turn, compaction and subagent; move depth into a mode)`);
    }

    // 6. README drift: a `/<skill> <verb>` the README shows must be a mode that exists.
    const readmePath = join(root, 'README.md');
    if (existsSync(readmePath) && existsSync(modesDir)) {
      const readme = readFileSync(readmePath, 'utf8');
      const fileModes = modes;
      // Only command references inside code (inline `…` or fenced ```…```) count as mode claims —
      // prose like "run /devanity on any PR" must not flag `on` as a nonexistent mode.
      const code = [...readme.matchAll(/`[^`\n]+`/g), ...readme.matchAll(/```[\s\S]*?```/g)].map((c) => c[0]).join('\n');
      for (const m of code.matchAll(new RegExp(`/${skill}\\s+([a-z-]+)`, 'g'))) {
        if (!fileModes.has(m[1])) err(skill, `README references /${skill} ${m[1]} but no such mode exists (no modes/${m[1]}.md and no route in the mode table)`);
      }
    }

    // 7. Every relative link in the skill README resolves (checked whether or not modes/ exists).
    for (const e of checkRelativeLinks(readmePath)) err(skill, `README.md ${e}`);
  }

  return [...new Set(errors)];
}

// The modules a source names in an ordinary import, export … from, or require.
// deferred: a tripwire over text, not a parser, so it can err both ways. A load it misses (a name built
// at run time, another loader, a comment marker inside a string on the same line) is review's to catch,
// and one it reads in a string or a trailing comment is reworded; revisit when a dependency gets past it.
export function loadsOf(source) {
  const code = source.replace(/^[ \t]*\/\*[^]*?\*\//gm, '').replace(/(^|\s)\/\/.*$/gm, '');
  const called = [...code.matchAll(/\b(?:require|import)\s*\(\s*(['"`])([^'"`\n$]+)\1/g)].map((m) => m[2]);
  const stated = [...code.matchAll(/(?:^|[;}])\s*(?:import|export)\b\s*(?:[^'"`;()]*?\bfrom\s*)?['"]([^'"\n]+)['"]/gm)].map((m) => m[1]);
  return [...called, ...stated];
}

// The repository around the skill, checked against what is on disk: the deliberate capability, mode
// and agent sets, retired names and token spellings, canonical repository identity, one release
// version, protocol JSON, and the ported harness attribution.
export function checkRepository(root) {
  const errors = [];
  const fail = (message) => errors.push(message);
  const read = (path) => readFileSync(join(root, path), 'utf8');

  const requiredFiles = [
    'plugin/skills/devanity/SKILL.md',
    'plugin/skills/devanity/README.md',
    'plugin/skills/devanity/reference/vocabulary.md',
    'plugin/skills/devanity/reference/quality.md',
    'plugin/skills/devanity/reference/baseline.md',
    'plugin/skills/devanity/reference/change.schema.json',
    'plugin/skills/devanity/reference/rules.schema.json',
    'plugin/agents/worker.md',
    'plugin/agents/verifier.md',
    'CONTRIBUTING.md',
    'evals/README.md',
    'evals/harness/tasks.py'
  ];
  for (const path of requiredFiles) if (!existsSync(join(root, path))) fail(`missing required artifact: ${path}`);

  // One capability with modes (decision of 2026-09-23): a new top-level
  // capability or a new mode is an architectural decision, not a free directory. The second,
  // scorecard, is the registry at the core (2026-12-12).
  const expectedSkills = ['devanity', 'scorecard'];
  const skillDirs = readdirSync(join(root, 'plugin', 'skills')).filter((name) => statSync(join(root, 'plugin', 'skills', name)).isDirectory()).sort();
  if (skillDirs.join(',') !== expectedSkills.join(',')) {
    fail(`plugin/skills/ must be the deliberate capability set (${expectedSkills.join(', ')}); found: ${skillDirs.join(', ')}`);
  }
  // One flat file per procedure: the modes the argument-hint types, plus the route (lead) and improve, which the route reaches.
  const expectedModes = ['architect.md', 'audit.md', 'debt.md', 'improve.md', 'init.md', 'lead.md', 'plan.md', 'review.md'];
  const modeEntries = existsSync(join(root, 'plugin/skills/devanity/modes')) ? readdirSync(join(root, 'plugin/skills/devanity/modes')).sort() : [];
  if (modeEntries.join(',') !== expectedModes.join(',')) {
    fail(`plugin/skills/devanity/modes must be the deliberate mode set (${expectedModes.join(', ')}); found: ${modeEntries.join(', ')}`);
  }

  const expectedAgents = ['implementer.md', 'oracle-author.md', 'verifier.md', 'worker.md'];
  const agents = readdirSync(join(root, 'plugin', 'agents')).filter((name) => name.endsWith('.md')).sort();
  if (agents.join(',') !== expectedAgents.join(',')) {
    fail(`plugin/agents/ must be the deliberate role set (${expectedAgents.join(', ')}); found: ${agents.join(', ')}`);
  }

  // Always on is the product: the host loads the skill for any coding task, by a description that says
  // so and names what it is not for, never by a keyword. A key that hides it from the model ends that.
  const always = 'plugin/skills/devanity/SKILL.md';
  const front = existsSync(join(root, always)) ? (/^---\n([^]*?)\n---/.exec(read(always)) || ['', ''])[1] : '';
  if (front.includes('disable-model-invocation')) fail(`${always} sets disable-model-invocation: the skill is always on`);
  const described = (/(?:^|\n)description:([^]*?)(?=\n\S|$)/.exec(front) || ['', ''])[1].replace(/\s#.*/g, '').replace(/\s+/g, ' ');
  for (const phrase of ['any coding task', 'Do NOT use for']) if (!described.includes(phrase)) fail(`${always}: the description lacks "${phrase}"`);
  // The route is the main session's: a subagent works from its own contract.
  for (const name of agents) if (read(`plugin/agents/${name}`).includes('modes/lead.md')) fail(`plugin/agents/${name} loads modes/lead.md: the route is never a subagent's`);
  // Dependency-free: what runs in a user's session or gates CI loads node's own modules, files beside
  // it and, in the band, what the host provides.
  const allowed = (rel, id) => isBuiltin(id) || (id.startsWith('.') && !id.split('/').includes('node_modules'))
    || (rel.startsWith('plugin/hooks/band/') && /^claude-code(?:\/|$)/.test(id));
  for (const dir of ['plugin/hooks', 'plugin/scripts', 'plugin/scorecard', 'scripts']) {
    for (const name of readdirSync(join(root, dir), { recursive: true }).map((n) => String(n).replace(/\\/g, '/')).filter((n) => /\.[cm]?[jt]sx?$/.test(n))) {
      const rel = `${dir}/${name}`;
      for (const id of loadsOf(read(rel))) if (!allowed(rel, id)) fail(`${rel} loads ${id}: only node's own modules and relative files`);
    }
  }

  // Repository migration is complete only when published install/source references use the canonical repo.
  // Derive the legacy tokens so this validator does not contain the literals it is searching for.
  const CANONICAL_REPO = 'usedevanity/skills';
  const legacyRepos = [['ttoss', 'skills'].join('/'), ['TriangulosTecnologia', 'devanity-skills'].join('/')];
  // The tracked files: build output the harness generates (gitignored) is not the repository.
  // Outside a checkout, every file on disk but .git/.
  const textFiles = [];
  const listed = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (path.slice(root.length + 1).startsWith('.git/')) continue;
      if (statSync(path).isDirectory()) walk(path);
      else textFiles.push(path);
    }
  };
  if (listed.status === 0 && listed.stdout.trim()) textFiles.push(...listed.stdout.trim().split('\n').map((f) => join(root, f)).filter((f) => existsSync(f)));
  else walk(root);
  textFiles.splice(0, textFiles.length, ...textFiles.filter((f) => /\.(md|mjs|json|yml|yaml)$/.test(f)));
  for (const file of textFiles) {
    const text = readFileSync(file, 'utf8');
    for (const legacy of legacyRepos) if (text.includes(legacy)) fail(`${file.slice(root.length + 1)} still references ${legacy}; the repository is ${CANONICAL_REPO}`);
  }

  // What the model loads speaks one interface: the `/devanity <verb>` invocations and one spelling of
  // each status token. The retired skill names (and their `/name` commands) and the spaced spellings
  // of the underscore tokens are what the pre-C1 files used; a file that reintroduces one teaches the
  // model a command that does not exist or a token no parser expects. The docs a person reads speak
  // the same interface: only the history keeps the old names, the dated results;
  // the harness names the released version's commands.
  const retiredNames = /\b(?:maestro|archer|guardian)\b/i;
  const spacedTokens = /\b(?:NOT VERIFIED|INVALID TARGET|NOT RUN|NOT ADJUDICATED|NOT FALSIFIED)\b/;
  // The harness keeps them too: it runs the released version, whose commands still carry them.
  const history = ['evals/results/', 'evals/harness/'];
  const read_by_people = (rel) => rel.startsWith('docs/') || rel.startsWith('evals/') || rel.startsWith('scripts/') || rel.startsWith('plugin/') || !rel.includes('/');
  for (const file of textFiles) {
    const rel = file.slice(root.length + 1);
    const loaded = rel.startsWith('plugin/skills/') || rel.startsWith('plugin/agents/');
    if (rel === 'scripts/validate.mjs') continue;   // it names them to find them
    if (!loaded && (!read_by_people(rel) || history.some((h) => rel.startsWith(h)))) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const name = line.match(retiredNames);
      if (name) fail(`${rel}:${i + 1} names the retired "${name[0]}"; the interface is /devanity <verb>`);
      const token = loaded && line.match(spacedTokens);
      if (token) fail(`${rel}:${i + 1} spells "${token[0]}"; the token is ${token[0].replace(' ', '_')}`);
    });
  }

  // The harness instruments are ported from ponytail (MIT). Every ported file carries its attribution
  // header and the full notice ships next to them; a rewrite that drops either is a licence defect.
  const portedHarnessFiles = ['run.py', 'selftest.py', 'tasks.py', 'complete.py'];
  if (!existsSync(join(root, 'evals/harness/LICENSE-ponytail'))) fail('evals/harness/LICENSE-ponytail is missing');
  for (const name of portedHarnessFiles) {
    const path = `evals/harness/${name}`;
    if (!existsSync(join(root, path))) { fail(`missing ported harness file: ${path}`); continue; }
    const head = read(path).split('\n').slice(0, 6).join('\n');
    if (!/Ported from ponytail \(https:\/\/github\.com\/DietrichGebert\/ponytail\)/.test(head) || !/MIT License/.test(head)) {
      fail(`${path} lacks the ponytail MIT attribution header in its first lines`);
    }
  }

  const parseJson = (path) => {
    try { return JSON.parse(read(path)); }
    catch (error) { fail(`${path} is not valid JSON: ${error.message}`); return null; }
  };

  // One release version: the manifest's, restated wherever a person or the model reads it.
  const version = parseJson('plugin/.claude-plugin/plugin.json')?.version;
  const kernelVersion = read('plugin/skills/devanity/SKILL.md').match(/^\s*version:\s*(\S+)/m)?.[1];
  if (!version) fail('plugin/.claude-plugin/plugin.json has no version');
  else {
    if (kernelVersion !== version) fail(`plugin/skills/devanity/SKILL.md metadata version ${kernelVersion} != plugin.json ${version}`);
    for (const path of ['README.md', 'plugin/skills/devanity/README.md', 'evals/kernel-sentences.md']) {
      const named = [...read(path).matchAll(/\b\d+\.\d+\.\d+(?:-[a-z0-9.]+)?\b/g)].map((m) => m[0]).filter((v) => v !== version);
      if (!read(path).includes(version)) fail(`${path} does not state the release version ${version}`);
      if (named.length) fail(`${path} names version(s) ${[...new Set(named)].join(', ')}; the release is ${version}`);
    }
  }

  const schema = parseJson('plugin/skills/devanity/reference/change.schema.json');
  if (schema) {
    if (schema.title !== 'Devanity Open Change') fail('change.schema.json has unexpected title');
    const required = new Set(schema.required ?? []);
    for (const key of ['id', 'state', 'intent', 'scope', 'requirements', 'decisions', 'impact', 'authority', 'verification', 'execution', 'evidence', 'findings', 'completion']) {
      if (!required.has(key)) fail(`change.schema.json must require ${key}`);
    }
    if (!String(schema.$id ?? '').includes(CANONICAL_REPO)) fail('change.schema.json $id must use the canonical repository');
    const ceiling = schema.properties?.authority?.properties?.ceiling?.enum ?? [];
    for (const action of ['observe', 'recommend', 'prepare', 'execute', 'commit', 'merge', 'deploy']) {
      if (!ceiling.includes(action)) fail(`change.schema.json authority ceiling missing ${action}`);
    }
  }

  // The installable unit: the marketplace installs plugin/ and nothing else, so it holds only what a
  // session runs or the init mode copies, carries the licence, and reaches nothing outside itself.
  const market = parseJson('.claude-plugin/marketplace.json');
  if (market && (market.plugins ?? []).map((p) => p.source).join(',') !== './plugin') fail('.claude-plugin/marketplace.json must install ./plugin, the one installable unit');
  const unit = ['.claude-plugin', 'LICENCE', 'agents', 'hooks', 'scorecard', 'scripts', 'skills', 'templates'];
  const shipped = existsSync(join(root, 'plugin')) ? readdirSync(join(root, 'plugin')).sort() : [];
  if (shipped.join(',') !== unit.join(',')) fail(`plugin/ must hold exactly ${unit.join(', ')} (what installs is what runs); found: ${shipped.join(', ')}`);
  if (existsSync(join(root, 'plugin/LICENCE')) && read('plugin/LICENCE') !== read('LICENCE')) fail('plugin/LICENCE must be a copy of LICENCE: the licence travels with what installs');
  // Every file under plugin/, whatever its extension (a local install copies the directory as it is
  // on disk); binary files are not text and cite nothing.
  const pluginFiles = [];
  const walkPlugin = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walkPlugin(path);
      else if (!readFileSync(path).includes(0)) pluginFiles.push(path);
    }
  };
  if (existsSync(join(root, 'plugin'))) walkPlugin(join(root, 'plugin'));
  // Every ${CLAUDE_PLUGIN_ROOT}/<path> the plugin names resolves inside it: that variable is the
  // installed copy's root, so a path outside plugin/ is a command that fails on the user's machine.
  for (const file of pluginFiles) {
    const rel = file.slice(root.length + 1);
    // The expansion as the shell reads it: `$VAR`, or `${VAR…}` up to its own closing brace, whatever
    // operator it carries (`:-`, `-`, `:?`, `%`, one nested `${…}`), then an optional closing quote,
    // bare or escaped inside hooks.json's JSON, then the path. Each character has one way to match,
    // so the scan is linear. A doubled slash is the same path to the shell: `//..` still climbs out.
    const EXPANSION = /\$(?:\{CLAUDE_PLUGIN_ROOT(?!\w)(?:[^{}$]|\$(?!\{)|\$\{[^{}]*\})*\}|CLAUDE_PLUGIN_ROOT\b)\\?["']?\/([A-Za-z0-9_./-]+)/g;
    for (const m of readFileSync(file, 'utf8').matchAll(EXPANSION)) {
      const target = posix.normalize(m[1].replace(/^\/+/, ''));
      if (target.startsWith('..') || !existsSync(join(root, 'plugin', target))) fail(`${rel} runs \${CLAUDE_PLUGIN_ROOT}/${m[1]}, which is not in plugin/: an installed copy has no such file`);
    }
  }

  // What installs cites nothing that does not install with it: a design document, a plan or a feature id
  // of this repository named from plugin/ is a pointer an installed copy cannot follow.
  // SPEC and PLAN in capitals only: `plan` is a mode. A feature or plan-item id is dotted (F2.2b, A4.2): bare F1 is a
  // phase, a key or a score. A guardrail number has one or two digits. A docs/ or evals/ path (bare,
  // or after ./) is a citation when it names something inside them in this repository, with or
  // without .md: a reader's own docs/ is not one, unless its name is also one of this repository's,
  // where an installed reader cannot tell the two apart either, so the sentence is reworded. URLs
  // are skipped: they resolve anywhere.
  const cited = (line) => {
    const bare = line.replace(/https?:\/\/\S+/g, '');
    const repoPath = [...bare.matchAll(/(?<![\w.-])(?<!(?<!\.)\/)(?:docs|evals)\/[\w.-][\w./-]*/g)]
      .map((m) => m[0].replace(/[./]+$/, ''))
      .find((rel) => rel.includes('/') && (existsSync(join(root, rel)) || existsSync(join(root, `${rel}.md`))));   // a name inside, not the bare directory
    return bare.match(/\bSPEC\b|\bPLAN\b|\bFASE-[A-Z]\b|\b[AF][0-9]+\.[0-9]+[a-z]?\b|\bCONTRIBUTING\.md\b/) || bare.match(/\bguard-?rails?\s*[-#]?\s*[0-9]{1,2}\b/i) || (repoPath && [repoPath]);
  };
  for (const file of pluginFiles) {
    const rel = file.slice(root.length + 1);
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const hit = cited(line);
      if (hit) fail(`${rel}:${i + 1} cites "${hit[0].trim()}", which does not install with the plugin; state the reason in place`);
    });
  }
  // every file under hooks/, its modules' folder included
  for (const name of existsSync(join(root, 'plugin/hooks')) ? readdirSync(join(root, 'plugin/hooks'), { recursive: true }).map((n) => String(n).replace(/\\/g, '/')) : []) {
    if (statSync(join(root, 'plugin/hooks', name)).isDirectory()) continue;
    if (/\.\.[\\/]\.\.|'\.\.', '\.\.'/.test(read(`plugin/hooks/${name}`))) fail(`plugin/hooks/${name} reaches outside the plugin; an installed copy has nothing there`);
  }

  // Every public skill should install from the canonical repository; agents remain optional companions.
  for (const skill of expectedSkills) {
    const path = `plugin/skills/${skill}/README.md`;
    if (!existsSync(join(root, path))) fail(`${skill} missing README.md`);
    else if (!read(path).includes(CANONICAL_REPO)) fail(`${path} does not name the canonical install source`);
  }
  return errors;
}

// CLI: run against this repo's plugin/skills/ plus the root README, and exit non-zero on any error.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const skillsRoot = join(repoRoot, 'plugin', 'skills');
  const errors = [
    ...validate(skillsRoot),
    ...checkRelativeLinks(join(repoRoot, 'README.md')).map((e) => `repo: README.md ${e}`),
    ...checkSkillTotal(skillsRoot, SKILL_TOTAL_BUDGETS).map((e) => `repo: ${e}`),
    ...checkLongLines(join(repoRoot, 'plugin', 'hooks'), HOOK_LONG_LINES).map((e) => `plugin/hooks/${e}`),
    ...checkRepository(repoRoot).map((e) => `repo: ${e}`),
  ];
  if (errors.length) {
    console.error(`✗ validation failed (${errors.length}):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const units = findUnits(skillsRoot);
  const modes = (root) => (existsSync(join(root, 'modes')) ? readdirSync(join(root, 'modes')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)) : []);
  console.log(`✓ ${units.length} capability(ies) valid: ${units.map(([n, r]) => `${n} (modes: ${modes(r).join(', ')})`).join('; ')}`);
}
