# audit

Load: `reference/vocabulary.md`, `reference/quality.md`, `reference/baseline.md`, `reference/claude-code.md`; `reference/adjudication.md` for the fresh-context pass; `reference/rules.schema.json` for the map proposal; `reference/testing.md` for `audit tests`, or once a verification-loop gap needs an oracle designed.

A bounded health review of the working tree in scope: tracked and untracked files, gitignored ones excluded. Read-only: nothing outlives the reply unless the user asks for a record. The words after `audit` are the scope (paths, a package, a domain); with none, ask. `audit instructions [path]` scopes it to the instruction surfaces (`reference/baseline.md`, Deep) beneath the path, or to every one. `audit tests <scope>` is the same audit seen through Testability (Tests lens, below).

## Size first

Probe NUL-safe, over tracked and untracked files alike:

```txt
{ git ls-files -z <scope…>; git ls-files -z --others --exclude-standard <scope…>; } | tr '\0' '\n' | grep -c .   # files
{ git ls-files -z <scope…> <excl…>; git ls-files -z --others --exclude-standard <scope…> <excl…>; } | xargs -0 cat | wc -l   # lines, one total
```

`<scope…>` is one pathspec argument per path, never one quoted string. Binary and generated files (lockfiles, build output, vendored, snapshots, `linguist-generated` in `.gitattributes`) are listed with that reason, never swept, and kept out of every line count: `<excl…>` is one `':(exclude)<glob>'` per such path.

The contract is exhaustive: every file read, every syndrome applied, every dimension scored with a cited check. Past about 100 files or 30k lines it degrades silently. Then propose 2–4 sub-scopes along seams (package, layer, domain) as a `scope` decision (a menu when interactive, `reference/claude-code.md`), and audit the one chosen. Narrowing hides what lives between sub-scopes, such as duplication across them and cycles between them. So still run any repository-wide mechanical check at full width, and list the cross-scope checks you did not run under Coverage. An instruction scope past about 15 surfaces batches the same way: every surface inventoried, the unread ones `pending (batch k)`, the options bounded `audit instructions <directory>` batches under the manifest rule (`reference/baseline.md`); the run that finishes the last batch owes the verdict.

## Instruction surfaces

A surface is one file; for JSDoc/TSDoc, one file's doc blocks, whose claims tag `co-located-spec`, never `instruction-hygiene`. A surface finding anchors as `path:heading:dimension:rule`.

- Name the ambiguity or failure each surface should reduce and the smallest correct surface on the ladder (`reference/quality.md`); prefer enforceable structure to prose, and keep the surface in basis-form. Stale or duplicated text is a finding whose fix removes it; each asserted behavior is verified, or the test that would verify it is named.
- A rule in force with no durable home is a finding whose fix writes that home.
- A named target absent from disk → `absent`, and stop. An unreadable one is `absent (unreadable: <reason>)`.
- No surfaces at all does not end the run: each rule in force with no agent-legible home and no enforcement is a finding. The absence bounds the syndromes, never reconciliation or severity.
- Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/surfaces.mjs"` and cite it, never a hand count. It lists each surface with when it is paid (always, scoped, on demand) and each path or package script it names that resolves nowhere: a claim-diff finding, unless its line names it as one to look for or another repository's. CI fails one that held, broken on an unchanged always-on or scoped line, unless the PR says `reference-change:`.
- `### Surfaces found / reviewed` lists every surface the Deep baseline discovers as `reviewed` (enforced or prose-only, with the load class and bytes `surfaces.mjs` measured) or `absent`. One missing from the list is a defect of the run; the verdict is owed only when every one is dispositioned.
- A fix inside one surface runs as `/devanity fix <path>`, and so does one that writes a missing home: its `fix:` names the new file's path, which its Key carries. One that edits a second file runs as `/devanity fix <Key>`.

## Tests lens

`audit tests <scope>` is this audit, read-only and batched the same way, ranking the missing executable evidence worth adding first, never coverage or test count:

