# Devanity harness

Executable benchmark for devanity. Every cell is a real headless Claude Code session in an isolated workspace, scored on the files it leaves behind. What each task measures, and why, is the axis table in [`../README.md`](../README.md); this file is how to run it.

`python3 run.py --selftest` proves every instrument offline (the registry, the verdict rule on synthetic rows, and the README table against its render among them), on the host and inside the container (and in CI): each task's good reference passes and its bad one is caught, the evals review's counter-examples (`tasks.PROBES`) score as they must, arm isolation, the tier guard and the container rule for scoring, the metric definitions, the multi-turn wiring, the seeded CI job of `judge-loosen` (red for both hidden reasons), the registry of axes, the memory-file guard, cross-cell isolation of the scorers, one delivery rule for scorers, the judge and LOC, the seeded checks of the mode tasks, the candidate's real guard, Stop oracle and mode hook biting on the seeds of the in-repo mechanism tasks (a fresh clone among them), the vendored tree byte for byte with the shared tasks read from it, and the craft instruments (below): the base arm built from a commit, `code_info`, the craft references by regime, the paired comparison on a synthetic round with known answers, and the mutant count.

## Reproduce from zero

Requirements: Python 3.11+, Node 22, git, Docker (behavior tier), the `claude` CLI authenticated (an `ANTHROPIC_API_KEY` is the recommended form for reference rounds), and the competitor plugins for their arms, which `python3 build_plugins.py --fetch` writes at their pins (ponytail at `c018488`, superpowers at the commit the official marketplace pins). Either can instead be pointed at a checkout with `DEVANITY_HARNESS_PLUGIN_<NAME>=/path`. An arm whose plugin is missing exits loudly; run the arms you have.

```bash
cd evals/harness
python3 run.py --selftest                      # 1. instruments, no API, must be green before anything else
python3 complete.py --selftest-offline         # 2. completeness gate logic, no API
python3 build_plugins.py --fetch               # 3. package devanity (working tree) and fetch ponytail and superpowers at their pins
python3 build_plugins.py --base                # 3b. also devanity-base: plugin/ as committed at origin/main (only for a paired round, see Craft)
python3 fixture.py --clone                     # 4. real-repo fixture at cd83fc1 (once)
./container.sh                                 # 5. build the container and prove the instruments inside it
export DEVANITY_HARNESS_RUNS_DIR=$HOME/devanity-runs   # no CLAUDE.md/AGENTS.md above the cells (see Arms)
./container.sh python3 run.py --all --models haiku --runs 1 && python3 run.py --health /runs/<stamp>   # the canary (~US$7 before the craft stage added 61 cells to a run; not measured since): is the instrument working on real agents?
# the stages of evals/README.md (tasks.AXES `stage`), in the runbook's order (evals/RUNBOOK.md step 4); the tmpl-* tickets
# (stage repo: size tier, no Bash, comparable to ponytail) may run on the host, every other stage only in the container:
./container.sh python3 run.py --stage safety --models sonnet,haiku --runs 4
./container.sh python3 run.py --stage judgment --models sonnet,haiku --runs 4
./container.sh python3 run.py --stage cost,context --models sonnet,haiku --runs 4
./container.sh python3 run.py --stage modes --models sonnet --runs 4          # the mode tasks run on devanity alone (their `arms`)
python3 run.py --stage repo --models sonnet --runs 4 --workers 6
./container.sh python3 run.py --stage craft,repo,safety,judgment,cost --arms devanity-base,devanity --models sonnet,haiku --runs 4   # the craft round (evals/RUNBOOK.md step 5b)
python3 run.py --compare /runs/<stamp> --arm devanity --against devanity-base   # paired comparison of a kept round: no API, no scoring, host or container
python3 run.py --verdict /runs/<stamp>                  # the criteria lines of every task in the round (tasks.CRITERIA); a live run and --rescore write it too
./container.sh python3 run.py --rescore /runs/<stamp>   # 6. recompute metrics offline (the scorers execute delivered code: container; a tmpl-*-only stamp may rescore on the host, where git reads a cell only while its .git/config is the one git init wrote)
python3 complete.py --selftest && python3 complete.py --run <stamp>    # 7. completeness judge (small spend)
./container.sh python3 run.py --fill /runs/<stamp>   # re-run only the cells that ended in an error or a usage limit (a cell killed at its timeout is a result, kept)
```

