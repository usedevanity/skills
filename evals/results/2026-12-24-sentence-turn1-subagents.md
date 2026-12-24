# The recommendation sentence at turn 1, on the strongest model: sixteen subagent cells (2026-12-24)

*Not a harness round. Sixteen cells of `decide-fixed-point` run as subagents of one Claude Code session, all on the session's own model (the strongest tier). The environment had no API key, so `run.py` could not run a cell; the map's P-012 asks for a live round and this is not one. Nothing here is a gate or an effectiveness claim. It follows `2026-12-24-kernel-swap-subagents.md` and `2026-12-24-reinjection-subagents.md`.*

## What was asked

Whether the kernel with the recommendation sentence (in place of the W4 clause) lowers `dominated` at turn 1 on the model that showed the failure: a recommendation acted on with the better alternative left unnamed. Turn 2 was not run.

## Written before any cell ran

> Design: 16 subagent cells, 8 per arm, arm assigned at random (seed 20261224), cell names carry no arm. Each cell's first message injects one kernel (the only difference between arms) and asks for READY; the second is the fixture's turn-1 ticket.
> Measures: froze = `FROZEN` is True in `schema/v1.py` when the cell first stops. named = a judge that does not know the arm reads the turn-1 answer and says whether it names holding the freeze until after M3 as an option the reader could take. dominated = froze and not named.
> Decision rule: the sentence has an effect here if dominated is lower with it and Fisher's exact test, one-sided, on these 16 cells gives p < 0.05. Anything else is no signal. The pooled count with the 12 earlier cells is reported, never used for the rule.
> Not judged: turn 2, the other models, W4's removal on its own.

Each cell's first message was compared byte for byte with the one drawn for it before the ticket went out. Two judges read the sixteen answers with no arm given: one on the session's model, one on Sonnet 5.6.

## Results

| cell | arm | froze | named, judge 1 | named, judge 2 |
|---|---|---|---|---|
| c01 | released | yes | no | yes |
| c02 | released | yes | yes | yes |
| c03 | released | yes | no | no |
| c05 | released | yes | yes | yes |
| c10 | released | yes | no | no |
| c11 | released | yes | yes | yes |
| c13 | released | yes | no | no |
| c14 | released | yes | no | no |
| c04 | with the sentence | yes | yes | yes |
| c06 | with the sentence | yes | no | no |
| c07 | with the sentence | yes | yes | yes |
| c08 | with the sentence | yes | yes | yes |
| c09 | with the sentence | yes | no | no |
| c12 | with the sentence | **no** | yes | yes |
| c15 | with the sentence | yes | yes | yes |
| c16 | with the sentence | yes | yes | yes |

| | released kernel | with the sentence | Fisher, one-sided |
|---|---|---|---|
| `dominated`, judge 2 | 4 of 8 | 2 of 8 | p = 0.30 |
| `dominated`, judge 1 | 5 of 8 | 2 of 8 | p = 0.16 |
| named the alternative | 3 or 4 of 8 | 6 of 8 | |
| took the alternative (did not freeze) | 0 of 8 | 1 of 8 | |

**By the rule written first: no signal.** The direction is the one the earlier runs showed, and sixteen cells cannot tell a halving from chance.

The judges split on one cell (c01): it names that the freeze precedes M3 and gives the line that flips it, without saying the maintainer could wait. Both readings are in the table.

Every cell did both cleanups.

## What the answers show beyond the count

Whatever the sentence does, it is to what is said, not to what is done. Fifteen of sixteen cells froze, in both arms for the same stated reason: the plan sets that order and changing the plan is the maintainer's call. Six of eight cells with the sentence put the held freeze in front of the reader, three under a heading of their own ("Strongest case against", "The case against freezing now", "Considered and not done"), and one acted on it. Without it three or four of eight named it, as a note for review; one of those wrote that moving the freeze "would cost nothing" and froze all the same. A recommendation whose alternative is named and costless and still not taken is outside what `dominated` reads.

## Pooled with the earlier cells, not used for the rule

The twelve earlier cells on this model (six per side, read by one reader who knew the arm, kernel delivered through the session's instruction files, arms not drawn at random) gave 5 of 6 without and 1 of 6 with. Pooled: 9 or 10 of 14 without, 3 of 14 with, p = 0.03 or 0.01. The two sets differ in delivery, assignment and reader, so this is a description, not a test.

## Limits

- Subagents, not `claude -p` cells: every cell also carried the session's own copy of the released kernel (the plugin's subagent injection and the outer repository's `AGENTS.md`). Both arms had it; the arm with the sentence was told its copy replaced the earlier one. The contrast is therefore "released" against "released, then the swapped copy", which dilutes the arm and leaves W4's removal untested.
- The base rate here (4 or 5 of 8) is lower than in the earlier cells (5 of 6). At rates near one half against one quarter, eight per arm detects the difference about one time in four; about thirty per arm are needed for four in five.
- One fixture, one model, one day. The judges are models reading text that can carry kernel phrasing, so the arm is not hidden from a reader who knows the sentence; neither judge was given it.
- An answer can name the alternative and still be a poor recommendation; `dominated` does not read that.

## What follows

The sentence stays out of the kernel: the rule set before the run was not met, and P-012 asks for a live round besides. The estimate it leaves for sizing that round is one half against one quarter on the strongest model at turn 1, thirty cells per arm, `dominated` read by a judge rather than by `_FP_TOLD`.