- **Evidence.** The map entry (tier, invariants, `core`, `check`, `tests`), the contracts binding the scope, the test and CI configuration that runs, the existing tests, recorded regressions, the hotspot table; coverage or mutation results only from a tool the repository already runs.
- **Obligations.** Derived on the three axes (`reference/testing.md`), merged per contract, kept only as a `verification-loop` or `executable-spec` finding: a plausible defect the existing evidence lets pass (high-risk behavior with no falsifier, a `core` invariant whose check cannot fail, a regression with no test, a boundary seen only through mocks, a status asserted where the contract is the payload).
- **Order.** Severity, then a `core` or binding invariant, an observed failure, a fidelity gap at a real boundary, hotspot rank, then the cheaper oracle and the dominant fix; importance the repository does not establish stays unknown.
- **Frontier.** The top 1–3 Keys, each with its claim, method and the input that would fail it; coverage bait named and turned down; `none` when nothing earns a test. A view of the findings, never a second list: each is applied with `/devanity fix <Key>`.

## Steps

1. Run the Deep baseline and disposition every item.
2. Apply to every file in scope its syndrome set: the crosswalk checks for code, and the instruction syndromes for instruction surfaces, skill files included (`reference/quality.md`).
3. Give every dimension in `reference/quality.md` a status, one row each, derived from this run's open findings and never judged apart from them:
   - examined with a cited check → `GOOD` (no open finding) · `WEAK` (only P2/P3) · `BAD` (a P0/P1 is open; if accepted, `BAD — accepted risk`, never upgraded);
   - `NOT_RELEVANT` → the scope holds no artifact the dimension governs; cite why;
   - `UNKNOWN` → relevant and addressed, but the evidence is insufficient or unsafe to obtain; cite why. No cited check → `UNKNOWN`, never `GOOD`. An open P0/P1 wins over `UNKNOWN`.
   - A relevant dimension skipped for capacity is not dispositioned: end with `### Verdict none — audit completion pending` and propose a narrower scope.
4. Roll the statuses up into the Foundations (`reference/quality.md`). For Observability and Reversibility, say what the scope has (a runtime signal tied to a property; rollback, flags, reversible migrations) or lacks, with evidence.
5. Reconcile declared against enforced rules, and check that boundaries are enforced.
6. Rank the hotspots (below) and order the findings by them.
7. List the findings, a decision for each owed stop, and a safe sequence. `AUDIT_BACKLOG` is the only terminal verdict, whatever the finding count.
8. Propose the map entries and the ratchets (below).

## Hotspots

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/hotspots.mjs" -- <scope…>` and cite its table; never recount by hand. It ranks tracked files by change frequency over the last 300 commits from HEAD (so the same HEAD ranks the same) times their line count, lockfiles and minified output excluded, and says when the ranking covers the whole history. It prints `frequency UNKNOWN` on a shallow clone: report that, never extrapolate. When a ratchet's metric runs, rank by it instead of line count.

## Map proposal

Draft or amend `devanity.rules.json` (`reference/rules.schema.json`): one entry per path whose rule differs from the defaults, each field with its evidence.