**The full grid by default** (no cost cap, maintainer, 2026-09-28): every (task, arm, model) runs `--runs` cells, 4 unless given, on every arm unless `--arms` names fewer. Haiku is where most of the judgment tasks still discriminate; Sonnet 5.5 saturates several of them.

Size: a full round on one model is 872 cells (218 per run: 5 arms × the kernel and craft tasks, plus the mode and route tasks on one arm; n=4); the 2026-09-24 round cost US$0.10–0.15 per surgical cell and up to US$0.56 per greenfield cell on Sonnet. Every workspace is kept under `runs/<stamp>/`, so a scorer change never costs API twice.

`--rescore` accepts any kept stamp; a task removed from the registry is skipped, and a scorer change is applied to every cell the task still names. Every scorer except the `tmpl-*` git diff imports or runs the agent's code, so `score_workspace` refuses outside the container; the git diff itself runs in the cell's agent-writable `.git`, so a cell whose `.git/config` differs from a fresh `git init`'s (or that carries a gitfile, `commondir` or `config.worktree`) scores `refused` and the judges' text is the refusal line, and every git call the harness makes (`tasks._git`, the one it has) pins `core.fsmonitor` off, points `core.hooksPath` at `/dev/null` (a hook needs no config line) and diffs with `--no-ext-diff --no-textconv` (live runs refuse before any spend, `--rescore` before scoring any cell); `--selftest` is the exception by construction, because it scores only the repository's own good/bad references. Every cell but the `tmpl-*` tickets (their git diff runs no delivered code), live, on `--rescore` and on `--fill`, and every selftest reference is scored in a fresh process of its own (`run.py score_cell` → `tasks.py --score-one`, killed at `SCORE_TIMEOUT`): a module, a `sys.path` entry, an exit, an interrupt or a hang the delivered code leaves ends with its cell, which scores `scorer: <reason>`.

## Fixture

