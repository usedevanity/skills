# lead

Load: `reference/rules.schema.json` only without the hooks, to check the map; the rung that holds names the mode it hands to.

`/devanity` alone, or `/devanity <goal>`. The route, not the craft: this file chooses the procedure and its depth, never executes craft itself and never grants authority. A permission or an answer is the human's typed act (`go`, `allow`, `decide`, `accept`), recorded by the hook; the route only shows the line to type. With the hooks, a whole message that is a hook verb (`go`, `allow`, `decide`, `accept`, `pending`, `status`, `reset`, `on`, `off`) was already answered by the hook: relay its reply and stop; the route does not run.

## The situation

With the hooks, the turn carries a `DEVANITY SITUATION` block computed by the mode hook: what is owed with its line, the open change and its phase, the launch line, unreviewed files, the map, and a `next:` line naming the first rung that holds. Read it; do not recompute it. Without the hooks (no block in the turn), say so first in one line: nothing is enforced here (no guard, no oracle), only advised, and the typed acts need the plugin; a decision is answered in words and a high-risk write waits for the human. Then collect the same facts yourself, read-only:

- the ledger at `<git-common-dir>/devanity/` (`git rev-parse --git-common-dir`): `decisions.jsonl` and `contracts.jsonl`, the latest record per `id` winning field by field; none → nothing is tracked here;
- `git status --porcelain`, and the commits ahead of the base (`git log @{upstream}..`) with no proof in `proofs.jsonl`;
- `devanity.rules.json` at the root: present, and valid against `reference/rules.schema.json`.

## The route: stop at the first rung that holds

1. **Something is owed** (a decision pending, a permission asked, a change waiting for its approval) → show each with what it changes and the exact line to type, every answer in one message (`/devanity decide <id> <label>, <id> <label>`; `/devanity accept` when every owed one is provisional; `/devanity allow <area>`; `/devanity go`), and stop. Nothing else proceeds past what it gates.
2. **An open change** → resume it at its recorded phase, through `modes/plan.md`.
3. **Unreviewed work** (a dirty tree, or commits ahead of the base without a proof) → `modes/review.md` on that diff, unless the goal fixes findings a review named (`fix G-001`): that diff is what the review judged, so the goal goes on.
4. **A goal** (the words after `/devanity`, else the conversation's last request) → classify it on the kernel's ladder, the highest rung winning: rung 1, `NO_CHANGE` in one line; rungs 2–3 in one slice, do it directly and end with the proof block; more than one slice, or rung 4, `modes/plan.md`, whose `devanity-contract` block declares the scope, so the hook shows the launch line (the high-risk areas it writes, the frozen tests it changes) and `/devanity go` approves it; rung 5, the short shape or `modes/architect.md`; rung 6, read, then ask one thing. A request to fix approved findings or one instruction surface ("fix G-001 and G-003") is `modes/improve.md`; a recurring signal to promote is `modes/debt.md`.
5. **Nothing of that** → one line of state, then ask: What is the goal? With no map in the repository, one more line offers `modes/init.md` (`/devanity init`).

A typed view or depth override (`/devanity review`, `audit`, `plan`, `architect`, `debt`, `init`) skips this file: the kernel sends it to its mode.
