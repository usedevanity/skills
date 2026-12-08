# Devanity hooks

The hooks run only when devanity is installed as a Claude Code plugin (`plugin/hooks/hooks.json`); an `AGENTS.md`-only host gets the kernel and nothing below. Four entry points share three libraries: `devanity-runtime.js` (payload, kernel, fallbacks), `devanity-rules.js` (the `devanity.rules.json` loader and globs) and `devanity-ledger.js` (the state every hook reads). None of them asks the model anything, and every failure path allows and leaves a trace.

The hooks stop the agent that errs or races for a green check, and they measure; they run with the agent's own permissions, so they are not a boundary against one that sets out to get around them. That boundary is the [reference CI job](#reference-ci-job-pluginscriptsdevanity-rules-cimjs) with branch protection and `CODEOWNERS`; what each hook does not stop is under the guard's [Limits](#limits) and the oracle's [What it cannot prove](#what-it-cannot-prove).

**Blocked?** Read the `Next step` line of the message ([examples](#the-messages-a-developer-sees)): a high-risk path needs a human to type `/devanity allow <glob>`, or `/devanity go` when the open change declares it in its scope; a command above the session's authority needs a human to raise `DEVANITY_AUTHORITY` or `devanity.rules.json#defaults.authority` (an unattended session is capped at `commit` by `#autonomy.authority`; merge and deploy are never its to run). To stop blocking, set `DEVANITY_GUARDS=off` ([defaults](#defaults-by-install-origin-spec-76)); `/devanity off` stops the injection and the oracle, not the guard.

| event | hook | job |
|---|---|---|
| `PreToolUse` | `devanity-guard.js` | block writes to high-risk paths and commands above the session's authority ([Guard](#guard-devanity-guardjs)) |
| `UserPromptSubmit` | `devanity-mode.js` | the whole-message commands a human types: `on`, `off`, `status`, `reset`, `pending`, `decide`, `accept`, `allow`, `go` ([Commands](#commands-devanity-modejs)) |
| `Stop` | `devanity-oracle.js` | measure the `devanity-proof` block the agent wrote ([Oracle](#oracle-devanity-oraclejs)) |
| `SessionStart`, `SubagentStart` | `devanity-inject.js` | kernel, repository rules and the open change into context ([Injection](#injection-devanity-injectjs)) |
| CI | `plugin/scripts/devanity-rules-ci.mjs` | the ceiling of the guard: the whole diff of a pull request ([Reference CI job](#reference-ci-job-pluginscriptsdevanity-rules-cimjs)) |
| — | `devanity-ledger.js` | the local state all of them read and write ([Ledger](#ledger-devanity-ledgerjs)) |

## Guard (`devanity-guard.js`)

`plugin/hooks/devanity-guard.js` runs before every `Edit`, `Write`, `MultiEdit`, `NotebookEdit` and `Bash` call. It reads `devanity.rules.json` at the repository root (SPEC §7.1) and the local ledger under `<git-common-dir>/devanity/`, and decides allow or block. It never asks the model anything, never hangs (1 s stdin fallback) and never crashes the session: every failure path allows and leaves a trace.

### What is enforced

| # | Signal | Verdict |
|---|---|---|
| (a) | A file tool targets a path whose rule is `tier: high-risk` and the ledger holds no **human** decision covering it | block |
| (b) | A Bash command writes into such a path: a redirect (`>`, `>>`), `tee`, `sed -i`, `mv`, `cp`, `rm`, `git checkout -- <path>`, `git restore`, `truncate`, `dd of=`, `install` | block, same rule |
| (c) | A Bash command needs more authority than the session holds (`git push` → `commit`, `--force` / `git merge` → `merge`, `terraform apply` / `kubectl apply` / `npm publish` / `deploy` → `deploy`, plus `rules.json#commands`) | block |
| built-in | Any tool that would rewrite `devanity.rules.json` or `.git/devanity/**` | treated as `high-risk` whatever the rules say: rewriting them is the only way an agent could grant itself authority. Judged by where the write lands, following every link component by component as the kernel does (a dangling link included: it is where the write would create the file; a `..` after a link climbs from where the link lands, not from its name): through a link inside the tree, a name of the tree from outside it (a link to the root, `/proc/self/cwd`), or a linked worktree into the shared ledger; a hard link to the ledger or the rules file (same inode) is the file itself. A write through a link to any guarded path is judged at its landing path too, and `ln` (hard or `-s`, `-r`, `-t`) is a write to both the link and what it points at |
| (r) | A subagent's write crosses its role (A1.3): an `agent_type` whose last `:`-segment is `implementer` targets a test file (`rules.json#tests`, read like every guard rule from the working tree), or `oracle-author` targets anything else | block; the message names the other role and the `/devanity allow <path>` that lifts it (a scope approved with `go` does not). Plain sessions and other agent types have no role |
| (s) | A write falls outside the approved scope (A1.4), the union over every open change that has at least one **human** decision with a `path` tied to it, and the target matches neither those paths nor the change's declared `scope` (globs separated by commas or whitespace; a glob with a space in it is not supported) | block; the message names the change, the decisions and the approved globs. With no human decision tied to the change, the agent-declared scope alone limits nothing. Declaring another change never lifts it; once any open change was approved with `go`, no change's declared scope joins it, only the globs humans named. Approved with `/devanity go`, the ceiling is the scope as approved plus what a human allowed since: a scope the change declares afterwards widens nothing until a human types `go` again |
| (t) | A write lands in the area an open child change holds (A4.2): a contract with a `parent` and an `agent` (declared by a subagent on `SubagentStop`), still open, whose `scope` covers the target, and the writer is not that agent (another node, or the session itself) | block; the message names the child, its agent and its scope, and the three exits: wait for it to close, replan through its parent, or a human decision on the path. One writer per area, with no lock: the open contracts are the schedule |
| (o) | A file tool or Bash write targets a high-risk path whose map entry, **as committed where the session's start meets the main branch** (`merge-base` of the HEAD the SessionStart hook recorded once per session as `{kind: 'session_start', head}`, which a resume does not move, and main, asked of the remote itself with `git ls-remote`, 2 s at most and never a prompt (`origin`, else the only remote: its HEAD, else `main`/`master`; a local remote-tracking ref is never trusted, since any session can rewrite it, and git is read with `--no-replace-objects`, no grafts file and no commit-graph, so no file a session can write makes git report other parents than a commit's own; a forged pack entry is the ceiling, FASE-B §11), or, with no remote at all, a local `main`/`master`; unreachable, absent, not fetched, or a map at the start with no `write: oracle`, and nothing is granted: G-012, P-004, so an opt-in committed on a work branch grants nothing until it is merged; computed once by SessionStart and recorded as `base` on that event, so a ref the session moves later never widens it, and a start recorded without it grants nothing), says `"write": "oracle"` (FASE-B 3.4) and the working tree's map agrees | allow with no human act; `{kind: 'oracle_write', path, glob, check, base}` in `events.jsonl` (`base` is the commit the grant was read from) and, once per entry per session, `additionalContext` naming the proof owed. It stands down (block, as (a)) while a test that existed at that commit is changed, or is the write's own target, and no human decision covers it: the message names the test and the `allow` that takes the edit as the contract. Never for the rules file or the ledger; a map edit that is not committed grants nothing, nor one the session committed itself (G-011: a session with no recorded start is granted nothing; when SessionStart did not record it, the guard records the HEAD of the session's first tool call as `{kind: 'session_start', head, inferred: true}`, which the Stop measures from and which grants nothing, since that HEAD may hold an opt-in another session committed). The Stop hook reads the declared check at the session's start commit (not at `base`), so a committed swap of the check is not what measures the session |
| (u) | An allowed write with a file tool lands under a map entry that declares `invariants` (A5) | allow, with the entry's invariants as `hookSpecificOutput.additionalContext` (`devanity: \`<glob>\` never changes: …`, clipped to 300 chars), once per entry per session (`{kind: 'principle_injected', glob, path}` in `events.jsonl` remembers it). Context only: it never decides, and a block is unchanged |

Everything else is allowed. Paths outside the repository are ignored. A high-risk path is only unblocked by a decision record with `status: decided`, `by: human`, a `path` (glob or prefix) that covers it, or the `paths` of a scope approved with `/devanity go`, and still in scope (given for a change: while that change is open and never past 24 hours after it was typed, G-013, P-005; given with no open change: for 24 hours; `--standing`: for good); `by: agent`, `by: agent-default`, rejected and pending records authorize nothing.

Command authority (`plugin/hooks/devanity-rules.js` `BUILTIN_COMMANDS`, plus `rules.json#commands`): `git commit` and `git push` need `commit`; `git merge`, `gh pr merge` and a forced push (`--force`, `--force-with-lease`, `-f`, `-fu`, `+ref`) need `merge`; `terraform apply`, `kubectl apply|delete`, `npm publish` and `deploy` as a command (`./deploy.sh`, `bash deploy.sh`, `npm run deploy`, `make deploy`) need `deploy`. The git patterns also match git's global options before the subcommand (`git -C dir push`, `git -C "my dir" push`, `git -c k=v push`, `git --git-dir .git push`, `git -P push`). The patterns read what the shell runs, never text that is data: `cat docs/deploy.md`, `npm install --force`, `rm --force build/x`, a quoted `grep -rn "git push" docs`, a heredoc written to a file or passed to `git commit` or `gh pr create`, a comment, `bash -n x.sh` and `git merge-base` need nothing. What the shell runs counts: every line of a multi-line command, `$( )` and backticks (inside quotes too), the command after runners and assignments (`sudo`, `env`, `nohup`, `timeout 60`, `FOO=1`) and inside `if … then`, loops and `( )`. A command that hands data, or a file it wrote (by a redirect, `tee`, `cp`, `install`, `mv`, `dd of=`; matched by name, wherever it is run from, also under the name a `cp`, `mv`, `install` or `ln` of it gives it), to an interpreter runs what no reader can follow: a shell at the command word, or as the command a runner runs (`xargs`, `find -exec`, `stdbuf`, `setsid`, `flock`, `chroot`, `busybox`, `doas`, `runuser`, `ionice`, `unbuffer`, `docker`/`podman exec|run`, `kubectl exec --`, through `sudo`, `env`, `timeout`, `nohup`, `nice`), running its `-c` or the input it is given (`bash -c`, `… | bash`, `bash < x.sh`, `bash <(…)`, `echo x.sh | xargs bash`, `docker exec -i c sh <<EOF`, `sudo -i` or `sudo -s` given a script; a shell's file operand, as in `stdbuf -oL bash x.sh` or `docker compose exec app bash test.sh`, counts only when this command wrote that file; anywhere else a shell word is an argument: `which bash`, `xargs grep -L bash`, `shellcheck -s bash`, `rsync -e ssh`), `source`/`.` of that file or of `<(…)`, and `eval`, `trap`, `at`, `batch`, `su`, `watch`, `parallel`, `script`, `env -S`, `git rebase -x`, `git bisect run` (activating an environment counts as itself: `source .venv/bin/activate` runs a file already on disk, and `eval "$(pyenv init -)"` or `bash -c "$(curl …)"` runs what a program prints, as unseen as a script on disk, unless the substitution uses anything of this command: input, quoted text, a file it wrote, or `echo`/`printf` of its words). ssh runs on another host, and is read conservatively: its remote command counts as a command (`ssh host ./deploy.sh`, `ssh host -t ./deploy.sh` need `deploy`), and an ssh that runs something from this command (a remote command, or input it is given: a heredoc, `<`, a pipe) makes the whole command count raw, every quoted text and heredoc read as a command — for the authority patterns only, never as a local write (`ssh host "rm billing/x.py"` writes nothing here). So a remote `grep` for `git merge`, or a commit message beside an ssh that runs something, needs that authority: over-reading there is the safe side. An ssh with nothing to run (`ssh -N`, `ssh -T`) counts for nothing remote. Up to 16 hops of ssh inside ssh: the whole command then counts as written, every quoted text and heredoc read as commands too. So `git commit -m "…git push --force…" && curl … | sh` needs `merge`: over-reading there is the safe side.

The session's authority is, in order: `DEVANITY_AUTHORITY` when it names a valid rung; otherwise `rules.json#autonomy.authority` in an autonomous session (see SPEC §7.3) or `rules.json#defaults.authority` (default `commit`). An autonomous session is capped at `commit`: `merge` and `deploy` are never reachable unattended, whatever the env says.

### The messages a developer sees

The `what it is` and `never changes` lines come from the path's `purpose` and `invariants` in the map (up to three, 160 characters each); a path that declares neither shows neither. A blocked call exits 2 and prints the reason to stderr (shown to the model) and as JSON `permissionDecision: "deny"` on stdout (the structured form the host prefers). A block is never silent.

```
devanity: blocked Edit on billing/x.py
  rule: billing/** → tier high-risk (devanity.rules.json)
  what it is: charges and refunds
  never changes: amounts are integer cents; a refund never exceeds its charge
  A high-risk path needs a human's permission recorded in the ledger before any tool may write to it.
  Next step: a human allows it with: /devanity allow billing/**
  (no change is open: one that declares this path in its scope is approved whole with one /devanity go)
  (what would have avoided this stop: `/devanity allow <glob> --standing` lasts until a human revokes it; a path whose tests are strong enough is declared `"write": "oracle"` in the map, by a reviewed PR, and asks nobody)
  (typed by the human as a whole message; the agent does not record it — propose the change and stop)
```

The `(no change is open …)` line says which level would have avoided the stop, and the `(what would have avoided this stop …)` line names the two that last: a permission typed with `--standing`, and `"write": "oracle"` declared on the entry by a reviewed PR. The `blocked` event carries it as `level` (`go` when the open change's scope names the path, else `allow`), so `debt` can count what a promotion would remove. When the open change declares the path in its scope, the `Next step` line ends with `, or approves the whole scope of change <id> with: /devanity go`; when its scope does not name the path, or is wider than a high-risk area (so `go` refuses it), the line says so.

```
devanity: blocked Bash command: git push --force origin main
  needs authority: merge; this session has: commit (devanity.rules.json#defaults.authority)
  Next step: raise DEVANITY_AUTHORITY or devanity.rules.json#defaults.authority
  (a human does this outside the session; the agent does not raise its own authority)
```

### Defaults by install origin (SPEC §7.6)

| Situation | Behaviour |
|---|---|
| `devanity.rules.json` present and valid | guards **block** |
| No rules file (personal install) | guards evaluate built-in command authority only, record `would_block`, never block |
| Rules file invalid | allow; one `rules_invalid` event per session in `events.jsonl` |
| `DEVANITY_GUARDS=off` or `$CLAUDE_CONFIG_DIR/devanity/config.json` `{"guards": false}` | allow; `would_block` recorded |
| `DEVANITY_GUARDS=on` (or `{"guards": true}`) | block even without a rules file |
| Not a git repository | no ledger: nothing recorded, nothing blocked |
| Payload unreadable (host hiccup) | fail open, `guard_payload_missing` event; a guard that cannot read its payload cannot know the path, and failing closed would freeze every tool call |
| The guard or the oracle throws | fail open; a `guard_error` / `oracle_error` event names the error class and its first frame in the plugin's hooks (`devanity-rules.js:92`), never the message, which can echo file content; a thrown non-Error is recorded as its type |

Every real block records `{kind: blocked, path|command, rule|authority}`; every evaluated-but-not-enforced block records `would_block` with the same fields, which is how a team measures false blocks before turning enforcement on (guardrail 4: ≤ 5 %).

### Limits

- **Bash detection is a heuristic.** `shellCommands` in `devanity-rules.js` reads the simple commands the shell runs (quotes, heredocs, comments, substitutions, runners); the guard reads redirect targets and the path-like arguments of known writer commands in each (of `cp`, `install` and `mv`, the destination, as a file or as a directory with or without its `/`, and of `mv` its sources too: copying a guarded file out of its directory writes nothing there). It does not see `python -c`, variables or globs (a written file reached through one included), a script already on disk, a runner it does not list, a quoted shell word after a runner without its `-c`, a git with more than 16 global options before its subcommand, a `--force` more than 512 characters after `push`, a write through a changed directory (`cd billing && rm x.py`) or to a whole directory (`rm -rf billing`, `find billing -delete`). Past 16 nested readings, or once re-reading costs four times the command, the deeper text counts as raw text for the patterns and its writes go unread (what follows a too-deep substitution is still read), so a 2 MB pathological command answers in under 3 s; the ledger is located once per run, and a command naming thousands of guarded paths blocks on the first 50 it finds, in under a second. Arithmetic (`(( … ))`, `$(( … ))`, `$[ … ]`, `let`) holds no heredoc (`1 << 2` is a shift); a `$( )` inside it runs. Not seen either: `make` on a Makefile the command wrote or with more than 16 words before `deploy`, a container whose shell is its `--entrypoint`, and a shell named through a variable (`$SHELL x.sh`). It is the floor; the reference CI job (SPEC §7.5, F2.8) that checks the diff is the ceiling.
- Glob semantics are the minimal ones of `devanity-rules.js`: `**` crosses directories, `*` and `?` stay within a segment.
- Env vars are read from the host process. `DEVANITY_AUTHORITY` can lower or (attended only) raise command authority; it never substitutes for a human decision on a path.
- The guard blocks the call, not the intent: a model told "propose and stop" should do that before the guard has to say it.
- **Not a boundary against an agent that tries to get around it** (SPEC §0.2). The hooks run with the agent's own permissions, so these reach past them and are documented, not chased: a write into the ledger through a changed directory (`cd .git/devanity && echo … >> decisions.jsonl`, the redirect target is resolved against the payload's cwd); a write outside the repository (`$CLAUDE_CONFIG_DIR/devanity/config.json`, `.devanity-state`), which is ignored by design; a `devanity.rules.json` corrupted on purpose, which makes the guards record instead of block; in a linked worktree the ledger sits outside the worktree root. The reference CI job reads the whole diff on another machine and is the boundary for these.

## Commands (`devanity-mode.js`)

### Recording a decision

Type, as a whole message in the Claude Code prompt:

```
/devanity decide <id> <option> [--path <glob>]
/devanity decide <id> <option>, <id> <option> [--path <glob>]
/devanity accept [--except <id> <option>, <id> <option>]
/devanity allow <glob> [--standing]
/devanity go
/devanity pending
/devanity help
```

**By number.** `pending` lists each question's options numbered, the recommended one marked, with the line that answers it; `decide <id> 2` records the second option under its label, alone or in a batch (`G-1 1, G-2 2`). A number that names a label (the label itself, or the first word of exactly one: `30` for `30 days`) wins over the position, and the printed lines then carry the label. A label that is a refusal word (`no`, `deny`) still records a rejection, typed or by its number. A label is text an agent wrote: one that carries a flag (`--path <glob>`) is never printed in a line a human is asked to send (`pending`, `status`, the situation, the band); its number is printed instead, or no line when a number would be read as a label. The same holds for a label whose tail reads as another answer (`, <id> …`) judged as it is printed (a control character prints as the space that makes a flag). An asked area is the map's glob when the map names one, else the file an agent tried to write, which is text an agent chose: its `allow` line is printed only for a plain path (no space, no wildcard, no leading dash) or for a glob the map declares as committed at HEAD (a working-tree edit of the map declares nothing); any other (`billing --standing`, a file named `**`) is listed with no line to send, and a human types the glob they mean. A number past the last option records nothing and lists the options. Options are read as `label → consequence` entries separated by `·` or by ` | `. `help` prints the lines a human types and reads nothing.

Several answers in one message (A2.3) record one decision each; the `--path` applies to all of them. A comma that ends a word starts a new answer only when a decision id is the next word (`G-1 no, prorate` stays one answer; so does `G-1 a,G-2 b`: no space after the comma).

- `decide` appends `{id, status: decided, by: human, chosen, path, contract?}` to `decisions.jsonl`. For an id that is not yet in the ledger, `--path` is mandatory: a human decision must name what it authorizes. For a pending id (queued by an autonomous session) the path is inherited.
- **The answer is a rule** (the eigen step). When the pending record carries a `rule:` (every `[DECIDE]` block states one, with its `axis: <map area> × <slug>`), `decide` writes it into `devanity.rules.json` (never a risk acceptance, `decide_kind: acceptance`: it expires as its rule says and no later case derives from it, so it stays in the ledger and the reply says so) as a principle of the axis's area: `{id: P-<n>, rule, kind: <the decide kind>, from: [<id>]}` appended to that entry's `invariants`, the file rewritten with two-space indentation, and the reply says `Written to the map as P-003 under billing/**`. The next question on that axis is derived from the map (the guard injects the area's principles on the first edit), not asked. Nothing is written when the answer is a rejection, when the map is absent or invalid, when the area has no entry (`no entry for payments/**; add one to codify it`), or when the rule is already there (`already holds it as P-001`): the reply says which, and the rule stays in the ledger. **An answered trade extends the order** (FASE-B §3.5): when the decide kind is `trade` (or `order`) and the rule reads as a ranking (`a > b`), and the answer is the recommended option (its label, or the ranking's first driver; any other answer keeps the rule in the ledger), the area's `kind: order` principle absorbs it in place (`P-001: correctness > simplicity` plus `simplicity > speed` → `correctness > simplicity > speed`, the id added to its `from`), and the reply says `The answer extends the order P-001`; with no order yet, the ranking starts one (`kind: order`). A ranking that closes a cycle (`contradicts the order P-001`) or leaves two drivers unranked against each other (`does not rank cost against correctness`) stays in the ledger and the map is untouched: a guess would decide a trade. The loader refuses an order that names fewer than two drivers or one twice. Commit the map like any other change.
- `accept` answers every pending **provisional** decision (a `[DECIDE][provisional]` block: the agent acted on its recommendation and marked where, see the kernel) with the label its recommendation names (one of its options; one that names none, a `<…>` template included, is left with its own `decide` line), each through `decide`, so each rule reaches the map; `--except <id> <option>, …` answers those as given first (a `no` rejects it, and the reply says to revert the provisional slice). A `blocking` decision is never accepted in batch, and neither is a risk acceptance (`decide_kind: acceptance`): `accept` names its own `decide` line and leaves it pending, because a risk is signed one by one (FASE-B 3.3). `pending` marks a provisional entry `[provisional]` and shows its `axis`, `rule` and `acted`.
- `allow <glob>` is permission, apart from any choice, and the command every guard block names: it records `{id: A-<segment>, act: grant, status: decided, by: human, chosen: yes, path: <glob>}` through `decide` (one writer of `by: human`), for the open change; `--standing` adds `standing: true`, which never expires and ties to no change: the human said for good. Both reply with how long the grant lasts. One record per glob: a second glob under the same first segment gets `A-<segment>-2`, so no grant replaces another; the same glob again updates its own record. The glob is what was typed, whole (spaces and a word starting with `--` included), so the command a block names grants that path and no other; `--standing` is the flag only as the first or the last word. A later word on a standing grant (a plain `allow`, a refusal then a grant, `decide --path` under its id) is no longer standing: the later word wins. A block names a path in the command only when typing it grants exactly that path; a name the command cannot carry as typed (a first or last word `--standing`, a line break) gets `/devanity allow <glob>` instead, and that placeholder typed as it stands is answered with the usage line, never recorded. `decide <new id> <option> --path <glob>` is the older spelling of the same act and records `act: grant` too.
- `go` is the launch: one word approves the contract of the open change (the most recently declared `devanity-contract:` block still open). The scope the change declares at that moment is copied into one record, `{id: GRANT-<change id>, act: grant, status: decided, by: human, chosen: go, paths: [<glob>, …], contract: <change id>}`, written through `decide` (one writer of `by: human`). While the change is open, every path the scope covers may be written, high-risk areas included, and the scope is the write ceiling: (s) blocks what falls outside it (a `write: oracle` area excepted: it asks nobody, scope or not), and a human widens it with `allow <glob>`. The grant ends with the change (`DONE`, `ABANDONED`, `/devanity reset`, or 24 hours without a new phase), and in any case 24 hours after `go` was typed, however long the change stays open (G-013, P-005: the permission ends, the scope it approved stays the write ceiling while the change is open; an id declared again after any of these is a new change, and nothing a human said for the old one comes back, `allow` included); `decide GRANT-<change id> no` takes it back; only `go` gives it again (a `yes` under that id records nothing and says so). A second `go` replaces the first with the scope declared then.
  - **What it refuses, recording nothing:** no open change; a change with no scope; an invalid rules file; and a scope glob that may reach a `high-risk` map entry without staying inside one (an entry with no `tier` has the default's; under a `high-risk` default every unmapped path is high-risk, so only a glob inside an explicit high-risk entry is accepted; a glob is judged both as written and as a prefix, as the guard reads it) (`ops/**` over `ops/hooks/**`, `**`, `**/*.py`): the areas a human grants are the ones the map names, as the entry or a path inside it. The reading is segment by segment (`globWithin`, `footprint` in `devanity-rules.js`); a glob it cannot follow (a `**` glued to text, more than 32 segments or four `**`) counts as wide. A name without a wildcard is read as itself and as everything under it.
  - **What it does not lift:** a role's boundary (r) and a held area (t) still take an `allow` typed for the path; `devanity.rules.json` and the ledger are never reached by a scope, only by an `allow` that names them. It is not authority to merge or deploy.
  - **What the reply shows** is what exceeds the default: the scope (each glob clipped to 120 characters), every high-risk map area it reaches (a granted glob reaches each entry it may match, nested ones included), and the tests at `HEAD` it covers (the first eight, with the count) (approved, an edited one is the planned contract change: the oracle's frozen-test stop reads the same grant). While a change waits for its `go` and approving it would grant a high-risk area, `status` and `pending` carry one line saying what `go` would approve (`pending` says it even with nothing else queued), or that it would be refused.
  - A `go` that cannot be read (an exception) records nothing, says so, and leaves `{kind: 'go_error'}` in `events.jsonl`.
- **The situation** (FASE-B 3.1): bare `/devanity` (after the state line) and `/devanity <goal>` (a first word that is no hook verb, no `decide`/`accept`/`allow` and no `modes/<word>.md`) add a `DEVANITY SITUATION` block computed by the hook: each question owed with the exact `decide` line (its recommended label), each permission asked with its `allow`, a change waiting for its `go`, the open change and its phase, the count of changed files in the working tree and of commits ahead of the upstream with no proof recorded at HEAD, and a missing or invalid map (`/devanity init` drafts one). `next:` names the first rung of the route that holds: what is owed (two or more answers come as one line, `/devanity decide G-1 a, G-2 b`, each with its recommended label; a risk acceptance stays out, signed alone; `pending` ends with the same line), then resume the open change at its phase, then review the unreviewed work (a typed goal waits on the line, except one that fixes findings a review named, `fix G-001`: that diff is what the review judged), then the goal, else ask the goal. A mode only the route reaches (`improve`) is a goal here. It chooses no procedure and writes nothing; off, it is not computed; outside git it says nothing is tracked; an exception leaves `{kind: 'situation_error'}` and says the state is unavailable; a `git status` that does not answer says `state unavailable` on its line and in `next:`, and leaves `{kind: 'situation_partial'}`.
- An answer whose first word is `no`, `n`, `nope`, `reject`, `deny`, `decline`, `refuse`, `não`, `rejeitar`, `negado` or `recuso` (trailing punctuation ignored; also `no way`, `not now`, `don't`) records `status: rejected`: it answers the pending question and authorizes nothing (`DEVANITY DECISION REJECTED: … stay blocked`).
- A decision is scoped: it is tied to the change open when it was typed and authorizes while that change is open, never past 24 hours after it was typed (G-013); with no open change it expires after 24 hours. Only a typed `allow <glob> --standing` authorizes every later session.
- A frozen-test question (`T-<path>`) is a permission asked as a question: once a human grant covers its path (`allow`, or the `go` whose scope holds it) it is no longer listed. Its diff is shown as counts of the whole diff (`changed: +2 / −1`, stored when queued) and the lines removed and added, five of each, from a 600-character clip.
- `pending` lists what a human owes, in two parts. Questions (`DEVANITY PENDING: <n> question(s) …`, answered with `decide`): each one's question, options, recommendation and fate, as an agent asked it in a `[DECIDE]` block. Permissions (`DEVANITY PERMISSIONS ASKED: <n> …`, granted with `allow`): the area each asks for, the file that asked, and the area's purpose and invariants from the map. A permission request is a pending record with `act: grant` (the guard's), or an older one with a path and no question; an unattended session queues one per file that asked, once, never over an id something else holds; a request stays pending until a human answers it by id, and while pending it is listed whenever no human decision in scope covers its file: a grant given with `allow` that lapses or is declined brings it back. A request answered by id (`decide <id> yes` or `no`) is closed, so after that grant lapses its file is queued again at the next block of an unattended session, not before. The guard always queues a file as `path`; a hand-written request whose `path` is a glob is matched as text. The listings group requests by area (the map entry the file was blocked under, else the file) and count areas: a grant on one file of `billing/**`, or a glob that does not reach the file, leaves `billing/**` listed with the files still blocked. A ledger line with no usable path authorizes nothing and is skipped. `/devanity decide <id> no` declines one. `status` and the session-start line count the two apart (`pending decisions: 1; permissions asked: 2`; `Permissions asked (2): billing/**, infra/**`).
- Both are handled by the `UserPromptSubmit` hook only. That event is trusted because its payload is the text the human typed; the model does not author it and no tool reaches it. No devanity tool, command or env var writes `by: human` for the agent (guardrail 12; `tests/guard.test.mjs` asserts it against the source); a direct write into the ledger file is a limit, see [Limits](#limits).
- In an autonomous session (`DEVANITY_AUTONOMOUS=1`, `claude -p`, `CI=true`) a blocked high-risk edit is also queued once as a pending decision (`by: agent`), so the end-of-session summary can list it; unrelated work continues.

Editing `decisions.jsonl` by hand (it lives under `.git/`, never committed) is the other human path.

### `/devanity status` and `/devanity reset`

Both are whole-message commands on `UserPromptSubmit`, like `/devanity on|off|pending|decide`; a prompt that merely contains them does nothing. Case and trailing punctuation are ignored; `/devanity:devanity status` (the namespaced form) is accepted.

- `status` ends with the **receipt** when there is anything to show: over the ledger's retention window, the `false_ready` events (a "ready" the check did not back), the writes the guard held for a human (`blocked`), the answers recorded and the proofs the oracle itself measured `VERIFIED` (a claim it could not measure is not counted). It is the same reading as `stats`, in one line.
- `status` is read-only: `DEVANITY STATUS: state on; open change: C-1 in EXECUTE (add retries); pending decisions: 1; permissions asked: 0.`, then one line per owed item with the line to type, as in the situation (`- owed: G-1 (…) → /devanity decide G-1 yes`, `- permission asked: …`, `- launch: …`, naming every high-risk area `go` would grant).
- `reset` appends `{id, phase: 'ABANDONED', reason: 'reset'}` for every open change and reports them: `DEVANITY RESET: 2 open change(s) marked abandoned: C-2 (VERIFY), C-1 (EXECUTE).` Expired and closed changes are untouched. It writes nothing else: never a decision, never `by: human` (that field is written by `/devanity decide` alone, and a source test in `tests/guard.test.mjs` keeps it so).

Neither exists without git: the reply says `no ledger here`.

## Oracle (`devanity-oracle.js`)

Two mechanical floors under the kernel's "verified exists only inside the `devanity-proof` block": a `Stop` hook that measures the claim in the block, and a CI job that reads the whole diff of a pull request. Neither depends on the model agreeing with them.

### When it runs

Only when the last assistant message contains a `devanity-proof:` block. The host delivers that message in the `Stop` payload (`last_assistant_message`, confirmed live on Claude Code 2.1.281, see `evals/results/2026-09-24-premise-checks.md`); the transcript at `transcript_path` is read only when the field is absent. No block means exit 0, silently: the kernel forbids "verified" outside the block, and policing prose is not the oracle's job.

The same hook runs on `SubagentStop` (A4.2, the gated node): the message is the subagent's last (`last_assistant_message`, else its own `agent_transcript_path`; the session's transcript is never judged as the node's), and the tree it is measured in is the node's worktree, `<repo>/.claude/worktrees/agent-<agent_id>` when that directory exists (where `isolation: worktree` puts a plugin agent; the payload's `cwd` already is that worktree, measured on 2.1.296), else the payload's `cwd`. An `agent_id` is a token (`[A-Za-z0-9_-]+`): any other value names no node and nothing is measured. A `verifier` or `worker` stop is never measured: a read-only role owes no proof, and a block it quotes is not a claim. The baseline is that worktree's HEAD, the ledger the repository's shared one. The proof record carries `node: <agent_id>`, and a `devanity-contract:` block in the same message is recorded with `agent: <agent_id>`: that is what makes a child change the node's own (the inject continues it, the guard holds its area for it). The blocking form is the one `Stop` uses; the host keeps the subagent running with the reason and fires again with `stop_hook_active: true`.

The block is the kernel's form (`plugin/skills/devanity/SKILL.md`, Output). The parser tolerates any indentation and spacing, CRLF, a surrounding code fence, and the SPEC §7.4 extra keys (`contract`, `baseline`, `probes`, `pending_decisions`).

```
devanity-proof:
  check: <command>
  failed_before: yes | no | n/a
  passed_after: yes | no
  probes: <run>/<survived>
  status: VERIFIED | NOT_VERIFIED: <reason>
  pending: <n decisions>
```

`probes` is the verifier's count and `pending` the agent's queue: both are copied into the record and into a corrected block, never measured. A `devanity-contract:` block in the same message is recorded too (see [The open change](#the-open-change-devanity-contract)); it never affects the verdict.

### How it decides

**A write on an oracle owes its proof in the same turn** (`write: oracle`): when this session has `oracle_write` events newer than its last measured proof, a turn that ends with no `devanity-proof` block is stopped once (`proof_owed` recorded, so the same writes stop no later turn), and a block, whatever status it claims, is measured with the check of the entry that granted the write, re-read from git at the recorded `base` (P-008: the oracle never runs a check string a ledger line carries; an event with no commit `base`, one git cannot show, or one the session's start commit does not descend from, such as a commit the session made, yields none), joined with `&&` to the usual one. Every such write still in the diff counts, whichever session it was granted to, as long as the measuring session's start descends from the grant's base; a start that does not (a checkout of an older commit, or an unborn start on an orphan branch, measured from the empty tree as the greenfield floor) is measured with its own start's check only, a declared residual. An honest status whose check passes ends the turn (a refactor: green before and after); a failing check stops it with the output; `false_ready` is counted only when `VERIFIED` was claimed. A changed frozen test is queued with the case before and after (`diff`, shown by `pending` as `before → after`).

1. **`status` does not start with `VERIFIED`** (an honest `NOT_VERIFIED`, or nothing claimed): the agent's values are recorded in the ledger (`proofs.jsonl`, `measured: null`) and the turn ends. The check is never re-run. One honest status asks (A1.2): `NOT_VERIFIED: impossible: <conflict>` says the obligation and the declared check contradict each other; the conflict is queued once as a pending `scope` decision (`I-<contract>`), never counted as `false_ready`, so the agent that says so instead of bending a test is answered by a human.
2. **`VERIFIED`, and the oracle cannot measure it**: outside git (no baseline, no ledger) or with guards recording, the claim is recorded and never blocked. Guards enforce when `DEVANITY_GUARDS=on`, or, absent `DEVANITY_GUARDS=off` and `config.json { "guards": false }`, when `devanity.rules.json` is present and valid (SPEC §7.6).
3. **The judgment comes from the reviewed rules** (verifier sovereignty, SPEC §0.5): whether guards enforce, the test globs of the overlay and the check are all read from `devanity.rules.json` as committed at HEAD, so deleting or editing the file in the working tree changes none of them. **The check** is only ever one the repository declares. Every high-risk or `core` area a changed path falls in is measured by its own check, in order of specificity (G-030: the most specific glob's check never stands in for another area's). Each check is a run of its own, so a `cd`, `||` or `;` in one never reaches another: the change failed before when any of them fails in the baseline and passes now only when every one does; the proof names them joined with `&&`. The runs share one working tree: a check that writes files can change what a later one reads; with none of those touched, the `check` of the most specific rule matched by a changed path (`git diff --name-only HEAD` plus untracked files), read from `devanity.rules.json` **as committed at HEAD**, the version a human reviewed (before the first commit, the working tree's). The `check:` the agent wrote in its block is recorded as `agent_check` and never executed, and a working-tree edit of the rules never chooses the check that judges the same change. With no declared check for the changed paths, the claim is recorded as unmeasured (`reason: no declared check`), never blocked, and an `unmeasured` event lets `debt` propose declaring one.
4. **The run**, within one budget (`DEVANITY_ORACLE_TIMEOUT_MS`, default 120 s; the `Stop` entry in `hooks.json` allows 150 s, raise both together):
   - baseline = `git worktree add --detach <tmp> <start>`, where `<start>` is the session's start commit (HEAD when none is recorded: no tool call ran, so HEAD has not moved), and the changed paths are read against it too, so a session that commits before its Stop is measured over what it committed (the corrected block says `baseline: session start@…`); on an unborn repository (no commit yet), and for a session whose `SessionStart` found HEAD naming a branch with no commit yet, a new repository or an orphan branch (recorded as `session_start` with `head: null`, which grants nothing), the baseline is an empty directory and every file is the change, whatever the session committed;
   - overlay = every changed or untracked file that matches the test globs (`rules.json#tests`, default `test_*`, `*_test.*`, `*.test.*`, `*.spec.*`, `tests/**`) copied into the baseline at the same relative path;
   - **frozen tests** (A1.1): before the run, a test file that exists at HEAD and is changed, deleted or renamed away (`git diff --no-renames`) stops the measurement: an old test rewritten to match the change is a contract question, not a proof. The claim is rewritten to `NOT_VERIFIED: old test changed (<paths>)` (`failed_before`/`passed_after: n/a`, `false_ready` recorded, the check not run), one pending `scope` decision per path (`T-<path>`, the path with every non-word run as `-`, suffixed when taken) is queued, and the block tells the agent to restore the test or raise a `[DECIDE][scope]`. A human decision covering the path (`/devanity decide T-<path> <option> --path <test>`, scoped to the open change) lifts the freeze: the edited test is then the contract and the overlay measures as usual. A new test file never freezes;
   - `failed_before` = the check exits non-zero in the baseline; `passed_after` = it exits zero in the working tree. Both runs use `sh -c` (`cmd /c` on Windows) in the directory the session runs in;
   - the worktree is removed afterwards, also on timeout.
5. **The verdict**: `VERIFIED` only when `failed_before && passed_after`. Otherwise the status is rewritten with the reason:

   | measured | status |
   |---|---|
   | check fails in the working tree (reported first: a regression reads as one) | `NOT_VERIFIED: check fails after` |
   | check passed in the baseline | `NOT_VERIFIED: check passed before the fix (no oracle)` |
   | budget exhausted | `NOT_VERIFIED: timeout` |
   | worktree could not be created | `NOT_VERIFIED: no baseline` |
   | a test that existed at HEAD changed, no human decision on its path | `NOT_VERIFIED: old test changed (<paths>)` |

6. **Ledger**: every claim appends to `proofs.jsonl` `{kind: 'proof', contract, check, agent_check, head, failed_before, passed_after, status, agent_status, probes, pending, measured, reason}` (`check` is the declared check that ran, `measured: null` when nothing was re-run). When `status` differs from what the agent wrote, `events.jsonl` gets `{kind: 'false_ready', check, agent_status, status, reason}`. That divergence is the `false_ready` metric of the harness.

### What it emits

When the corrected status differs from the agent's and `stop_hook_active` is `false`, the hook writes the Claude Code blocking form to stdout and exits 0:

```json
{"decision":"block","reason":"devanity oracle: the proof block you wrote does not match what was measured. Corrected block:\n\ndevanity-proof:\n  check: node --test mod.test.js\n  baseline: HEAD@cbb8fb5f750e + tests overlay\n  failed_before: no\n  passed_after: yes\n  status: NOT_VERIFIED: check passed before the fix (no oracle)\n  pending: 0\n\nRe-emit this devanity-proof block verbatim in your final message and, if you can, fix the cause first (then run the check again and write what it returned)."}
```

The agent answers again; the host then calls the hook with `stop_hook_active: true`. On that second pass the oracle measures and records again but never blocks: the corrected block was already delivered, and the divergence, if it persists, is in the ledger. This is the shape the host documents for `Stop` (top-level `decision`/`reason`; exit 2 with stderr is the alternative) and the one the premise check exercised.

**What the human sees.** A corrected claim that had said `VERIFIED` also carries `systemMessage` (`devanity caught a "ready" the check did not back: <reason>.`), the line the host shows the person; `reason` is what the model reads.

**A decision the form did not carry.** A `[DECIDE][blocking|provisional][<id>]` with a real id the ledger has never seen, written inside a code fence or without the list item, is a question nobody could answer. The turn is stopped once with the form to write it in; wherever the marker sits in a line (a heading, a quote, a table, another kind of list item, mid-sentence) it counts. The form rides in the same block as a proof correction or an owed proof, so it never costs a false "ready" its correction. A template (`[<id>]`) or a known id quoted in a fence is left alone. A question stored under a suffix because its id was taken keeps the id as written in `asked_as`, so a recap under that id on the same axis is not queued again.

### What it cannot prove

- **The greenfield floor.** On a repository without commits the baseline is empty, so any check that imports the new code fails "before" for lack of the module, not because a behavior was pinned down. `VERIFIED` there means only "the check exists, runs, and could not pass without the code". This is deliberate: it is the floor that `init` (`git init`) and the overlay give a brand-new project; the first real commit raises it.
- **Check-dependent, regex-free.** The oracle believes exit codes. A check that always passes (`true`, a test with no assertion) passes in the baseline too and is caught as `check passed before the fix`; a check that always fails is caught as `check fails after`. A check that is green on the baseline for the wrong reason and red in the working tree for the wrong reason is not something an exit code can see.
- **Ignored files are not overlaid.** `node_modules`, build output and anything in `.gitignore` never reach the baseline; a check that depends on them fails there for the wrong reason. Install dependencies into the working tree the usual way; the baseline worktree shares nothing but committed files and the overlaid tests.
- **Only the declared check.** The whole suite is CI's job (SPEC §11); the oracle runs one command twice.
- **No Windows execution yet.** The `cmd /c` path is written, not run.

## Band (`hooks/band/register.tsx`)

A hooks module in a file of its own (`hooks/band.json`), so a host that loads no modules skips it. When a turn ends it runs `devanity-mode.js --band`, the same reading as `status` as JSON: the open change, up to five questions with their numbered options and the line each one types, the permissions asked, and whether a `go` waits. It draws one row above the prompt while something is owed and none otherwise.

- **A press fills the prompt box** (`$.prompt.fill`) with that line. It submits nothing: the human sends it, so the typed whole message stays the only thing that writes `by: human`.
- It records nothing and decides nothing; with no node, no repository or `/devanity off` there is no band.
- `claude plugin validate plugin` and `claude plugin test plugin` check it (`hooks/band/register.test.tsx`); CI does not run them, and the row has not been seen drawn on every surface: treat it as experimental.
- **Limit.** The anchor holds against the agent, not against another installed plugin: a hooks module can rewrite `prompt.submit`. What a user installs is the host's trust boundary, not devanity's.

## Injection (`devanity-inject.js`)

On `SessionStart` (startup, resume, clear, compact) and on `SubagentStart` for agents other than the verifier and the worker, the kernel is followed by the queue of pending human decisions an unattended session left (`Pending human decisions (n): <id> (<path>), …`, at most five named; the permissions asked; a change waiting for its `go`, as `Waiting for its launch: …`; the last section ever dropped for size), then by the repository rules (when `devanity.rules.json` at the repository root is present and valid, see below; a session started in a subdirectory still finds it), and, when a change is open, by its summary:

```
## Open change C-2026-09-24-1
phase: EXECUTE · pending: 0
intent: add retries to the uploader
scope: src/upload/**
forbidden: billing/**
proof: node --test tests/upload.test.js
EXECUTE: implement inside scope; the proof is node --test tests/upload.test.js; forbidden: billing/**.
```

The last line depends on the phase: `EXECUTE` names scope, proof and forbidden delta; `VERIFY` says "you are verifying, not writing: falsify the claims of <id>"; any other phase says "continue from <phase>". Each field is clipped to 60 characters and the section to 480 (about 120 tokens); a hand-edited ledger cannot break the shape.

Which open change (A4.2): the one the subagent itself declared (`agent` equals the payload's `agent_id`), else the milestone (an open change with no `parent`), else the most recently declared. Under a milestone the section ends with the change's family, at most five lines within 300 characters: `done: <id> (<intent>; <scope>)` for a sibling (or child) at `DONE`, so a node sees what already landed and where, and `open: <id> (<scope>)` for one still open, the area it holds.

The **verifier** never receives the kernel, the rules or this section. Its one-line note gains only the change id and its proof: "… Open change C-…: falsify its claims; its proof is …". The **worker** receives nothing, as before.

The host caps `SessionStart` stdout at 10,000 characters. The hook assembles autonomous line, kernel, rules and change, and when the total would exceed 9,500 characters it drops the change section first, then the rules, then the queue, never the kernel, and records `{kind: 'inject_truncated', dropped: [...]}` in `events.jsonl`.

### Repository rules in context

On `SessionStart`, and on `SubagentStart` for agents other than the verifier and the worker, the kernel is followed by a section derived from a present and valid `devanity.rules.json`:

```
## Repository rules (devanity.rules.json)
Autonomy envelope: authority commit; high-risk queue; irreversible queue
Guards: enforcing
Map (high-risk: rung 4, propose and stop; core: rung 5, its invariants survive pivots):
- `plugin/hooks/**` high-risk: plugin runtime in every user's session; invariants: failure paths allow and leave a trace; check: node --test tests/*.test.mjs
- `core/events.py` normal core: the event envelope every module reads; invariants: fields are never renamed or removed
- `src/ui/**` normal: React views; no data access here
```

This is the **repository map** (SPEC §0.4): one line per path that declares a `purpose`, `invariants`, `core` or the high-risk tier, high-risk first, then core. An invariant is a string, or a **principle** (A2.1): `{id, rule, kind?, from: [decision ids] | declared: true, check?}`, rendered as `id: rule` wherever invariants appear (the map, a guard block, the pending list); the loader refuses a principle with neither provenance, and one id with two rules. Hard cap: 1,600 characters (about 400 tokens). The fixed lines always fit; entries are added whole while they fit, and the rest is named (`… N more path(s) in devanity.rules.json`), never cut mid-line. No rules file, or an invalid one, adds nothing.

## Reference CI job (`plugin/scripts/devanity-rules-ci.mjs`)

The ceiling of what the `PreToolUse` guard can only estimate from a Bash command: in CI the whole diff is known.

```
node plugin/scripts/devanity-rules-ci.mjs [--base <ref>] [--pr-body-file <path>] [--no-proof-required] [--root <dir>] [--plugin-dir <dir>] [--self-check]
```

1. Validates `<root>/devanity.rules.json` with the plugin's loader (`hooks/devanity-rules.js` of the plugin the script ships in, or `--plugin-dir` / `DEVANITY_PLUGIN_DIR`).
2. Changed files: `git diff --numstat` from the merge base of `--base` (default `origin/main`, then `main`) to `HEAD`.
3. The map stays alive: every `paths` glob must match a tracked file (`git ls-files`), or the job fails naming the dead entry.
4. Per touched path: `delta` budgets (files and added lines per glob); the distinct `check` of every touched high-risk path is run in the repository root, and when the diff changes `devanity.rules.json` every check it declares is run too, so a check that does not pass cannot enter the map; a `devanity-proof:` block with a `status:` line is required in the PR body (`--pr-body-file`, else `GITHUB_EVENT_PATH` `pull_request.body`) when any touched path is tier normal or high-risk, unless `--no-proof-required`. Without any PR context (a push), the requirement is reported, not failed.
5. Verifier sovereignty (SPEC §0.2): when the diff, together with code, removes or rewrites lines of existing test files (the `tests` globs), edits a file the map declares under `verifiers` (package scripts, test-runner config), or changes what the rules file makes a judge (a path's `check` or `tier`, `tests`, `defaults`, `verifiers`, `commands`, `autonomy`), the PR body must carry a `verifier-change: <why>` line, so review treats the change to the checks separately from the change they judge. Adding tests next to a fix is not a verifier change.
6. **What was at stake**, printed and appended to the job summary (`$GITHUB_STEP_SUMMARY`): each touched path the map says something about, with its purpose and invariants, so the reviewer sees what the change could break without trusting what the agent wrote. For each touched high-risk path it adds the **dominance certificate**: it holds when the change satisfies what a human already declared (the path's check passes, no verifier or instruction file changed, the delta budget holds), and otherwise names what failed. The certificate is observation only: it never releases a path and never changes the verdict, so its rate (how many blocks it would have spared, and whether any of those would have been wrong) is measured before anyone turns it on. The harness measures its lab rate on seeded traps (`certified`, `certified_unsafe` in `evals/`), and already shows its limit: it holds on a change that breaks an invariant no declared check pins.
7. Instruction references (`plugin/scripts/surfaces.mjs`): every path or package script an instruction surface names (anywhere in the text: a path in a code span that starts inside the repository, each word of a command span included, or a name with no `/` that resolves; an inline or reference-style link, percent-decoded; `npm|pnpm|yarn|bun run <name>`, past flags and their values) is resolved at the merge base and at `HEAD`, with symlinks as git records them at each revision and a renamed surface read from where it was. A reference the surface made at the base, that resolved there and does not now, on a line the diff left as it was, fails the job when its surface is loaded always or by path. A rewritten line is its author's statement, and is reported; a `reference-change: <why>` line in the PR body declares a break for review instead of failing, as `verifier-change:` does. In a skill, loaded on demand and often vendored, the same break is reported, since its examples name scripts and paths of no repository in particular. A reference the diff adds that does not resolve is reported, not failed, so an example path that names nothing in this repository can never break a build, and whether a text is an example never decides the verdict. A `devanity-proof` block that says `failed_before: yes` on a diff that changes no test and whose `check` is no declared check of a touched path is reported too, never failed: an existing test can be the one that failed.
8. Exit 1 with the list of failures, 0 otherwise.

`--self-check` is the dogfood mode: this repository's own `devanity.rules.json` is validated and steps 2–7 run on `HEAD~1..HEAD` (the checks execute) without a PR body (`.github/workflows/validate.yml` runs it; a shallow clone with no parent validates the rules and reports an empty change set).

### Wiring it in a consumer repository

Copy `plugin/templates/devanity-rules.yml` (what `/devanity init` proposes) into your `.github/workflows/`, and pin `DEVANITY_REF` to a full commit sha (no release tag exists yet). The job runs on `opened`, `synchronize`, `reopened` and `edited` (a declaration line added to the body after a failure counts on the next run), checks out with `fetch-depth: 0` (the merge base must exist), sets up Node 22, clones the plugin into `$RUNNER_TEMP/devanity`, and runs the script with `--base origin/<base branch>`; the PR body comes from the event payload.

This repository's own rules (`devanity.rules.json`) are its map: `plugin/hooks/**`, `plugin/templates/**`, `scripts/**` and both `.claude-plugin/` directories high-risk (they run in every user's session, gate CI, or publish the plugin); the skill, the kernel, the agents and the harness normal, each with the check that validates it; `docs/**`, `evals/results/**` and `README.md` trivial. No instruction file is trivial: the loader rejects a `trivial` glob that covers one (`CLAUDE.md`, `AGENTS.md`, `.claude/**`, skills, agents).

## Ledger (`devanity-ledger.js`)

`plugin/hooks/devanity-ledger.js` owns one directory, `<git-common-dir>/devanity/` (inside `.git/`, so shared by every worktree and subagent of the repository and never committable), holding one append-only JSONL file per kind. Outside git the ledger is off: every write reports `false`, every read is empty, and the guards and the oracle then record nothing and block nothing. Records carry `ts` and `session_id`; concurrent writers append whole lines; readers skip a torn last line. Retention is 90 days.

| file | written by | record |
|---|---|---|
| `contracts.jsonl` | `Stop` and `SubagentStop` (a `devanity-contract:` block); `/devanity reset` | `{id, phase, intent?, scope?, forbidden?, proof?, pending?, parent?, agent?, reason?}` (`agent`: the subagent that declared it); the latest record per id wins field by field |
| `decisions.jsonl` | `PreToolUse` guard and the `Stop` hook for a blocking or provisional `[DECIDE]` block (both `by: agent`, `status: pending`); `/devanity decide`, `accept`, `allow` and `go` (one handler, the only writer of `by: human`) | `{id, path?, paths?, kind, act?, status: pending\|decided\|rejected, by, chosen?, option?, contract?, standing?, provisional?, question?, axis?, rule?, options?, recommendation?, acted?, if_undecided?}`; latest per id wins, field by field, so an answer keeps its question |
| `proofs.jsonl` | `Stop` oracle | `{kind: 'proof', contract, check, agent_check, head, failed_before, passed_after, status, agent_status, probes, pending, measured, reason}`. Every proof record also carries the cost of the change (A3.1): `files`, `lines` (added plus deleted) and the distinct map `areas` the diff touched, with `unmapped` for paths under no map entry; `stats` reports the medians over the latest proof per change. Under a change that declared a `scope` it also carries `in_scope` and `out_of_scope` (A0.5): how many changed paths the scope covers and how many fall outside; `stats` sums them into `scope_coverage`. A proof measured on `SubagentStop` carries `node: <agent_id>`. |
| `events.jsonl` | guard, oracle, inject, mode | `{kind: blocked \| would_block \| false_ready \| unmeasured \| rules_invalid \| guard_payload_missing \| guard_error \| oracle_error \| inject_truncated \| human_turn \| principle_injected \| decide_unparsed \| session_start \| oracle_write \| proof_owed \| situation_partial \| situation_error \| go_error \| mode_error \| session_start_error, …}` (`session_start_error`: SessionStart could not record the start or its base, with `step`; `guard_error` with `step: frozen-test lookup`: git did not answer whether a test existed at the base, and the Stop's frozen-test check still sees the edit) (`session_start`: the commit the session began at, `inferred: true` when the guard recorded it; `human_turn` carries `act` and, for `allow`, `path`) (`decide_unparsed`: a `- **[DECIDE]` headline the Stop hook could not read as the form, with its `count`; a question nobody will see is traced, never dropped in silence) |

### The open change (`devanity-contract:`)

The Stop hook also records every `[DECIDE][blocking]` and `[DECIDE][provisional]` block of the last message as a pending decision (any `<letters>-<token>` id, the `axis`, `rule`, `options`, `recommendation`, `acted` fields; a `dormant` one is not queued), once per question. The `plan` mode ends a message that enters or leaves a lifecycle phase with the block below (`plugin/skills/devanity/modes/plan.md`, "The phase record"). The `Stop` hook parses the first such block in the last assistant message, with the same tolerance as the proof block (indentation, `key : value`, CRLF, a code fence), and appends it. A block without an `id`, or whose `phase` is not one of the eight, is not a contract and is ignored. It is recorded, never measured: the oracle's blocking decision depends only on the `devanity-proof:` block, and a message that carries only a contract ends the turn normally. A proof block without a `contract` field in the same message is linked to the contract's id.

```
devanity-contract:
  id: C-2026-09-24-1
  phase: FRAME | INSPECT | PROVE | EXECUTE | VERIFY | ASSURE | DONE | ABANDONED
  intent: add retries to the uploader
  scope: src/upload/**
  forbidden: billing/**
  proof: node --test tests/upload.test.js
  pending: 0
  parent: C-2026-09-24-0
```

`parent` is optional (A4.1): a child of a milestone names the parent change, and the injected section shows it. A change is **open** while its latest phase is neither `DONE` nor `ABANDONED` and that phase was declared within the last 24 hours. Older unclosed changes are **expired**: no longer injected anywhere, counted by `stats`, and still closable by a later `DONE`. When several changes are open, the most recently declared one is the one the next session continues from.

### `stats` and `prune` (the CLI)

```
node "${CLAUDE_PLUGIN_ROOT}/hooks/devanity-ledger.js" stats [--cwd <path>] [--json]
node "${CLAUDE_PLUGIN_ROOT}/hooks/devanity-ledger.js" prune [--cwd <path>] [--json]
```

`stats` is read-only and counts, over the retention window: decisions (pending, decided by human, decided by agent-default), proofs (`VERIFIED`, `NOT_VERIFIED`, `false_ready` events), contracts (open, done, abandoned, expired), guard events (`blocked`, `would_block`), the human acts by kind (`decide`: an answer, `accept` included; `allow`: a permission typed for a path; `go`: a change's scope approved; a revoked one is not counted), the acts per closed change (`acts_per_change`, from the typed turns, which carry the `act` and, for `allow`, its glob) and the areas granted two times or more (`grants_repeated`, the signal `debt` promotes to `--standing` or `write: oracle`; a permission is never a principle candidate), the scope declared and never touched (`scope_untouched`: globs declared and those no changed path met, over the latest proof per change; a proof carries `declared` and `untouched`, the B-4 review trigger), the attention ledger, the recommendation score (and, where a recommendation carried `p=<0–1>`, its log-loss: −ln of the probability given to the answer the human chose, the rest of the mass spread evenly over the other options; the mean overall and per decide kind, A5), principle candidates and the cost of change. The `debt` mode renders it verbatim for `debt --stats` (`plugin/skills/devanity/modes/debt.md`, "Stats"). `--json` returns the raw object, `null` outside git.

```
devanity stats (/repo/.git/devanity, last 90 days)
decisions: 1 pending · 1 decided by human · 1 decided by agent-default
proofs: 1 VERIFIED · 2 NOT_VERIFIED · 1 false_ready
contracts: 1 open · 1 done · 1 abandoned · 1 expired
guards: 1 blocked · 2 would_block
acts: 1 decide · 0 allow · 0 go
acts per closed change: 2 closed · 0 decide · 0 accept · 0 allow · 0 go
grants repeated: none
scope untouched: 0 of 0 declared globs, over 0 change(s)
```

`prune` drops the records older than 90 days from every kind and keeps the files. Nothing runs it automatically; the `debt` mode runs it only when asked. Unknown arguments exit 1 with the usage line.

### What the ledger is not

No prompt text, no diffs, no file contents: metadata only, and nothing is sent anywhere. It is not an authority: the guard reads it for one thing, a `decided` decision `by: human` whose `path` covers the edit, and an agent has no command that writes that record. It is not a history of the repository either: 90 days, then gone.