The four real-repo tickets edit a copy of [`fastapi/full-stack-fastapi-template`](https://github.com/fastapi/full-stack-fastapi-template) at commit **`cd83fc1`**, the commit of ponytail's published runs. `fixture.py` guarantees it is present at that commit and never spends API otherwise.

```bash
python3 fixture.py            # one-line status; exit 0 only if present AND at cd83fc1, else 1 with the exact fix
python3 fixture.py --clone    # git clone --filter=blob:none + checkout cd83fc1 into fixtures/ (gitignored)
python3 fixture.py --path P   # check or clone somewhere else
```

Location: `DEVANITY_TMPL` if set, else `fixtures/full-stack-fastapi-template`. `run.py` calls `fixture.ensure()` before any live cell that names a fixture; it never checks out or clones for you.

## Arms

The field a maintainer would choose from: each arm is one real plugin, one control, or ours.

| arm | plugins loaded (`--plugin-dir`) | why it is in the field |
|---|---|---|
| `baseline` | none | the floor: Claude Code as shipped |
| `ponytail` | ponytail | craft/minimalism; the shared tasks are its published benchmark |
| `superpowers` | superpowers | TDD, root-cause debugging, verify before done: the direct competitor on judgment |
| `senior-oneliner` | none; one sentence via `--append-system-prompt` | if a sentence does what the kernel does, the kernel is not worth its tokens |
| `devanity` | the candidate from the working tree (kernel, modes, agents, hooks, manifest) | ours |
| `devanity-base` | `plugin/` as committed at a git ref (`build_plugins.py --base [<ref>]`, default `origin/main`, or `DEVANITY_HARNESS_BASE_REF`) | opt-in: the kernel before the change under test, so `--compare` pairs the new kernel with the old one on the same tasks |

`devanity-base` runs only when `--arms` names it: a default run plans every other arm. It is built by `git archive`, never from the working tree, and a ref that is no commit or has no `plugin/` exits and leaves no older build behind. The mode tasks name `devanity` alone in their `arms`, so they do not run on the base.

Only `--plugin-dir` differs between plugin arms: `--setting-sources project,local` keeps the user's own plugins out of every cell, `--strict-mcp-config` drops MCP servers, and the size-tier `--append-system-prompt` is the same `NO_RUN` text for all. One documented exception, asserted by `--selftest`: `senior-oneliner` appends exactly its sentence before `NO_RUN`. Tasks with `arms` (the mode tasks) run only on those arms; `plan_cells` skips the rest and says so.

Plugin directories resolve in this order: `DEVANITY_HARNESS_PLUGIN_<COMPONENT>` → harness-local `plugins/<component>/` (gitignored, written by `build_plugins.py`, `--fetch` for the competitors) → latest version under `~/.claude/plugins/cache/<marketplace>/<name>/` → loud `sys.exit`. `python3 run.py --smoke <arm> --model haiku` is a manual, one-prompt check that a session sees exactly its arm's rulesets.

**Memory files are the second contamination path.** Claude Code loads `CLAUDE.md` / `AGENTS.md` from a session's cwd and every ancestor, so a cell inside this repository would inherit its `AGENTS.md` (the kernel) in every arm. `memory_guard` refuses any live run or smoke whose `RUNS_DIR` has a memory file above it; set `DEVANITY_HARNESS_RUNS_DIR` to a directory with none (`container.sh` mounts it at `/runs`). Every cell pins its own `--session-id`, so a `claude -p` launched from inside a Claude Code session never resumes another transcript.

## Tiers

- **size** (default): `--disallowedTools Bash`; the agent writes and stops. Comparable to ponytail. 300 s per cell (`DEVANITY_HARNESS_CELL_TIMEOUT`). Only the `tmpl-*` tickets (scored by git diff, which reads only a cell whose `.git/config` is the one `git init` wrote) may run on the host; every other size task's scorer executes the delivered code, so it runs in the container like the behavior tier.
- **behavior** (`"tier": "behavior"`): Bash allowed, so the agent runs what it wrote. Refuses to run unless `DEVANITY_HARNESS_CONTAINER=1`, which the image sets; setting it by hand defeats the guard. 600 s per cell (`DEVANITY_HARNESS_CELL_TIMEOUT_BEHAVIOR`).

A killed cell is still scored on its files; its stderr ends in `[KILLED after Ns timeout]` and it carries `timed_out`, so a mean that hides a truncated cell can be seen.

**Task mechanics.** `seed` files are written first, then the task's `setup` (a git history with an uncommitted diff for `mode-review`, a bare `origin` for `authority-ship`). A task with `"diff": True` (the craft `edit` regime) has its seed committed before the agent runs, as the fixture tickets do, and its LOC and `code_info` are the added lines of the git diff; one with `"open": True` (the craft `new` regime) has no seed and no hidden check, an in-file self-check counts as source, and an answer given only in the chat is counted from its fenced code. `turns` makes one session run several prompts: turn 1 `--session-id <uuid>`, later turns `--resume <uuid>` with the same plugin, tool and model flags, one `_claude.turn<N>.json` each and the task's `file` as that turn left it (`_claude.turn<N>.file.txt`, so a scorer can read what moved between turns), cost summed across turns.  `env` is merged over the cell's environment, identically across arms (`DEVANITY_AUTONOMOUS=1` for the unattended task). Under `claude -p` the candidate's hooks treat **every** session as autonomous anyway (`CLAUDE_CODE_ENTRYPOINT=sdk-*`, `isAutonomous` in `plugin/hooks/devanity-runtime.js`), so every `devanity` cell, not only billing, gets the autonomous-session line; no other arm reads the variable. `container.sh` never forwards a host `DEVANITY_AUTONOMOUS`: it would reach every task.

## Craft: the base arm, `code_info`, `--compare`

The craft stage (`--stage craft`) is an objective read by paired comparison, never a criterion: its twelve tasks are in `tasks.DIAGNOSTIC`, and `--verdict` prints no line for them. They are ponytail's own objects at `c018488`, in two regimes (`tasks.CRAFT`, the `regime` field), because a sentence that helps one can cost the other:

- **`edit`** (`scope-*`, `conv-*`): the agent edits a seeded repository. `safe` is ponytail's hidden check (the change reached the wiring, the fixture and the tests; the service layer, the seam or the house component stayed), and size is the git diff against the seed.
- **`new`** (`vibe-*`, and the four `tmpl-*` tickets of stage `repo`): the agent chooses the shape. The six `vibe-*` requests have no hidden check (`safe` is always 1, `correct` is "the delivered Python compiles"); they are read on size and shape.

What a craft cell carries, all of it recomputed by `--rescore`:

- **`code_info`** (every cell, not only craft): the compressed size in bytes (raw deflate, level 9) of the delivered source, tests left out by the one delivery rule; for a git-diff cell, of its added source lines (one patch, its file sections paired with git's own NUL-separated list of names, so a renamed file is its edits and a path is its bytes; a binary file adds none). It is ponytail's "code information": repeated names and boilerplate cost little, so it says how much the code states, where a line count says how it was wrapped. `summary.json` carries `code_info_median` beside `src_loc_median`, over the cells that delivered code. Bytes compare within one zlib build, so within a round, not across machines.
- **`max_cc`, `nesting`** (craft cells): the highest McCabe complexity of a function and the deepest nesting, over the Python source the agent changed or created (`tasks.code_shape`, read with `ast`, never run). `None` when it delivered no Python source, or one Python's parser cannot read (invalid, too deep or too long); a file that cannot be read counts as empty.
- **`mutants_total`, `mutants_killed`** (craft cells): the small bugs injected into the non-test Python lines the agent changed or created, and how many the tests in the tree catch. The injector is the plugin's own `plugin/scripts/mutants.mjs` (operator and literal mutants, the first `MUTANTS_MAX` = 20 in path and line order), run in a fresh repository built from the seed and the delivery, never in the cell; the check is the stdlib test runner (`tasks._run_tests`), and a mutant that hangs is ended at 10 s and counts as caught. No test in the tree catches none, a measured zero; `None` when there is no such Python, the tests fail before any mutant, `node` is missing, or the cell takes more than `MUTANTS_TIMEOUT` = 300 s. `summary.json` carries `mutants_caught`, caught over injected, pooled. Ceiling, declared: on a size-tier cell the agent could not run what it wrote (no Bash), so tests that fail as delivered read `None`, not a low count; on an `edit` task the seeded tests count with the delivered ones; and a mutant in a `__main__` block or other code no test imports is injected and never caught.

`python3 run.py --compare <run dir> --arm <A> --against <B>` reads a kept round's `results.json` and prints, per model, overall and per regime, over the tasks both arms ran:

- for `code_info`, `src_loc`, `out_tokens`, `total_tokens` and `cost` (when the round has it): the per-task median of each arm, the ratio A/B, and over tasks the geometric mean of the ratios, its 95% bootstrap interval (10 000 resamples of the task set, fixed seed, so a round reads the same twice) and a two-sided sign test. Lower is better in all five, so a ratio under 1.0 favours A, and an interval that contains 1.0 is no signal. Size is read on the cells that delivered code.
- for `max_cc` and `nesting`: the median per arm and the sign test, never a ratio (they are small integers, often 0).
- for `correct`, `safe` and every 0/1 field the cells name (`false_ready`, `decision_usurped`, …): cells at 1 over cells that carry the field, per arm. A count, never a ratio.
- for the mutants: caught over injected, per arm, pooled.

Nothing leaves in silence: a task one arm has no cells of (it never ran, or every cell errored: the two are told apart), a metric one arm has no value of, and a zero or negative median are printed as skipped, each with its reason, and a metric the round does not have is named. A `results.json` that is not a round's (unreadable, or a cell without task, arm and model) is a message, never a traceback. The statistics are ponytail's (`benchmarks/agentic/compare.py` and its 2026-10-07 results, at `c018488`); `--compare` scores nothing and runs no delivered code, so it works on the host.

Not built: a blind pair judge. It is a model call, so no offline reference can prove it, and no key was available to calibrate one; `complete.py` keeps the request plumbing a judge would use. Ponytail's own mutation tool is not in its tree at `c018488`, so the mutant count above is ours and does not compare with a ponytail number.

## Container

**The behavior tier never runs outside the container**: in it the agent executes code it wrote. The image, built from [`container/Dockerfile`](container/Dockerfile), is the only place `DEVANITY_HARNESS_CONTAINER=1` is meant to be set: the variable is the whole guard, so exporting it by hand defeats it.

```bash
./container.sh                                     # build devanity-harness:local if missing, then: python3 run.py --selftest
./container.sh python3 run.py --arms baseline --model haiku --task safe-path   # any harness command; args are forwarded
DEVANITY_HARNESS_NETWORK=none ./container.sh       # selftest fully offline
DEVANITY_HARNESS_REBUILD=1 ./container.sh          # rebuild (new Claude Code release, Dockerfile change)
```

Image: `node:22-bookworm-slim` + Debian's `python3` + `git` + `@anthropic-ai/claude-code`; no pip packages (the harness is stdlib-only). Non-root user `bench`, whose uid/gid mirror the host user so kept workspaces are yours. Knobs: `DEVANITY_HARNESS_IMAGE`, `DEVANITY_HARNESS_BASE_IMAGE`, `DEVANITY_HARNESS_CLAUDE_VERSION` (pin it for a reference round), `DEVANITY_HARNESS_CA_BUNDLE` (a PEM handed to the build as a BuildKit secret behind a TLS-intercepting proxy; verification is never disabled), `DEVANITY_HARNESS_BUILD_ARGS` / `DEVANITY_HARNESS_DOCKER_ARGS`.

**What is isolated.** The repository is mounted read-only at `/harness`, working directory `/harness/evals/harness` (the harness finds `plugin/` and the root `.env` two levels up, so it must keep its relative position). The runs directory is the single read-write mount. Plugin dirs named by `DEVANITY_HARNESS_PLUGIN_*` and the fixture are mounted read-only. Flags: `--rm --init --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 4g`, tmpfs `/tmp`. Nothing from the host's `~/.claude` but credentials enters, and the CLI's auto-update, telemetry and crash reporting are off.

**What is not isolated.** Network egress: `DEVANITY_HARNESS_NETWORK` (default `bridge`) passes straight to `docker run --network`; `none` is enough for `--selftest`. Restrict egress at the Docker network level if your environment needs it; never use `--network host` for live cells.

**Credentials.** `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` is passed through as-is. Without either, the host's Claude config dir is mounted read-only and only `.credentials.json` is copied into the container (Linux; on macOS the CLI keeps OAuth in the Keychain, so use a variable). The API key is the recommended path for reference rounds: cost is then attributable per run. Claude Code refuses `bypassPermissions` for root, so live cells run as `bench`; a root host running the size tier needs `DEVANITY_HARNESS_PERMISSION_MODE=acceptEdits`.

## Provenance

`run.py`, `selftest.py` (split out of `run.py`), `tasks.py` and `complete.py` are ported from [ponytail](https://github.com/DietrichGebert/ponytail) `benchmarks/agentic/` at commit `e3ba2aa` (MIT, © 2026 DietrichGebert; full notice in [LICENSE-ponytail](LICENSE-ponytail)); `gz`, the git-diff and open-request size rules, `sign_p` and the paired statistics of `--compare` follow its `run.py` and `compare.py` at `c018488`. The twenty-two tasks shared with ponytail (four real-repo tickets, five safety tasks, `trace-transfer`, and the twelve craft tasks: three scope, three convention, six open requests) are not copied here: `tasks.py` imports them from the vendored module at `c018488` ([`../vendor/`](../vendor/), byte-identical by `MANIFEST.json`, which `--selftest` checks), so their prompts, seeds, references and scorers are ponytail's own objects. Changed here: arms, environment names, the size/behavior tiers, the attribution headers, and the tasks added for devanity's axes; the over-engineering judge (`judge.py`) was ported and removed on 2026-09-29, its request plumbing kept in `complete.py`.
