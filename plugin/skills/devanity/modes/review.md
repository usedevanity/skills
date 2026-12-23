# review

Load: `reference/vocabulary.md`, `reference/quality.md`, `reference/baseline.md`; `reference/claude-code.md` and `reference/adjudication.md` for menus and the fresh-context pass.

Judge the current diff before it lands. Read-only: nothing outlives the reply unless the user asks for a record. A path after `review` narrows the diff.

## Steps

1. **Fast path.** For a typo, comment, formatting, docs-only or localized non-behavioral diff, read all of it, skip discovery, and return `PASS (trivial: <class>; checked: not misleading, no contract/verification/ambiguity change)`. The fast path is forfeited if any of those checks fails, or if the diff touches an instruction surface (skill files included).
2. **Re-review.** When this change was reviewed earlier in this session, or the user points at that review, the target is the diff since it plus its open findings: mark each open one `fixed` or `open`, and judge only the lines the delta changed. A new finding on lines that review already saw enters only at P0, tagged `missed earlier`; one on prose a fix wrote → `none — fix diverges`, fix `delete`. A Key a human already answered stays answered (`reference/vocabulary.md`, Decision).
3. **Baseline.** Run Light, and escalate to Deep on the triggers in `reference/baseline.md`. Record which one you ran and why.
4. **Account for every file.** List the changed files from the baseline commands. `reviewed N/N` comes from that list, never from memory, and a read that failed or was cut short counts as unreviewed. Size the diff with `git diff --stat HEAD` plus the untracked files, or with the branch diff.
   - Over about 15 files or 800 changed lines: capture the run manifest, group the files by package or domain, and keep a ledger of `group → files → reviewed | pending`.
   - Over about 50 files or 3k lines (the human may override, e.g. for a rename-only sweep): review the highest-risk group, run repository-wide mechanical checks at full width, and mark the rest `pending (batch k)`. Emit a `scope` decision whose options are the batches or splitting the PR, and end with `### Verdict none — scope decision owed`. Later batches end with `none — review completion pending (k/n groups)`. The run that finishes the last group reconciles the findings and owes the one verdict.