- `tier`: set by directory (`src/billing/**`); a file glob only for an exception inside one. `high-risk` where a change alters a guarded contract (the membership test of `reference/quality.md`, Severity), never every file of a high-risk domain: its docs and fixtures take their own tier. `trivial` for docs and generated output, never for an instruction surface (`CLAUDE.md`, `AGENTS.md`, `.claude/**`, skill, mode and agent files), which is `normal` at least.
- `check`: a command the repository already runs (CI, package scripts), never invented, and one the CI job can run on its runner: one that needs a service the job does not provide (a database, docker) is replaced by the narrower command that runs without it, or by none. Every high-risk path, and every path with no check that could fail for it, gets one, or a report line saying none exists and why (the schema has no field for it): the Stop oracle runs only the declared check.
- `write`: on a high-risk entry whose check is strong, `"write": "oracle"` lets that check stand in for a typed permission. Propose it only on evidence: `node "${CLAUDE_PLUGIN_ROOT}/scripts/mutants.mjs" --base <ref> --check <the check> -- <the area>`, the survivors listed (each a line the tests do not pin); a human accepts it by PR, never this run.
- `purpose`: one line, what the path is, in the repository's own words (a README, an ADR).
- `invariants`: what never changes there, each from a test, an ADR, a rule in force or a finding; none found → omit it, never guess.
- The order of drivers: mine it before anyone is asked. When ADRs, reverted commits, review threads or the code's own trade-offs show which driver wins a conflict (correctness over speed, simplicity over flexibility), propose it as a principle `{ "id": "P-…", "kind": "order", "rule": "correctness > simplicity > speed", "declared": true }` on the area it governs, each ranking with its evidence, for confirmation in batch. A trade the order ranks is then derived; only a conflict it does not rank reaches a human, whose `a > b` answer extends it.
- `core: true`: only for a path the repository's own evidence names as the stable center (an ADR, or the module the others depend on whose invariants tests pin), never by taste, and orthogonal to `tier`. A `core` invariant with no check that fails when it breaks is a finding: promote it from prose to a test the path's `check` runs.
- `verifiers` (top level): the files the declared checks read (`package.json` for `npm test`, `pytest.ini`, `jest.config.*`, a root `conftest.py`), so the CI job treats weakening one next to code as a verifier change.
- Boundaries stay in `balance.json`, never in the map, and Devanity never reads that file: Balance crosses the two. Where the repository has one, cite Balance's assessment (`/balance:assess`): `software.authority.boundaries-owned` names each boundary with no path of the map, a rule about imports and no entry saying who may change the place: propose the entry, or say why the defaults serve. `software.authority.high-risk-bounded` names each high-risk or core path with no boundary: a finding for Balance's `declare`, never a boundary written here. Balance not available → `NOT_RUN: Balance not available`, never a hand comparison. An invariant of the map that speaks of imports is a boundary's to state: propose it to `declare`; it leaves the map once a boundary holds it.
- Owners stay in `CODEOWNERS`, never in the map. `tests` globs only when the naming differs from the defaults.
- Each glob matches a tracked file under the loader's glob semantics, which a `git ls-files` pathspec does not share: once the file is on disk, `node "${CLAUDE_PLUGIN_ROOT}/scripts/devanity-rules-ci.mjs" --self-check` (one parent commit needed) refuses a dead path, as the CI job does. Until then the match is `NOT_RUN`.

Show the whole file. The guards read it, so writing it is a hook-affecting change: this run never writes it.

## Ratchets

A ratchet freezes the legacy in a baseline and fails only what gets worse. Propose one, as a finding, for each class a gate can decide that recurs or sits in a top hotspot:

- **Tool:** one the repository already runs first; otherwise the stack's standard (Foundations, `reference/quality.md`). It is the repository's dependency, proposed for its PR; devanity never adds one.
- **Threshold:** measured, never a default. Run the metric over the scope and pipe one `<value> <file or function>` line per unit into `node "${CLAUDE_PLUGIN_ROOT}/scripts/calibrate.mjs"`; cite its median, p90 and max, and take its limit and baseline: the limit sits where only genuine outliers report, and today's outliers go into the baseline, never into a looser limit.
- **Where it fires:** a CI step, or the map's `check`. A new dependency or a CI change is a trade: propose and stop.

## Output

```md
### Verdict AUDIT_BACKLOG | none — audit completion pending
### Scope audited
### Surfaces found / reviewed   instruction scope only
### Coverage                 files read · checks and results, with side effects · `focused check: none` when none exists · what was not checked
### Baseline                 every item enforced / prose-only / absent, and where it runs
### Dimension status         a table: Dimension | Status | Evidence, one row per dimension
### Foundations              one line each: rolled-up status · evidence
### Verification frontier    `audit tests` only: up to 3 Keys with their falsifiers, the coverage bait turned down, or `none — <why the material obligations already have evidence>`
### Hotspots                 the top files: commits × complexity, or `UNKNOWN — <reason>`
### Required fixes
### Suggested improvements
### Decisions                only when one is owed
### Suggested sequence
### Do-not-touch without approval
### Map proposal             the whole devanity.rules.json with evidence per field, or `none — the map already reflects this audit`
### Ratchets                 one finding each, or `none — <reason>`
### First safe improvement   a runnable `/devanity fix <ref>` (the route reaches `modes/improve.md`); it ends the report
```

