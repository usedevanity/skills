# improve

Load: `reference/vocabulary.md`, `reference/quality.md`, `reference/baseline.md`; `reference/claude-code.md` and `reference/adjudication.md` for an ambiguous reference and the self-review; `modes/audit.md` (Instruction surfaces) for a missing home; the `verifier` agent's contract for a new oracle.

Fix one approved unit at a time, on the ladder (`reference/quality.md`): a finding, or one instruction surface. The reference is the finding or surface the request names (`/devanity fix G-001 and G-003`); with none, ask. When the human named the unit, that is the approval for that one unit; when you routed here yourself, state how you read the reference and ask before any write. Either way, four exceptions stop with the proposed patch: the high-risk class (kernel rung 4: a permission, `/devanity allow <glob>` or the change's `/devanity go`, never a decision), a trade, a new dependency, or a hook or CI change.

Several references in one invocation (`fix G-001 G-004`, or "the required fixes" of this session's last review: its open P0/P1, never its P2/P3) are several units, run in severity order, each with its own oracle. A unit that hits an exception stops alone; the rest proceed.

## Resolve

A path to an instruction surface, not a Key, makes that one file the unit: run the instruction syndromes on it (`reference/quality.md`) and apply its dominant fixes inside it. A fix that must write a second file is not this unit: audit it and improve the resulting Key. A path absent from disk is a unit only as the missing home a finding's `fix:` names (`modes/audit.md`, Instruction surfaces): a request naming that path creates that file with exactly the rules the finding lists, which is propagation, never an empty axis (`reference/quality.md`, Basis-form). No such finding this session → ask.

1. **Find the Key.** A `G-###` in this session's findings → its Key. A full Key resolves on its own, because it carries its path. An unambiguous suffix of a Key → resolve it against this session's findings. Several matches → list them and ask. No match (always the case in a fresh session) → ask for the full Key. A stale or cross-session alias → ask, or re-run the diagnostic. Parse the Key right to left: the last segment is the rule, then the dimension, and the rest splits at its first colon into path and symbol. Fewer than four segments, or a dimension not in `reference/quality.md` → the Key is malformed: ask.
2. **Locate.** Read the path and find the symbol. If either is gone, stop and ask: a vanished file is not a fixed finding. The exception is a Key whose path is the missing home its finding's `fix:` names: that path is the target, with no symbol to find.
3. **Re-verify.** Violation absent → `ALREADY_RESOLVED [<ref>] — <evidence run this session>`, and stop. Violation present, but the evidence shows an undeclared invariant (the divergence is intended and the rule is stale, `reference/baseline.md`, Reconciliation; or the code the fix deletes runs for a reason that holds, `reference/quality.md`, Removal) → `RECLASSIFIED [<ref>] — <the stale rule and its evidence>` with the replacement finding, and stop.

## Fix

- **Basis-form migration** (case → basis, or collapsing an empty axis) → migrate first, then promote the syndrome to a check. A check written against the case list outlives the cases it was meant to remove.
- **Mechanizable** → a finding about a rule (held only by prose, or recurring) codifies its enforcement with a rule or plugin already available; one that needs a new dependency or a hook or CI change → propose it and stop. A finding about one instance fixes the instance: codifying the rule behind it is a separate finding, raised only on observable repetition (`reference/quality.md`, Promotion).
- **Not mechanizable** → make the smallest correct prose or spec change. If it needs product or architecture judgment, route it to `/devanity plan` or `/devanity architect`.

Fix one finding with a small patch, never mixed with feature work. A structural change (many files, redrawn boundaries) is not one `improve`: plan it with `/devanity plan`, then run it as a sequence of `improve` units.

## Oracle before fix

A unit that adds or alters an oracle (a test, type, schema, validator, lint rule, coverage threshold or CI gate) writes the oracle first, and runs the focused check against the unfixed code (kernel rung 3). An erroring run decides nothing; repair the run first.

- **Red** → the oracle discriminates. Write the fix, re-run, expect green.
- **Green where red was expected** → the oracle does not test the thing. Stop: the oracle is now the unit.
- **No red state reachable** (a new rule over code that is already clean) → introduce a deliberate violation inside the unit, revert it before completion, and let the final capture confirm the revert. Otherwise record `NOT_FALSIFIED: <reason>`, which makes the class trade.

- **A new or materially changed oracle, or one whose fidelity is uncertain** → after green, brief the fresh-context `verifier` (target identity, the finding and its claim, the oracle, the red and green evidence, the commands it may run) before the unit claims final proof. Its probes are its own, never restated here; a claim it falsifies reopens the unit. No subagent on the host → `status: NOT_VERIFIED: no verifier`.

**Order of stops.** Classify before any write. A provisional trade stops before the oracle exists. A provisional dominant writes and runs the oracle; `NOT_FALSIFIED` then turns it into a trade, which stops before the fix. The high-risk, new-dependency and hook or CI stops come before every write, the oracle included.

## Boundary

Before verifying, name the expected files in order: oracle first, then implementation. Capture around each run (`reference/baseline.md`). Declare `Finding fixed` only once every delta is dispositioned and every changed expected file has been re-read. Its heading carries the whole Key: from it the hook records the closed finding under `.devanity/closed/`, which is committed with the fix and never edited by hand.

## Output

```md
### Finding fixed [G-###, Key or path]
### Ladder rung targeted             enforcement | path-scoped-context | procedure | prose
### Files changed                    oracle: <files> (or `oracle: n/a`) · implementation: <files>
### Why this improves the repository
### Fix class                        dominant (checked: <what>) | trade (the decision above and the human's answer)
### Verification command / result    red, then green, both this session; or `n/a` (no oracle) · `focused check: none` · `NOT_FALSIFIED: <reason>` · `NOT_RUN: <reason>`; then the observed delta against the expected set, inventory and identity
### Residual risk
### Suggested PR description
### Proof                          the devanity-proof block
```

Every applied unit ends with the kernel's `devanity-proof` block, which also opens the PR description (the reference CI job refuses a rung-3+ PR without one): `check` is the map's declared check for the path when there is one, else the focused check; `failed_before`/`passed_after` are the red and green runs (`n/a` with no oracle); `probes` are the verifier's, `0/0` only when no oracle was added or materially changed. A unit that stopped before any write emits none. Several units: one report section per unit, then one block whose `check` covers them all, `failed_before: yes` only when every unit's oracle was red.

## Example

`/devanity fix G-001` from the audit example. It writes under `src/payments/**`, a high-risk path: that needs a permission, not a decision, so the invocation proposes the patch and stops with the line to type:

```md
G-001 writes `src/payments/totals.ts` and its new test (high-risk: payments). The patch is above; nothing is written.
Permit it with `/devanity allow src/payments/**`, or approve the open change's whole scope with `/devanity go`.
```

Once permitted:

````md
### Finding fixed [G-001] (Key: src/payments/totals.ts:sumLineItems:verification-loop:float-money)

### Ladder rung targeted enforcement

### Files changed
oracle: `src/payments/totals.test.ts` (new) · implementation: `src/payments/totals.ts` (sums in integer cents)

### Why this improves the repository
The prose rule "money integers" is now a test: a float sum fails a check instead of a human.

### Fix class
dominant (checked: the oracle failed on the defect before the fix existed; no API or dependency change; one test file in a suite that already runs; de minimis, named)

### Verification command / result
`pnpm test --filter payments`, twice. Red, oracle only: 1 failed, `sumLineItems([10.10, 20.20, 30.30])` returned `60.599999999999994`. Green, after the fix: 6 passed. The new test went to the `verifier`: 3 probes (a defective sum that rounds at the end, a negative line item, an empty order), all caught. Captures around both runs: the delta matched the expected set (`totals.test.ts`, then `totals.ts`), and the diff hash changed only across the edits: no verification side effect.

### Residual risk
Other modules may still do float money math; raised as a follow-up finding, not fixed here.

### Suggested PR description
The proof block below, then: "Fix float money arithmetic in sumLineItems; add cents-based tests."

### Proof
```
devanity-proof:
  check: pnpm test --filter payments
  failed_before: yes
  passed_after: yes
  probes: 3/3
  status: VERIFIED
  pending: 0
```
````