5. **Defect pass.** Before any dimension, ask whether the change is right where it runs, not only in its lines: read the code connected to the diff (every caller of a changed function, signature, return value or raised error, found by grep, and what it calls), the load it will carry (the input size, the rate, the concurrency the path sees), and name the caller outside the diff that breaks. A defect found there is a finding on that caller's path, cited at its line, with the diff's line as the cause.
6. **Judge.** Cover each relevant dimension (`reference/quality.md`, relevance and sufficiency), the instruction syndromes on instruction surfaces, basis-form drift in both directions, what the diff re-implements or adds with one use (the fix that deletes comes first), what it removes that ran (each with the reason it was there, or a finding: `reference/quality.md`, Removal), and reconciliation of the rules the diff touches (`reference/baseline.md`). For a surface written this session, run the self-review (`reference/quality.md`).
7. **Plan drift.** If a `/devanity plan` Change from this session covers the diff, compare what was delivered with its scope, non-goals and slices. An undeclared deviation is a finding: scope creep or a stale plan, judged on the evidence.
8. **Conformance.** Check the diff against every accepted ADR or architecture decision that governs a touched path, and against the `invariants` of each touched path in `devanity.rules.json`; quote the record. A violation is a finding tagged by the cause it breaks; an altered invariant of a `core` path with no accepted shape or ADR behind it is one. A record whose `revise_when` has fired is not a violation: route it to `/devanity architect`.
9. **Render** per `reference/vocabulary.md` in the Output order below, with a decision for each owed stop: an unaccepted P0, each P0/P1 whose fix is a trade, the `scope` decision of step 4.
10. **PR package**, on a PASS-class verdict only: a title, a description sourced from the Summary, the verification evidence (with the change's `devanity-proof` block first, when it has one), and reviewer focus (risks and non-goals). Prepare the PR; never approve it.

## Output

```md
### Verdict PASS | PASS_WITH_FIXES | PASS_WITH_ACCEPTED_RISK | BLOCK | none — <what is owed>
### Your move                at most three plain lines: the fixes, the decide line for each answer owed, or `nothing: ship`
### Summary                  ends with `reviewed N/N changed files`, or the ledger's reviewed | pending counts; a re-review adds `closed N / opened M`
### Coverage                 Light|Deep (trigger) · check: <command> → <result>, <no side effect | check side effect: files> (or `focused check: none`) · defect pass: <callers and load read> → <what breaks outside the diff | nothing> · lean pass: <what the diff could delete | nothing>; <what it removes that ran → the reason it was there | removes nothing> · checked: <slug> (<evidence>) … / not checked: <slug> (<reason>) …
### Required fixes           P0, then P1
### Suggested improvements   P2/P3, one line each
### Decisions                only when one is owed
### Missing verification
### Docs/instructions impact
### PR package               PASS-class verdicts only
### Correction prompt
```

## Example

The diff adds a permission check with no test.

```md
### Verdict BLOCK

### Your move
Answer G-003 (`/devanity decide G-003 accept`), then add the allow/deny tests: `/devanity fix G-001`.

### Summary
New `canDelete()` gate on the delete route: permission behavior altered (high-risk class) with no test. Reviewed 3/3 changed files.

### Coverage
Deep (high-risk domain) · check: `pnpm test --filter auth` → 12 passed, no side effect · defect pass: the delete route, its two callers and the admin batch job that calls `canDelete` per row → nothing outside the diff breaks · lean pass: nothing to delete; removes nothing · checked: verification-loop (no case covers `canDelete`), boundary-integrity (import sweep of the delete route: it reaches the DB client directly, G-002), executable-spec (no type or schema governs the gate), pattern-hygiene (sibling sweep of `src/auth`: follows the existing guard shape) / not checked: compressibility, co-located-spec, debt-containment, instruction-hygiene (not relevant: no artifact touched)

### Required fixes
- **[P0][dominant][G-001][verification-loop][enforcement] Permission gate altered with no test**
  - fix: add allow/deny unit tests to the auth suite the CI test job already runs  ·  src/auth/canDelete.ts:42
  - why: `canDelete` added, no test touched; a refactor could silently open the delete route, and human review is the only sensor (spanning).
  - if skipped: a later refactor that inverts the owner check lets any signed-in user delete another's records, and CI stays green.
  - basis: checked: a test-only addition, two deterministic cases in a suite CI already runs; no new dependency, phase, config or boundary (de minimis, named).
  - Key: src/auth/canDelete.ts:canDelete:verification-loop:missing-test

### Suggested improvements
- [P2][trade][G-002][boundary-integrity][enforcement] Delete route imports the DB client directly — Key: src/routes/delete.ts:handler:boundary-integrity:layer-bypass

### Decisions
- **[DECIDE][blocking][G-003][acceptance] Accept the delete gate's residual risk once tested?**
  - axis: auth × gate-residual-risk
  - rule: a permission gate whose allow and deny cases are tested ships with its caller-coverage risk accepted until a caller-sweep check exists, review being the compensating control.
  - derivation: none applies.
  - context: high-risk class, guarded today only by human review · anchors G-001
  - options: decline → BLOCK stays; also decides that the next gate in `src/auth` needs a caller-sweep test before it ships · accept → PASS_WITH_ACCEPTED_RISK once tested, with who, what, why, expiry and any compensating control recorded; also decides that `canArchive` ships on its allow/deny tests alone.
  - recommendation: accept, p=0.7; with the tests landed the residual is reviewer coverage of callers, small and named.
  - if undecided: the verdict stays BLOCK and re-fires on the next review of this diff.

### Missing verification
`pnpm test --filter auth` with the allow/deny cases.

### Docs/instructions impact
none

### Correction prompt
"Add allow/deny tests for canDelete to the auth suite, then run /devanity review again; the residual risk waits for the human's answer to G-003."
```