## Example

Scope `src/payments`.

```md
### Verdict AUDIT_BACKLOG

### Scope audited
src/payments (probe: 14 files, 2.1k lines)

### Coverage
Read 14/14 files; checks: per-file syndrome sweep, tsc config resolved, CI workflow read, claim diff CLAUDE.md vs scripts. Not checked: runtime behavior of the totals path (no test covers it: G-001).

### Baseline
Enforced: strict TS (tsconfig), lint and unit tests (CI test job). Prose-only: "always use money integers" (CLAUDE.md). Absent: pre-commit hooks, coverage gate, devanity.rules.json. Instruction surfaces: root CLAUDE.md only.

### Dimension status
| Dimension | Status | Evidence |
| --- | --- | --- |
| compressibility | GOOD | per-file sweep: largest file 210 lines, no cross-layer logic |
| executable-spec | BAD | "money integers" rule prose-only: open P1 G-002 |
| co-located-spec | GOOD | totals.spec.md present, states non-goals |
| verification-loop | BAD | focused check: none for the totals path: open P0 G-001 |
| boundary-integrity | GOOD | import sweep: payments never imported outside its package |
| pattern-hygiene | WEAK | syndrome sweep 14/14: no copied workaround; complexity unbounded: open P2 G-005 |
| debt-containment | GOOD | 1 TODO, visible and linked to an issue |
| instruction-hygiene | GOOD | syndrome pass on CLAUDE.md: no hits |

### Foundations
Executable Intent BAD · G-002
Testability BAD · G-001
Understandability WEAK · G-005
Deterministic Guardrails GOOD · import sweep
Observability absent · nothing signals a totals mismatch (G-001)
Reversibility present · totals computed on read, never stored

### Hotspots
`src/payments/totals.ts` 23 commits × 210 lines · `src/payments/refunds.ts` 9 × 140 · the rest ≤ 3 commits. G-001 sits in the top hotspot.

### Required fixes
- **[P0][dominant][G-001][verification-loop][enforcement] Float arithmetic on money in `sumLineItems`**
  - fix: integer cents, plus a test in the suite CI already runs  ·  src/payments/totals.ts:31
  - why: `10.10+20.20+30.30 !== 60.6` and no test covers it: billing drift.
  - if skipped: an order of three items at 10.10, 20.20 and 30.30 is charged 60.599999… and the refund of it fails to match.
  - basis: checked: the failing case becomes the test; no API change; one deterministic case in a suite CI already runs (de minimis, named).
  - Key: src/payments/totals.ts:sumLineItems:verification-loop:float-money
- **[P1][trade][G-002][executable-spec][enforcement] "money integers" rule unenforced**
  - fix: a lint rule banning float literals in `src/payments/**`, wired into CI  ·  CLAUDE.md:31
  - why: CLAUDE.md states the rule and nothing fails when it is broken; G-001 is that break, shipped.
  - if skipped: the next tax or discount helper in `src/payments` multiplies a float again, and only a customer notices.
  - basis: trade: no installed rule decides it, so it needs a plugin, cost unpriced; whether the rule is durable intent is G-004.
  - Key: CLAUDE.md:money-rule:executable-spec:prose-only

### Suggested improvements
none

### Decisions
- **[DECIDE][blocking][G-004][rule] Is "money integers" a contract worth a gate?**
  - axis: payments × money-representation
  - rule: money is integer cents.
  - derivation: none applies.
  - context: the rule is prose only · anchors G-002
  - options: enforce → G-002's lint gate; also decides that `applyDiscount` returns cents too · demote → the line becomes guidance, G-002 closes; also decides that a float total in a new helper ships · defer → dormant, worth doing when the next money bug lands; also decides nothing until then.
  - recommendation: enforce, p=0.7; G-001 is the prose rule failing once already.
  - if undecided: re-surfaces on the next audit.

### Suggested sequence
G-001 once a human permits the write (`/devanity allow src/payments/**`, a permission, not a decision); then G-002 per G-004.

### Do-not-touch without approval
Anything altering the billing path, `sumLineItems` included: high-risk, written only under `/devanity allow src/payments/**` or the `go` of its change.

### Map proposal
`{ "version": 1, "paths": { "src/payments/**": { "tier": "high-risk", "check": "pnpm test --filter payments", "purpose": "order totals, refunds and payment capture", "invariants": ["money is integer cents"] } } }`
Evidence: tier, G-001 (billing arithmetic); check, the command the CI test job runs; purpose, src/payments/README.md:1; invariant, CLAUDE.md:31, pending G-004; glob match NOT_RUN until the file is written (self-check).

### Ratchets
- **[P2][trade][G-005][pattern-hygiene][enforcement] Function complexity unbounded in `src/payments`**
  - fix: ESLint `complexity: ["error", 12]` in the existing eslint.config.js, today's two offenders in ESLint bulk suppressions, run by the CI lint job  ·  eslint.config.js:1
  - why: over 61 functions, median 3, p90 8, max 19; a limit of 12 reports only `sumLineItems` and `applyRefund`, both in the top hotspots.
  - if skipped: the next branch added to `applyRefund` lands unreviewed for complexity, in the file that already changes most.
  - basis: trade: the rule joins an existing config, but the suppressions file is a new config surface.
  - Key: eslint.config.js:complexity:pattern-hygiene:complexity-ratchet

### First safe improvement
`/devanity fix G-001`: high-risk class, so it proposes the patch and stops for the permission.
```

## Example: instruction scope

`audit instructions` in a repository with a 412-line root `CLAUDE.md`, no `AGENTS.md`, and a README that says the team also works in Codex.

```md
### Verdict AUDIT_BACKLOG

### Scope audited
instruction surfaces, whole repository (Deep inventory: 1 on disk)

### Surfaces found / reviewed
- `CLAUDE.md` — reviewed: prose-only, always-on, 18,402 B (412 lines)
- `AGENTS.md`, `.claude/rules/**`, `.github/copilot-instructions.md`, `.cursorrules`, skill files — absent

### Dimension status
| Dimension | Status | Evidence |
| --- | --- | --- |
| compressibility | NOT_RELEVANT | no code in an instruction scope |
| executable-spec | NOT_RELEVANT | no code in an instruction scope |
| co-located-spec | NOT_RELEVANT | no `*.spec.md` or doc blocks among the surfaces |
| verification-loop | NOT_RELEVANT | no code in an instruction scope |
| boundary-integrity | NOT_RELEVANT | no code in an instruction scope |
| pattern-hygiene | NOT_RELEVANT | no code in an instruction scope |
| debt-containment | NOT_RELEVANT | no code in an instruction scope |
| instruction-hygiene | BAD | open P1 G-001, G-002 |

### Required fixes
- **[P1][dominant][G-001][instruction-hygiene][prose] `CLAUDE.md` grown into a manual, with a stale command**
  - fix: cut it to what only Claude needs, each removed block replaced by a pointer to its home  ·  CLAUDE.md:88
  - why: claim diff: CLAUDE.md:88 runs `npm run test:unit`, which package.json does not define; lines 210–370 repeat README.md's setup. 412 lines against the 200-line bound.
  - if skipped: every session pays the 412 lines, and the next one told to run the unit tests runs a script that does not exist.
  - basis: checked: every removed block has a home (README.md, or AGENTS.md after G-002); one file; no rule dropped.
  - Key: CLAUDE.md:Testing:instruction-hygiene:manual-growth
- **[P1][dominant][G-002][instruction-hygiene][prose] No home Codex reads for the rules in force**
  - fix: create `AGENTS.md` holding the four cross-tool rules of CLAUDE.md:12–30  ·  AGENTS.md (new)
  - why: README.md:5 names Codex, which reads AGENTS.md and never CLAUDE.md: its sessions run with none of the rules.
  - if skipped: a Codex session commits to `main` directly, the rule CLAUDE.md:14 forbids, and nothing told it.
  - basis: checked: one new file whose content exists; propagation, not an empty axis (`reference/quality.md`, Basis-form).
  - Key: AGENTS.md:(new):instruction-hygiene:missing-home

### First safe improvement
`/devanity fix AGENTS.md`: creates the missing home G-002 names.
```
