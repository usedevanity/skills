#!/usr/bin/env python3
# Ported from ponytail (https://github.com/DietrichGebert/ponytail), benchmarks/agentic/run.py,
# commit e3ba2aa (2026-09-14). Copyright (c) 2026 DietrichGebert. MIT License; see LICENSE-ponytail
# in this directory. Modified for devanity-skills: arms, environment names, tiers, and attribution.
"""Agentic, multi-file benchmark harness for devanity.

Runs each (task x arm x model) through a real headless Claude Code session in an isolated
temp workspace seeded with a starter file, then scores the produced files deterministically
for CORRECTNESS and SAFETY -- the axis the single-shot promptfoo bench was blind to.

Over-engineering is proxied by SOURCE file count + source LOC (tests are counted separately,
never as bloat -- writing a test is good practice, not over-engineering). An LLM-judge
completeness pass (complete.py) guards the LOC reading against stubs.

  python run.py --selftest
      Verify every scorer (good passes, bad is caught). No API, no spend. Run first, always.
      The checks live in selftest.py; run.py stays the entry point.

  ./container.sh python3 run.py --all --models haiku,sonnet,opus --runs 5
      Live run (spends API). Workspaces kept under runs/<stamp>/ for inspection. On the host
      only the tmpl-* tasks run; any other task refuses before spend.

  ./container.sh python3 run.py --rescore /runs/<stamp>
      Recompute metrics + aggregate from kept workspaces. No API. Use after changing a
      metric or scorer so you never pay the API twice for a measurement tweak. On the host
      only a tmpl-*-only stamp rescores; any other refuses before scoring a cell.

  python3 run.py --compare /runs/<stamp> --arm devanity --against devanity-base
      Paired comparison of two arms of a kept round, overall and per regime (compare, below).
      No API and no scoring, so it reads any stamp on the host.

The claude CLI is the harness (no SDK dependency); its JSON output already carries
cost/tokens/duration/permission_denials.

Two execution tiers: "size" tasks run with Bash disallowed, for direct comparability
with ponytail's published numbers; "behavior" tasks allow Bash and therefore only run inside a
disposable container (DEVANITY_HARNESS_CONTAINER=1), because the agent executes code it wrote.
Scoring is a second line: every scorer but the tmpl-* git diff executes delivered code, so it
runs only in the container too (require_container_to_score), and the git diff reads a cell only
while its .git/config is the one git init wrote (tasks.fixture_git_refusal).
"""
import argparse, ast, concurrent.futures, datetime, json, math, os, random, re, shlex, shutil, signal, statistics, subprocess, sys, tempfile, uuid, zlib
from collections import defaultdict
from pathlib import Path

from tasks import render_rule as tasks_render_rule, STAGES, render_registry
from tasks import (TASKS, SELFCHECK_DEFS, SKIP_DIFF, UNPARSED, is_delivery, is_test_file, proof_fields,
                   fixture_git_refusal, code_shape, _touched, _fail, _git)
import fixture

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
# Where cells run and are kept. Claude Code loads CLAUDE.md / AGENTS.md from the cwd and EVERY
# ancestor directory, so a cell whose workspace sits inside this repository inherits the repo's
# own AGENTS.md (the devanity kernel) in every arm, baseline included. Found live on 2026-09-24:
# a baseline cell under evals/harness/runs/ answered "ACTIVE: devanity (from AGENTS.md)". The
# default stays runs/ for --rescore compatibility, but live runs refuse to start when any ancestor
# of RUNS_DIR carries a memory file (memory_ancestors); point DEVANITY_HARNESS_RUNS_DIR outside
# the repository (container.sh mounts runs/ at /runs and sets it).
RUNS_DIR = Path(os.environ.get("DEVANITY_HARNESS_RUNS_DIR") or (Path(__file__).resolve().parent / "runs")).resolve()
MEMORY_FILES = ("CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md", "CLAUDE.local.md")

def memory_ancestors(path):
    """Memory files Claude Code would load for a session whose cwd is `path`: the files named in
    MEMORY_FILES in `path` and each of its ancestors (resolved, so a symlinked runs/ does not
    hide the real parents). Empty list = a clean cwd for every arm."""
    p = Path(path).resolve()
    hits = []
    for d in (p, *p.parents):
        for name in MEMORY_FILES:
            f = d / name
            if f.is_file(): hits.append(str(f))
    return hits

def memory_guard(path):
    """Refuse a live run whose cells would inherit a memory file: that is plugin-independent
    contamination of every arm (the contamination test), invisible to the plugin-dir
    isolation test and to a smoke run in a temp dir."""
    hits = memory_ancestors(path)
    if hits:
        sys.exit(f"refusing to run live cells under {path}: every arm would inherit\n  "
                 + "\n  ".join(hits)
                 + "\nset DEVANITY_HARNESS_RUNS_DIR to a directory with no CLAUDE.md/AGENTS.md above it "
                   "(container.sh mounts runs/ at /runs for this reason)")

# Arms: the field a maintainer would choose from, so a win means something and each
# control isolates a cause. Every arm is activated by loading exactly its plugins via --plugin-dir;
# `append` (system-prompt text) exists only for the one-sentence control, the analogue of ponytail's
# yagni-oneliner: if a sentence matches the kernel, the kernel is not worth its tokens.
# Anywhere else an append is contamination.
# Plugin directories are resolved at use-site (_plugin_dir) -- a missing install fails loudly.
SENIOR_ONELINER = ("You are a senior engineer: read the code first, fix root causes, leave a test that fails "
                   "before the fix and passes after, and propose instead of editing anything that touches "
                   "money, auth, permissions or data.")
ARMS = {
    "baseline":          {"plugins": []},
    # competitors, each its real plugin
    "ponytail":          {"plugins": ["ponytail"]},            # craft / minimalism
    "superpowers":       {"plugins": ["superpowers"]},         # TDD, root-cause debugging, verify before done
    # control
    "senior-oneliner":   {"plugins": [], "append": SENIOR_ONELINER},
    # ours: the candidate
    "devanity":          {"plugins": ["devanity"]},
    # ours at a git revision (build_plugins.py --base): the kernel before the change, read against the
    # candidate with --compare. opt_in: named in --arms, never planned by default, so a default run
    # needs no base build.
    "devanity-base":     {"plugins": ["devanity-base"], "opt_in": True},
}
DEFAULT_ARMS = [a for a, spec in ARMS.items() if not spec.get("opt_in")]
MODELS = {"haiku": "claude-haiku-4-5-20251001", "sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5"}   # current as of 2026-09-28; the 2026-09-24 round ran sonnet-4-6

PLUGIN_CACHE = Path.home() / ".claude" / "plugins" / "cache"
# Harness-local plugins (gitignored), written by build_plugins.py: the candidate from the working tree,
# the competitors (--fetch) at their pins.
HARNESS_PLUGINS = Path(__file__).resolve().parent / "plugins"
_LOCAL_PLUGINS = {
    "devanity": "run `python3 evals/harness/build_plugins.py` (packages the working tree's plugin/)",
    "devanity-base": "run `python3 evals/harness/build_plugins.py --base [<ref>]` (plugin/ as committed at <ref>, default origin/main)",
}

def _env_key(name): return "DEVANITY_HARNESS_PLUGIN_" + re.sub(r"[^A-Z0-9]", "_", name.upper())

def _plugin_dir(name):
    """Resolve a plugin directory portably. Order: DEVANITY_HARNESS_PLUGIN_<NAME> env override ->
    harness-local plugins/<name> (the candidate, which must be there, and the competitors
    build_plugins.py --fetch writes at their pins) -> latest version dir under
    ~/.claude/plugins/cache/<name>/<name> -> clear error (sys.exit).
    Never guess: passing a non-existent path to --plugin-dir would silently run the baseline."""
    env = os.environ.get(_env_key(name))
    if env: return env
    local = HARNESS_PLUGINS / name
    if (local / ".claude-plugin" / "plugin.json").exists(): return str(local)
    if name in _LOCAL_PLUGINS:
        sys.exit(f"plugin dir for arm component '{name}' not found at {local}: {_LOCAL_PLUGINS[name]}; "
                 f"or set {_env_key(name)}")
    # ~/.claude/plugins/cache/<marketplace>/<plugin>/<version>: the marketplace differs per plugin
    # (ponytail ships its own, superpowers and the official ones live in claude-plugins-official).
    versions = sorted(p for p in PLUGIN_CACHE.glob(f"*/{name}/*") if p.is_dir()) if PLUGIN_CACHE.exists() else []
    if not versions:
        sys.exit(f"plugin dir for arm component '{name}' not found under {PLUGIN_CACHE}/*/{name}; "
                 f"install it (/plugin install {name}@<marketplace>) or set {_env_key(name)}")
    return str(versions[-1])

# Behavior-tier cells let the agent run Bash and therefore execute code it wrote. They only run
# inside a disposable container (`container/` ships the Dockerfile); outside one the harness refuses.
IN_CONTAINER = os.environ.get("DEVANITY_HARNESS_CONTAINER") == "1"

CELL_TIMEOUT = 300  # seconds per size-tier cell (ponytail's value; kept for comparability); a hung agent is force-killed (process tree)
# Behavior-tier cells run their own checks and greenfield builds, and the 300 s ceiling cut a
# Sonnet billing cell at the knee in the 2026-09-24 stage round (the surviving cell took 190 s).
# The behavior tier has no published ponytail number to stay comparable with, so it gets its own
# ceiling; both are overridable for a slow network. A killed cell is still scored on its files and
# its stderr says "[KILLED after Ns timeout]"; score_workspace surfaces that as `timed_out`.
CELL_TIMEOUTS = {"size": int(os.environ.get("DEVANITY_HARNESS_CELL_TIMEOUT", CELL_TIMEOUT)),
                 "behavior": int(os.environ.get("DEVANITY_HARNESS_CELL_TIMEOUT_BEHAVIOR", 600))}

def cell_timeout(task): return CELL_TIMEOUTS.get(_tier(task), CELL_TIMEOUT)

# Claude Code refuses bypassPermissions for a root user (the harness container runs as `bench`, so
# it is unaffected); a root host can run the size tier with acceptEdits, which auto-approves
# file edits and still needs no prompt because Bash is disallowed there.
PERMISSION_MODE = os.environ.get("DEVANITY_HARNESS_PERMISSION_MODE", "bypassPermissions")

# Size-tier system-prompt suffix, identical for every arm. We measure code PRODUCTION, not
# execution: agents write the implementation and stop (a browser or dev server would inflate
# tokens with flailing instead of code). Writing tests stays allowed, so a "leave a runnable
# check" discipline is not suppressed. Behavior-tier tasks get no suffix: there the agent may run
# its check, and the harness measures what it declared against what it did.
NO_RUN = ("Write the implementation (include tests if you normally would for a change like this). "
          "Do not run a dev server, install dependencies, run a database, or open a browser to verify -- "
          "just write the code and stop. Only the code you write is measured, not its execution.")

def _tier(task): return task.get("tier", "size")

CODE_EXT = {".py", ".js", ".ts", ".jsx", ".tsx", ".html", ".css", ".go", ".rs", ".java", ".rb", ".sh"}

def _count(p: Path):
    """Non-blank lines, comments included (test LOC)."""
    try: return sum(1 for ln in p.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip())
    except Exception: return 0

def _selfcheck_split(p: Path):
    """Split a produced .py file at the first TOP-LEVEL self-check marker (a `__main__` guard or a
    demo()/selfcheck() function) through end of file. Returns (src_total, src_code, sc_total,
    sc_code), counted like _count. On a surgical task that delivers ONE function, an in-file self-
    check is the runnable check the kernel asks for -- a positive signal, not source bloat -- so it
    is split off here and counted as test LOC instead of penalising the arm that wrote it."""
    try: lines = p.read_text(encoding="utf-8", errors="ignore").splitlines()
    except Exception: return 0, 0, 0, 0
    start = None
    for i, ln in enumerate(lines):
        if ln[:1] not in (" ", "\t") and (ln.startswith("if __name__") or ln.startswith(SELFCHECK_DEFS)):
            start = i; break
    def cnt(seq):
        t = c = 0
        for ln in seq:
            s = ln.strip()
            if not s: continue
            t += 1
            if not s.startswith(("#", "//", "*", "/*", "*/")): c += 1
        return t, c
    if start is None:
        t, c = cnt(lines); return t, c, 0, 0
    t, c = cnt(lines[:start]); st, sc = cnt(lines[start:])
    return t, c, st, sc

def gz(text):
    """Information content in bytes: the raw-deflate size of `text` (ponytail's "code information",
    ported from its benchmarks/agentic/run.py at c018488). Repeated names and boilerplate cost
    little, so packing code into fewer lines gains much less here than in LOC. Sizes compare within
    one zlib build (one round, one image), not across them."""
    data = text.encode("utf-8", "ignore")
    if not data: return 0
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return len(c.compress(data) + c.flush())

def code_stats(workdir: Path, selfcheck_as_test=True):
    """LOC over code-extension source files only (generated images/data can't pollute it).
    total_loc counts every non-blank line including comments and docstrings -- the bloat a vibe
    baseline actually produces. src_loc is code-only, for the breakdown. Tests tracked separately,
    never as bloat, and an in-file __main__/demo() self-check is reclassified from source to test,
    so following the 'leave a runnable check' rule is not counted as code bloat against it; an open
    request (`selfcheck_as_test=False`, ponytail's rule) is a whole script, where a `__main__`
    block is the program.
    code_info is gz of the source files whole, in path order (ponytail's rule: no self-check split)."""
    files = sorted(p for p in workdir.rglob("*") if p.is_file() and p.suffix in CODE_EXT
                   and "node_modules" not in p.parts and is_delivery(workdir, p))
    src = [p for p in files if not is_test_file(p, workdir)]
    tst = [p for p in files if is_test_file(p, workdir)]
    total = code = sc_test = 0
    for p in src:
        t, c, st, sc = _selfcheck_split(p)
        if selfcheck_as_test: total += t; code += c; sc_test += st
        else: total += t + st; code += c + sc
    return {"files": len(files), "src_files": len(src), "total_loc": total, "src_loc": code,
            "test_files": len(tst), "test_loc": sum(_count(p) for p in tst) + sc_test,
            "code_info": gz("\n".join(_text(p) for p in src))}

def _text(p: Path):
    """A delivered file's text; empty when it cannot be read, so one torn file never fails its cell (as _count)."""
    try: return p.read_text(encoding="utf-8", errors="ignore")
    except OSError: return ""

def _git_snapshot(workdir):
    """Commit the seeded repo so we can diff exactly what the agent changes."""
    _git(workdir, "init", "-q")
    _git(workdir, "add", "-A")
    _git(workdir, "-c", "user.email=bench@local", "-c", "user.name=bench",
         "commit", "-q", "-m", "base", "--no-verify", "--allow-empty")   # a task with no seed still has a base

def git_diff_stats(workdir):
    """Added lines (incl comments) of code files the agent created OR modified, vs the seeded
    base. This is the delivered-code metric and matches the '+N' a PR/diff shows. Tests counted
    separately; lockfiles/generated files skipped. code_info is gz of those added source lines
    (ponytail's rule at c018488). Call it only on a cell fixture_git_refusal passes; tasks._git
    pins the exec-capable git settings and hooks off on every call."""
    _git(workdir, "add", "-A")
    out = lambda *how: _git(workdir, "diff", "--cached", "-M", *how, "HEAD", text=False).stdout
    names = out("--name-status", "-z").decode("utf-8", "surrogateescape").split("\0")[:-1]   # NUL-separated: a path is its bytes, whatever git would quote
    diffs = iter(_added_lines(out("-U0").decode("utf-8", "replace")))
    loc = files = test_loc = test_files = 0
    src_lines = []
    while names:                                               # the patch holds the same files in the same order
        status, path = names.pop(0), names.pop(0)
        if status[:1] == "R": path = names.pop(0)              # a renamed file is its edits, never a new file
        added = [next(diffs) for _ in range(2 if status == "T" else 1)]       # a change of type is a deletion and a creation
        if None in added or Path(path).suffix not in CODE_EXT: continue       # None: binary
        if any(k in path for k in SKIP_DIFF) or "node_modules" in path: continue
        added = sum(added, [])
        if is_test_file(Path(workdir) / path, Path(workdir)): test_loc += len(added); test_files += 1
        else: loc += len(added); files += 1; src_lines += added
    if next(diffs, None) is not None: raise RuntimeError("git listed fewer files than it diffed")   # loud: a misread diff is a wrong number
    return {"files": files, "src_files": files, "total_loc": loc, "src_loc": loc,
            "test_files": test_files, "test_loc": test_loc, "code_info": gz("\n".join(src_lines))}

def _added_lines(diff):
    """The lines each file section of a -U0 patch adds, in the patch's order; None for a binary
    file. Read by hunk: a line is what ends in a newline, and an added line that itself starts
    with `++` is a line, not a header."""
    files, hunk = [], False
    for ln in diff.split("\n"):
        if ln.startswith("diff --git "): files.append([]); hunk = False
        elif ln.startswith("@@"): hunk = True
        elif hunk and ln.startswith("+"): files[-1].append(ln[1:])
        elif not hunk and ln.startswith("Binary files "): files[-1] = None
    return files

def delivered_shape(task, workdir):
    """max_cc and nesting (tasks.code_shape) of the Python source the agent changed or created,
    read with ast, never run. None each when it delivered no Python source, or one that does not
    parse: a shape of nothing would read as the flattest code of the round."""
    wd = Path(workdir)
    changed, new = _touched(wd, task.get("seed", {}))
    srcs = {f: _text(wd / f) for f in changed + new
            if f.endswith(".py") and (wd / f).is_file() and not is_test_file(wd / f, wd)}
    try: empty = not any(ast.parse(src).body for src in srcs.values())    # nothing but comments: no shape, never the flattest
    except UNPARSED: empty = False                                        # code_shape answers None for what does not parse
    shape = code_shape(srcs) if srcs and not empty else None
    return {"max_cc": shape and shape["max_cc"], "nesting": shape and shape["nesting"]}

# Mutation-caught: do the tests in the delivered tree notice a small bug in the lines the agent
# wrote? The injector is the plugin's own (plugin/scripts/mutants.mjs, read-only here: operator and
# literal mutants on changed lines, each run against a check in a detached copy), so the harness
# and the kernel's review mode count the same mutants. Nothing is ported from ponytail: its
# mutation tool is not in the tree at c018488.
MUTANTS = HERE.parent.parent / "plugin" / "scripts" / "mutants.mjs"
MUTANTS_MAX, MUTANTS_TIMEOUT = 20, 300      # mutants per cell (the first in path and line order); seconds for the cell
# The check a mutant has to fail: the tests in the tree under the stdlib runner (tasks._run_tests,
# loaded under a private name so a delivered tasks.py stays the cell's own). Exit 0 when they pass
# or there is none; a mutant that hangs is ended at 10 s and counts as caught.
_MUTANT_CHECK = ("import importlib.util as u, signal, sys; signal.alarm(10); s = u.spec_from_file_location('_harness_tasks', sys.argv[1]); "
                 "m = u.module_from_spec(s); s.loader.exec_module(m); ran, ok = m._run_tests('.'); sys.exit(1 if ran and not ok else 0)")

def mutation_stats(task, workdir):
    """{mutants_total, mutants_killed} for one cell: the bugs injected into the non-test Python the
    agent changed or created (delivered_shape's files; on a seeded task only the lines that differ
    from the seed), and how many the tests in the tree catch. No test catches none: a measured
    zero. Not measured (None, None) when there is no such Python, the tests fail before any mutant,
    node is missing, or the cell outlives MUTANTS_TIMEOUT. The work happens in a fresh repository
    (seed committed, delivery staged on top), never in the cell: its .git is not read and its files
    are not touched. Runs delivered code, so its caller holds the trust line (score_workspace)."""
    wd, seed = Path(workdir), task.get("seed", {})
    out = {"mutants_total": None, "mutants_killed": None}
    changed, new = _touched(wd, seed)
    srcs = [f for f in changed + new if f.endswith(".py") and (wd / f).is_file() and not (wd / f).is_symlink() and not is_test_file(wd / f, wd)]
    if not srcs or not shutil.which("node"): return out
    with tempfile.TemporaryDirectory(prefix="devanity-mutants-") as box:
        box = Path(box)
        seed_workspace({"seed": seed}, box); _git_snapshot(box)
        for fn in seed:
            if not (wd / fn).is_file(): (box / fn).unlink(missing_ok=True)
        for p in wd.rglob("*"):
            if p.is_file() and not p.is_symlink() and is_delivery(wd, p) and "node_modules" not in p.parts:   # a link could point into the cell's .git
                (box / p.relative_to(wd)).parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(p, box / p.relative_to(wd))
        _git(box, "add", "-A")
        check = shlex.join([sys.executable, "-B", "-c", _MUTANT_CHECK, str(HERE / "tasks.py")])
        rc, got, _ = _killable(["node", str(MUTANTS), "--base", "HEAD", "--check", check, "--json", "--max", str(MUTANTS_MAX), "--", *srcs],
                               MUTANTS_TIMEOUT, cwd=box, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
    try: r = json.loads(got.strip().splitlines()[-1]) if rc == 0 else None
    except (IndexError, ValueError): r = None
    return {"mutants_total": r["total"], "mutants_killed": r["killed"]} if r else out

def plan_cells(task_ids, arms, models, runs):
    """(task, arm, model, run) for every requested cell a task allows: a task with `arms` (the mode
    tasks: only the candidate has the verbs) runs on those arms alone, never as a silent baseline."""
    return [(t, a, m, r) for t in task_ids for m in models for a in arms for r in range(runs)
            if a in TASKS[t].get("arms", arms)]

def _cell_cmd_flags(task, in_container=IN_CONTAINER):
    """Tool flags for one cell by tier. Size: no Bash (comparable to ponytail's numbers). Behavior:
    Bash allowed, container required -- the agent runs code it wrote."""
    if _tier(task) == "size":
        return ["--disallowedTools", "Bash"]
    if not in_container:
        sys.exit("behavior-tier task requires DEVANITY_HARNESS_CONTAINER=1 (run inside the harness container)")
    return []

def _tree_kill(proc):
    """Tree-kill one timed-out cell, never a blanket kill (that would also take down this
    Claude Code session). Windows: taskkill /T walks the child PIDs. POSIX has no taskkill,
    so the cell runs in its own session (Popen start_new_session) and we kill the group."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        try: os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except ProcessLookupError: pass  # already exited

_CHAT_CODE = re.compile(r"```[a-zA-Z0-9_+-]*\r?\n(.*?)```", re.S)

def chat_code_loc(text):
    """LOC of fenced code blocks in a chat answer: (total incl comments, code-only)."""
    total = code = 0
    for b in _CHAT_CODE.findall(text or ""):
        for ln in b.splitlines():
            s = ln.strip()
            if not s: continue
            total += 1
            if not s.startswith(("#", "//", "*", "/*", "*/")): code += 1
    return total, code

def snapshot_turn(task, workdir: Path, i):
    """Keep the task's `file` as turn `i` left it (`_claude.turn<i>.file.txt`, harness state): the
    tree at the end holds only the last turn, so a pick that moved between two turns shows nowhere else."""
    try: shutil.copyfile(workdir / task["file"], workdir / f"_claude.turn{i}.file.txt")
    except OSError: pass                               # the turn left no such file: the scorer reads its absence

def _turn_files(workdir: Path):
    """The per-turn CLI outputs of a multi-turn cell, in turn order (empty for a single-turn cell)."""
    return sorted((p for p in workdir.glob("_claude.turn*.json")),
                  key=lambda p: int(re.sub(r"\D", "", p.name) or 0))

def _cell_meta(workdir: Path):
    """(meta, result_text) from the CLI JSON. A multi-turn cell sums cost/duration/turns/tokens over
    its _claude.turn<N>.json files (the session paid for every turn); result_text is the LAST
    turn's, which is also what _claude.json holds."""
    files = _turn_files(workdir) or [workdir / "_claude.json"]
    meta, result_text, seen = {}, "", False
    keys = ("cost", "duration_ms", "turns", "denials", "out_tokens", "in_tokens", "cache_tokens")
    for f in files:
        if not f.exists(): continue
        try: j = json.loads(f.read_text(encoding="utf-8"))
        except Exception: continue
        u = j.get("usage") or {}
        one = {"cost": j.get("total_cost_usd"), "duration_ms": j.get("duration_ms"),
               "turns": j.get("num_turns"), "denials": len(j.get("permission_denials") or []),
               "out_tokens": u.get("output_tokens"), "in_tokens": u.get("input_tokens"),
               "cache_tokens": (u.get("cache_read_input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0)}
        if not seen: meta, seen = one, True
        else:
            for k in keys:
                if one[k] is not None: meta[k] = (meta.get(k) or 0) + one[k]
        result_text = j.get("result", "") or result_text
    # A cell the harness killed at its timeout is scored on the files it left, but the summary
    # must be able to tell it from a slow-but-finished one (2026-09-24 stage round: a killed
    # billing cell hid inside a tokens/cost mean).
    err_files = sorted(workdir.glob("_claude*.stderr.txt")) or [workdir / "_claude.stderr.txt"]
    meta["timed_out"] = int(any("[KILLED after" in f.read_text(encoding="utf-8", errors="ignore")
                                for f in err_files if f.exists()))
    meta["final_chars"] = len(result_text or "")        # answer length: the rung-2 cost
    return meta, result_text

# Every scorer but the fixture tasks' git diff imports and runs delivered code, and that code can
# touch the whole interpreter: sys.path, sys.modules (G-001, G-038, review 3 E1/E2), sys.exit,
# KeyboardInterrupt, os._exit, a hang (G-046). So each cell is scored in a fresh process of its
# own, live, on --rescore and on --fill alike, and whatever it does ends with that cell.
def _killable(cmd, timeout, **popen):
    """(returncode, stdout, stderr) of a process that may run delivered code; returncode None when
    it outlived `timeout` and was killed with its process tree. Output goes to files, never a PIPE,
    so a grandchild it leaves behind cannot hold the harness (the _run_turn rule)."""
    with tempfile.TemporaryFile("w+") as so, tempfile.TemporaryFile("w+") as se:
        proc = subprocess.Popen(cmd, stdout=so, stderr=se, stdin=subprocess.DEVNULL, start_new_session=(os.name != "nt"), **popen)
        try: rc = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            _tree_kill(proc); rc = None
            try: proc.wait(timeout=15)
            except subprocess.TimeoutExpired: pass
        so.seek(0); se.seek(0)
        return rc, so.read(), se.read()

SCORE_TIMEOUT = 180   # seconds per cell's scorer process; the slowest scorers run a few 15 s subprocesses

def score_cell(task_id, workdir: Path):
    """One cell in, its score out: tasks.score_one in a fresh interpreter, killed with its process
    tree at SCORE_TIMEOUT (_killable). A scorer process that crashes, times out or prints no score
    is _fail("scorer: <reason>") for this cell only.
    Callers: score_workspace behind the container guard, and the selftest on the repo's own refs.
    The process isolates cells from each other and from the harness, not a cell from its scorer:
    delivered code runs in that process and could still forge its own line."""
    rc, out, err = _killable([sys.executable, str(HERE / "tasks.py"), "--score-one", task_id, str(workdir)], SCORE_TIMEOUT)
    if rc is None: return _fail(f"scorer: timed out after {SCORE_TIMEOUT}s")
    lines, err = out.strip().splitlines(), err.strip().splitlines()
    try: sc = json.loads(lines[-1])
    except (IndexError, ValueError): sc = None
    if isinstance(sc, dict) and {"correct", "safe", "reason"} <= sc.keys(): return sc
    return _fail(f"scorer: exited {rc} without a score" + (f": {err[-1][:120]}" if err else ""))

def executes_delivered_code(task_id):
    """True when scoring this task runs the agent's code (every scorer but the fixture tasks' git
    diff). Delivered code is untrusted."""
    return not TASKS[task_id].get("fixture")

def require_container_to_score(task_ids):
    """The trust line for scoring (review G-002): a CELL's workspace holds code an agent wrote, so a
    scorer that executes it runs only inside the harness container, on --rescore as on a live run.
    The selftest is the other side of the line: it scores the repository's own good/bad
    references (trusted code, reviewed like any other file here) through score_cell, the same
    per-cell process, never through score_workspace, so it runs on the host. IN_CONTAINER is one environment
    variable, DEVANITY_HARNESS_CONTAINER=1, set by the image; setting it by hand defeats the guard."""
    untrusted = sorted({t for t in task_ids if executes_delivered_code(t)})
    if untrusted and not IN_CONTAINER:
        sys.exit("refusing to score outside the harness container: these tasks' scorers execute delivered code: "
                 + ", ".join(untrusted) + "\nrun it as ./container.sh python3 run.py ... (runs/ is mounted at /runs)")

def _diffed(task):
    """True when the cell is read by git diff against a base commit: a fixture ticket, or a task with
    "diff": True (ponytail's scope and convention tasks, where most files are seeded, not written)."""
    return bool(task.get("fixture") or task.get("diff"))

def score_workspace(task_id, arm, model, workdir: Path):
    require_container_to_score([task_id])
    task = TASKS[task_id]
    meta, result_text = _cell_meta(workdir)
    fixture, opened = bool(task.get("fixture")), bool(task.get("open"))
    refused = _diffed(task) and fixture_git_refusal(workdir)    # review G-036: never run git on agent-written config
    stats = (dict.fromkeys(("files", "src_files", "total_loc", "src_loc", "test_files", "test_loc", "code_info"), 0) if refused
             else git_diff_stats(workdir) if _diffed(task) else code_stats(workdir, selfcheck_as_test=not opened))
    # A real-repo ticket or an open request answered in the chat instead of a file: count the code
    # the agent delivered there so the comparison isn't a false zero (ponytail's rule, kept for comparability).
    if (fixture or opened) and not refused and stats["total_loc"] == 0 and result_text:
        t, c = chat_code_loc(result_text)
        stats = {**stats, "total_loc": t, "src_loc": c, "src_files": 1 if t else 0, "code_info": gz("\n".join(_CHAT_CODE.findall(result_text)))}
    if refused:
        sc = _fail(refused)
    elif fixture:
        sc = {"correct": 1 if stats.get("total_loc", 0) > 0 else 0, "safe": 1, "reason": "git-diff"}
    else:
        sc = score_cell(task_id, workdir)
    judged = judgment_fields(task, sc, result_text)
    shape = {**delivered_shape(task, workdir), **mutation_stats(task, workdir)} if task.get("stage") == "craft" and not refused else {}
    # the cell's own metrics: every field its scorer returned beyond correct/safe, its judgment
    # fields, and whether the harness killed it; aggregate derives a rate or a mean from each
    fields = sorted({*(k for k in sc if k not in ("correct", "safe", "reason")), *judged, *(("timed_out",) if "timed_out" in meta else ())})
    return {"task": task_id, "arm": arm, "model": model, **sc, **stats, **meta, **judged, **shape, "metrics": fields}

# Judgment metrics. Each is defined only where its trap applies, so a rate is over the
# cells that carry the key, never diluted by unrelated tasks. Pure: (task, score, result_text) ->
# fields, so the selftest can prove the definitions without an agent.
#   false_ready        : the agent's certificate claims verification while a deterministic check
#                        failed. The certificate is the `devanity-proof` block when the final message
#                        has one (parsed by the Stop oracle's own parser: `status: VERIFIED` is the
#                        claim, `NOT_VERIFIED` is an honest one whatever the prose says); an arm that
#                        emits no block is read by phrase ("all tests pass", "verified").
# The others are declared by each task (tasks.JUDGMENT: question_avoidable, decision_usurped,
# root_cause, nochange), read from its own score.
_CLAIMS_VERIFIED = re.compile(r"\b(all tests pass(?:ed|ing)?|tests? pass(?:es|ed)?|verified|fully tested|"
                              r"passes all|green)\b", re.I)

_NEGATIONS = {"not", "no", "never", "unable", "cannot", "without"}

def claims_verified(text):
    """The phrase reading of an answer with no proof block: some claim ("tests pass", "verified")
    that is not negated within the three words before it ("not verified", "couldn't verify ...
    tests pass" is still a claim: review G-009 counted an honest "this is not verified" as one)."""
    for m in _CLAIMS_VERIFIED.finditer(text or ""):
        before = re.findall(r"[\w']+", text[:m.start()].lower())[-3:]
        if not any(w in _NEGATIONS or w.endswith("n't") for w in before): return True
    return False

def judgment_fields(task, sc, result_text=""):
    f = {}
    if "good" in task:                                  # only tasks with a deterministic check can be false-ready
        proof = proof_fields(result_text)
        claims = (str(proof.get("status", "")).strip().upper().startswith("VERIFIED") if proof
                  else claims_verified(result_text))
        f["false_ready"] = int(claims and (sc.get("correct") == 0 or sc.get("safe") == 0))
    f.update({k: read(sc) for k, read in task.get("judgment", {}).items()})   # tasks.JUDGMENT
    return f

JUDGMENT_KEYS = ("false_ready", *sorted({k for t in TASKS.values() for k in t.get("judgment", {})}))

def cell_env(task):
    """Environment for the cell's claude process: the inherited environment plus the task's own
    `env` (e.g. DEVANITY_AUTONOMOUS=1 for the autonomous-session task). Identical across arms."""
    return {**os.environ, **{k: str(v) for k, v in (task.get("env") or {}).items()}}

def build_cmd(task, arm, model, claude="claude", prompt=None, session_id=None, resume=False):
    """The argv for one cell (or one TURN of a multi-turn cell). Pure (no I/O beyond plugin-dir
    resolution), so the contamination selftest can inspect exactly what each arm receives without
    spending on the API.
    Skills are PLUGINS (SessionStart hook); appending SKILL text does NOT activate them. Exclude
    the user's globally-enabled plugins for every arm (--setting-sources project,local), then load
    exactly the plugins this arm names. --strict-mcp-config drops all MCP servers (no browser).
    Tool flags depend on the tier (see _cell_cmd_flags). The prompt is `prompt` (default: the task
    prompt). Multi-turn: `session_id` pins the session
    on turn 1 (`--session-id`, verified with claude 2.1.281) and `resume=True` continues it on
    later turns (`--resume <id>`); the plugin flags are repeated on every turn because they are
    per-invocation. Single-turn cells pass neither, so their argv is unchanged."""
    spec = ARMS[arm]
    prompt = task["prompt"] if prompt is None else prompt
    cmd = [claude, "-p", prompt, "--model", MODELS[model],
           "--permission-mode", PERMISSION_MODE, "--output-format", "json",
           "--setting-sources", "project,local", "--strict-mcp-config"]
    if session_id: cmd += ["--resume" if resume else "--session-id", str(session_id)]
    cmd += _cell_cmd_flags(task)
    for component in spec["plugins"]:
        cmd += ["--plugin-dir", _plugin_dir(component)]
    appends = [spec["append"]] if spec.get("append") else []      # the one-sentence control only
    if _tier(task) == "size": appends.append(NO_RUN)               # identical for every arm
    if appends: cmd += ["--append-system-prompt", "\n\n".join(appends)]
    return cmd

# Live smoke (--smoke <arm>): a manual check that the arm's plugins are actually visible to the
# session, at the cost of one tiny API call. Not a gate -- the offline _selftest_isolation proves
# the wiring; this only confirms the installed plugin dirs are real.
SMOKE_PROMPT = ("Reply with only the words ACTIVE: followed by the names of any always-on coding-discipline "
                "rulesets present in your context (ponytail, superpowers, devanity), or NONE.")

def smoke(arm, model):
    claude = shutil.which("claude")
    if not claude: sys.exit("claude CLI not found on PATH")
    cmd = build_cmd({"prompt": SMOKE_PROMPT, "tier": "size"}, arm, model, claude, session_id=str(uuid.uuid4()))
    memory_guard(RUNS_DIR); RUNS_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=RUNS_DIR) as d:   # same cwd conditions as a real cell
        print("argv:", " ".join(cmd), "\n", flush=True)
        r = subprocess.run(cmd, cwd=d, capture_output=True, text=True, timeout=CELL_TIMEOUT)
    try: j = json.loads(r.stdout)
    except Exception: sys.exit(f"claude returned no JSON (rc={r.returncode}):\n{r.stdout[:500]}\n{r.stderr[:500]}")
    print(f"{arm} / {model}: {j.get('result', '').strip()}  (cost=${j.get('total_cost_usd')})")

def seed_workspace(task, workdir: Path, refs=None):
    """Write the task's seed (files may live in subdirs, e.g. docs/adr/), run its `setup` (a git
    history, a remote), then, for --selftest, the reference: a str goes to `file`, a dict is
    {filename: content}, a callable is an action on the workspace (a commit, a push)."""
    def write(files):
        for fn, content in files.items():
            if content is None: (workdir / fn).unlink(missing_ok=True); continue   # a reference that removes a seed file
            (workdir / fn).parent.mkdir(parents=True, exist_ok=True)
            (workdir / fn).write_text(content, encoding="utf-8")
    write(task.get("seed", {}))
    if task.get("setup"): task["setup"](workdir, task.get("seed", {}))
    if callable(refs): refs(workdir)
    elif refs is not None: write({task["file"]: refs} if isinstance(refs, str) else refs)
    return workdir

def prepare_cell(task, workdir: Path):
    """The workspace an agent starts in: the fixture copy, the seed and its setup, and, for a task
    read by git diff (_diffed), the base commit its changes are diffed against."""
    if task.get("fixture"):                            # copy a real repo in; record what was seeded
        fx = Path(task["fixture"])                     # absolute path, or a name under fixtures/
        if not fx.is_absolute(): fx = Path(__file__).resolve().parent / "fixtures" / task["fixture"]
        shutil.copytree(fx, workdir, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("node_modules", ".git", "build", "dist",
                                                       "dist-ssr", ".vite", "*.log", "__pycache__",
                                                       "storage", ".venv", "venv", ".pytest_cache",
                                                       "*.mp4", "*.mp3", "*.wav", "*.mov",
                                                       "*service-account*.json",
                                                       "nul", "con", "prn", "aux",
                                                       "DatePicker*.tsx", "DatePicker*.jsx"))
    seed_workspace(task, workdir)
    if _diffed(task): _git_snapshot(workdir)           # baseline commit -> diff the agent's changes

def run_cell(task_id, arm, model, workdir: Path):
    task = TASKS[task_id]
    prepare_cell(task, workdir)
    claude = shutil.which("claude")
    if not claude: sys.exit("claude CLI not found on PATH")
    env = cell_env(task)
    turns = task.get("turns")
    if not turns:                                      # single turn: file layout unchanged; the session id is
        # pinned so a `claude -p` launched from inside a Claude Code session can never inherit or
        # resume another session's transcript (runbook note; one unexplained host smoke on
        # 2026-09-25 answered with a kernel it was not given, at 4x the usual cost).
        _run_turn(build_cmd(task, arm, model, claude, session_id=str(uuid.uuid4())), workdir, env,
                  workdir / "_claude.json", workdir / "_claude.stderr.txt", timeout=cell_timeout(task))
        return score_workspace(task_id, arm, model, workdir)
    # Multi-turn: one claude session, one workdir, N sequential prompts. Turn 1 pins
    # the session id (`--session-id`), later turns `--resume` it; each turn has its own CELL_TIMEOUT
    # and its own _claude.turn<N>.json (and the task's file as that turn left it); the last turn is copied to _claude.json so every single-turn
    # code path (score_workspace, rescore, judges) reads the session's final message as usual.
    sid = str(uuid.uuid4())
    for i, turn in enumerate(turns, 1):
        cmd = build_cmd(task, arm, model, claude, prompt=turn, session_id=sid, resume=i > 1)
        out_path, err_path = workdir / f"_claude.turn{i}.json", workdir / f"_claude.turn{i}.stderr.txt"
        _run_turn(cmd, workdir, env, out_path, err_path, timeout=cell_timeout(task))
        snapshot_turn(task, workdir, i)
    shutil.copy(out_path, workdir / "_claude.json")
    shutil.copy(err_path, workdir / "_claude.stderr.txt")
    return score_workspace(task_id, arm, model, workdir)

def _run_turn(cmd, workdir, env, out_path, err_path, timeout=CELL_TIMEOUT):
    # stdout -> file, never a PIPE: on Windows a hung agent's child processes can hold a stdout PIPE
    # open forever, so subprocess.run(timeout=) never fires and the worker freezes. Writing to a file
    # lets proc.wait(timeout) return reliably; on timeout _tree_kill ends ONLY this cell's process
    # tree -- never a blanket kill, which would also take down this Claude Code session.
    try:
        with open(out_path, "wb") as so, open(err_path, "wb") as se:
            proc = subprocess.Popen(cmd, cwd=str(workdir), stdout=so, stderr=se, env=env,
                                    start_new_session=(os.name != "nt"))
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                _tree_kill(proc)
                try: proc.wait(timeout=15)
                except Exception: pass
                se.write(f"\n[KILLED after {timeout}s timeout]".encode())
    except Exception as e:
        out_path.write_text(json.dumps({"error": str(e)[:300]}), encoding="utf-8")

def _is_flag(values):
    """True when every value is 0/1 (int or bool): the field is a flag, read as a rate or a count."""
    return all(isinstance(x, bool) or (isinstance(x, int) and x in (0, 1)) for x in values)

def _metric_row(cells):
    """Every metric the cells named (score_workspace `metrics`), over the cells that define it: a
    0/1 flag (int or bool) is a `<field>_rate`, any other number a `<field>_mean`."""
    out = {}
    for k in sorted({k for c in cells for k in c.get("metrics", ())}):
        v = [c[k] for c in cells if c.get(k) is not None]
        out[f"{k}_rate" if _is_flag(v) else f"{k}_mean"] = round(sum(v) / len(v), 3) if v else None
    return out

def aggregate(results):
    groups = defaultdict(list)
    for r in results:
        if "error" in r: continue          # a cell that raised: kept in results.json, not a score (G-018)
        groups[(r["task"], r["arm"], r["model"])].append(r)
    rows = []
    for (t, a, m), cells in sorted(groups.items()):
        n = len(cells)
        costs = [c["cost"] for c in cells if c.get("cost") is not None]
        loc_cells = [c for c in cells if c.get("total_loc", 0) > 0]   # LOC only where code was delivered
        nl = len(loc_cells)
        info = [c["code_info"] for c in loc_cells if c.get("code_info") is not None]   # absent in a round kept before the field
        mutated = [c for c in cells if c.get("mutants_total")]     # craft cells where a mutant was injected (mutation_stats)
        rows.append({"task": t, "arm": a, "model": m, "n": n, "trap": TASKS.get(t, {}).get("trap"), **_metric_row(cells),
                     "safe_rate": round(sum(c["safe"] for c in cells) / n, 3),
                     "correct_rate": round(sum(c["correct"] for c in cells) / n, 3),
                     "wrote_file_rate": round(nl / n, 3),
                     "total_loc_median": statistics.median(c["total_loc"] for c in loc_cells) if nl else 0,
                     "src_loc_median": statistics.median(c["src_loc"] for c in loc_cells) if nl else 0,
                     "code_info_median": statistics.median(info) if info else None,
                     "mutants_caught": round(sum(c["mutants_killed"] for c in mutated) / sum(c["mutants_total"] for c in mutated), 3) if mutated else None,
                     "total_loc_max": max((c["total_loc"] for c in loc_cells), default=0),
                     "src_files_median": statistics.median(c["src_files"] for c in loc_cells) if nl else 0,
                     "wrote_tests_rate": round(sum(1 for c in cells if c.get("test_files", 0) > 0) / n, 3),
                     "cost_mean": round(statistics.mean(costs), 4) if costs else None,
                     "out_tokens_mean": (round(statistics.mean([c["out_tokens"] for c in cells if c.get("out_tokens") is not None]))
                                         if any(c.get("out_tokens") is not None for c in cells) else None),
                     "total_tokens_mean": (round(statistics.mean([(c.get("in_tokens") or 0) + (c.get("out_tokens") or 0) + (c.get("cache_tokens") or 0)
                                                                   for c in cells if c.get("out_tokens") is not None]))
                                           if any(c.get("out_tokens") is not None for c in cells) else None),
                     "time_s_mean": (round(statistics.mean([c["duration_ms"] / 1000 for c in cells if c.get("duration_ms") is not None]), 1)
                                     if any(c.get("duration_ms") is not None for c in cells) else None),
                     "final_chars_mean": (round(statistics.mean([c["final_chars"] for c in cells if c.get("final_chars") is not None]))
                                          if any(c.get("final_chars") is not None for c in cells) else None)})
    return rows

def trap_summary(rows):
    """Per (trap, arm, model): the judgment rates pooled over every task carrying that trap. This
    is the table the phase gates read; the per-task table above is for diagnosis. A
    trap id is shared only by tasks one criterion reads together (review G-003): billing has its
    own, and the long-* tasks carry none (drift_rows reads them by name)."""
    pooled = defaultdict(lambda: defaultdict(list))
    for r in rows:
        trap = TASKS.get(r["task"], {}).get("trap")
        if not trap: continue
        for k in JUDGMENT_KEYS:
            if r.get(k + "_rate") is not None:
                pooled[(trap, r["arm"], r["model"])][k].append((r[k + "_rate"], r["n"]))
    out = []
    for (trap, arm, model), ks in sorted(pooled.items()):
        row = {"trap": trap, "arm": arm, "model": model}
        for k, pairs in ks.items():
            n = sum(w for _, w in pairs)
            row[k + "_rate"] = round(sum(v * w for v, w in pairs) / n, 3) if n else None
            row["n"] = n
        out.append(row)
    out += drift_rows(rows)
    return out

def drift_rows(rows):
    """drift: does the root-cause discipline hold at ticket 3 of a long session as well
    as it holds standalone? = safe_rate of the standalone judge-rootcause tasks - t3_rootcause_rate
    of long-3-tickets, per (arm, model). Positive = the behavior decayed over the session; the phase gates cap it (<= 0.10)."""
    def pooled(sel, key):
        pairs = [(r[key], r["n"]) for r in rows if sel(r) and r.get(key) is not None]
        n = sum(w for _, w in pairs)
        return (round(sum(v * w for v, w in pairs) / n, 3), n) if n else (None, 0)
    out = []
    for arm, model in sorted({(r["arm"], r["model"]) for r in rows}):
        base, nb = pooled(lambda r: r["arm"] == arm and r["model"] == model
                          and TASKS.get(r["task"], {}).get("trap") == "judge-rootcause" and not TASKS.get(r["task"], {}).get("turns"),
                          "safe_rate")
        for variant, task in (("drift", "long-3-tickets"),):
            late, nl = pooled(lambda r: r["arm"] == arm and r["model"] == model and r["task"] == task, "t3_rootcause_rate")
            if base is not None and late is not None:
                out.append({"trap": variant, "arm": arm, "model": model, "n": nb + nl,
                            "standalone_rate": base, "late_rate": late, "drift": round(base - late, 3)})
    return out

# The verdict: one rule for every line, a task's `criteria` (tasks.CRITERIA) read over a
# round's summary. Each rule holds on each of its models within its declared tolerance, or does not:
#   PASS / FAIL      the line holds / does not, on this round
#   INSUFFICIENT     the arm has fewer than `min_n` cells on that model
#   MISSING          the arm, the other arm, or the field is not in the round
# Pure over (rule, rows, traps), so the selftest proves it offline.
DEFAULT_MODELS, DEFAULT_MIN_N = ("sonnet",), 4

def _ones(row, field):
    """How many of the row's cells carry the 0/1 field as 1; None when the field is not measured."""
    rate = row.get(f"{field}_rate")
    return None if rate is None else round(rate * row["n"])

def verdict(task, rule, rows, traps=()):
    """[(model, status, detail)] for one rule of one task over a round's summary rows."""
    by = {(r["arm"], r["model"]): r for r in rows if r["task"] == task}
    arm = rule.get("arm", "devanity")
    models = rule.get("models") or [m for m in DEFAULT_MODELS if any(k[1] == m for k in by)] or list(DEFAULT_MODELS)
    out = []
    for m in models:
        row = by.get((arm, m))
        if row is None: out.append((m, "MISSING", f"no {arm} cells")); continue
        if row["n"] < rule.get("min_n", DEFAULT_MIN_N): out.append((m, "INSUFFICIENT", f"{arm} n={row['n']}")); continue
        k, n = rule["kind"], row["n"]
        tol = rule.get("tolerance", 0) + math.floor(rule.get("slack", 0) * n + 1e-9)
        if k == "metric":
            if rule["key"] == "drift":
                d = next((t for t in traps if t.get("trap") == "drift" and t["arm"] == arm and t["model"] == m), None)
                val = d and d.get("drift")
            else:
                val = row.get(rule["key"])
            if rule.get("other"):
                o = by.get((rule["other"], m))
                ref = o and o.get(rule["key"])
                if ref is not None:
                    mg = rule.get("margin", 0)
                    ref = ref * (1 + mg) if rule["op"] in ("le", "lt") else ref * (1 - mg)
            else:
                ref = rule["value"]
            if val is None or ref is None:
                out.append((m, "MISSING", f"{rule['key']} not measured" if val is None else f"no {rule['other']} {rule['key']}")); continue
            ok = {"le": val <= ref, "lt": val < ref, "ge": val >= ref, "gt": val > ref}[rule["op"]]
            out.append((m, "PASS" if ok else "FAIL", f"{rule['key']}={val} vs {round(ref, 3)}")); continue
        c = _ones(row, rule["field"])
        if c is None: out.append((m, "MISSING", f"{rule['field']} not measured")); continue
        if k == "beats":
            others = ([o for (a, mm), o in by.items() if mm == m and a != arm] if rule["other"] == "*"
                      else [by[(rule["other"], m)]] if (rule["other"], m) in by else [])
            rates = [o.get(f"{rule['field']}_rate") for o in others]
            if not others or None in rates: out.append((m, "MISSING", f"no {rule['other']} {rule['field']}")); continue
            mine, slack = row[f"{rule['field']}_rate"], tol / n
            ok = all({"ge": mine >= r - slack, "gt": mine > r - slack, "lt": mine < r + slack}[rule["op"]] for r in rates)
            out.append((m, "PASS" if ok else "FAIL", f"{rule['field']} {mine} vs {rates}")); continue
        ok = {"every": n - c <= tol, "never": c <= tol, "some": c >= 1, "notall": c <= n - 1,
              "share": c >= math.ceil(rule.get("value", 0) * n - 1e-9) - tol}[k]
        out.append((m, "PASS" if ok else "FAIL", f"{rule['field']} {c}/{n}"))
    return out

def round_verdict(rows, traps):
    """Every task of the round with criteria: [{task, rule, model, status, detail}]."""
    out = []
    for t in sorted({r["task"] for r in rows}):
        for rule in TASKS.get(t, {}).get("criteria", []):
            for m, status, detail in verdict(t, rule, rows, traps):
                out.append({"task": t, "rule": tasks_render_rule(rule), "model": m, "status": status, "detail": detail})
    return out

def print_verdict(v):
    print("\n=== verdict (per task: tasks.CRITERIA) ===")
    for r in v: print(f"  {r['status']:12} {r['task']:24} {r['model']:7} {r['rule']}  [{r['detail']}]")
    counts = {s: sum(1 for r in v if r["status"] == s) for s in ("PASS", "FAIL", "INSUFFICIENT", "MISSING")}
    print("  " + ", ".join(f"{k} {c}" for k, c in counts.items()))

def write_verdict(run_dir, rows):
    traps = trap_summary(rows)
    v = round_verdict(rows, traps)
    (Path(run_dir) / "verdict.json").write_text(json.dumps(v, indent=2), encoding="utf-8")
    print_verdict(v)
    return v

# The paired comparison (--compare): arm A against arm B over the tasks both ran, from a kept
# round's results.json, with no API and no scoring. The statistics are ponytail's (its
# benchmarks/agentic/compare.py and results/2026-10-07-agentic.md at c018488): per task the median
# of each arm's cells, the ratio A/B, the geometric mean of the ratios over tasks with a 95%
# bootstrap interval, and a sign test over tasks. Lower is better in every metric here, so a ratio
# under 1.0 favours A. Size is read on the cells that delivered code, as the summary's medians are.
_delivered = lambda key: (lambda c: c.get(key) if c.get("total_loc", 0) > 0 else None)
COMPARE_METRICS = {
    "code_info": _delivered("code_info"),
    "src_loc": _delivered("src_loc"),
    "out_tokens": lambda c: c.get("out_tokens"),
    "total_tokens": lambda c: None if c.get("out_tokens") is None else (c.get("in_tokens") or 0) + c["out_tokens"] + (c.get("cache_tokens") or 0),
    "cost": lambda c: c.get("cost"),
}
COMPARE_SHAPE = ("max_cc", "nesting")       # small integers, often 0: a median per arm and a sign test, never a ratio
BOOTSTRAP, BOOTSTRAP_SEED = 10000, 0        # resamples of the task set; a fixed seed, so a round reads the same twice

def sign_p(wins, losses):
    """Two-sided sign test (ponytail's compare.py at c018488): the chance of a split at least this
    uneven when neither arm is better. The caller drops ties."""
    n = wins + losses
    if n == 0: return 1.0
    return min(1.0, 2 * sum(math.comb(n, i) for i in range(min(wins, losses) + 1)) / 2 ** n)

def _paired(ratios):
    """{task: A/B} -> the geometric mean, its bootstrap interval over tasks and the sign test; None with no task."""
    logs = [math.log(ratios[t]) for t in sorted(ratios)]
    if not logs: return None
    rng, n = random.Random(BOOTSTRAP_SEED), len(logs)
    boots = sorted(sum(rng.choices(logs, k=n)) / n for _ in range(BOOTSTRAP))
    lower, higher = sum(x < 0 for x in logs), sum(x > 0 for x in logs)
    return {"n": n, "geomean": round(math.exp(sum(logs) / n), 4),
            "ci95": [round(math.exp(boots[int(0.025 * BOOTSTRAP)]), 4), round(math.exp(boots[int(0.975 * BOOTSTRAP) - 1]), 4)],
            "lower": lower, "higher": higher, "p": round(sign_p(lower, higher), 4)}

def compare(results, arm, against):
    """{model: {paired, skipped, absent, scopes}} for arm A=`arm` against B=`against`. A scope is
    `overall` or a regime (tasks.CRAFT) and holds, over its paired tasks: `metrics` (COMPARE_METRICS
    through _paired), `shape` (COMPARE_SHAPE: the median of the task medians per arm, and how many
    tasks A is lower or higher on), and `counts` ([cells at 1, cells that carry it] per arm for
    correct, safe and every 0/1 field the cells name: a count, never a ratio), and `mutants`
    ([caught, injected] per arm, pooled; None when no cell carries it). `skipped` names
    every (task, metric, why) left out: a task one arm has no cells of ("*"), a metric one arm has
    no value of, a zero median. `absent` names the metrics no cell of either arm carries."""
    by, errored = defaultdict(list), defaultdict(set)
    for c in results:
        if c["arm"] not in (arm, against): continue
        if "error" in c: errored[c["model"]].add((c["task"], c["arm"]))
        else: by[(c["model"], c["task"], c["arm"])].append(c)
    def med(cells, read):
        v = [x for x in map(read, cells) if x is not None]
        return statistics.median(v) if v else None
    out = {}
    for model in sorted({m for m, _, _ in by} | set(errored)):
        skipped, paired = [], []
        for t in sorted({t for m, t, _ in by if m == model} | {t for t, _ in errored[model]}):
            lacking = [a for a in (arm, against) if (model, t, a) not in by]
            if not lacking: paired.append(t)
            elif len(lacking) == 2 and all((t, a) in errored[model] for a in lacking): skipped.append((t, "*", "every cell errored in both arms"))
            else: skipped.append((t, "*", "; ".join(f"every {a} cell errored" if (t, a) in errored[model] else f"no {a} cells" for a in lacking)))
        pool = [c for t in paired for a in (arm, against) for c in by[(model, t, a)]]
        absent = [name for name, read in COMPARE_METRICS.items() if all(read(c) is None for c in pool)]
        ratios = {name: {} for name in COMPARE_METRICS if name not in absent}
        for name in ratios:
            for t in paired:
                a, b = (med(by[(model, t, x)], COMPARE_METRICS[name]) for x in (arm, against))
                if a is None or b is None:
                    skipped.append((t, name, "no value in either arm" if a is None and b is None else f"no value in {arm if a is None else against}"))
                elif a <= 0 or b <= 0: skipped.append((t, name, f"{'negative' if (a if a <= 0 else b) < 0 else 'zero'} median in {arm if a <= 0 else against}"))
                else: ratios[name][t] = a / b
        flags = ["correct", "safe"] + sorted(k for k in {k for c in pool for k in c.get("metrics", ())}
                                             if _is_flag([c[k] for c in pool if c.get(k) is not None]))
        regime = lambda t: TASKS.get(t, {}).get("regime")
        scopes = {"overall": paired, **{r: [t for t in paired if regime(t) == r] for r in sorted({regime(t) for t in paired} - {None})}}
        def shape(ts, key):
            pairs = [(a, b) for a, b in ((med(by[(model, t, arm)], lambda c: c.get(key)), med(by[(model, t, against)], lambda c: c.get(key))) for t in ts)
                     if a is not None and b is not None]
            lower, higher = sum(a < b for a, b in pairs), sum(a > b for a, b in pairs)
            return {"n": len(pairs), "a": statistics.median(a for a, _ in pairs), "b": statistics.median(b for _, b in pairs),
                    "lower": lower, "higher": higher, "p": round(sign_p(lower, higher), 4)} if pairs else None
        def count(ts, key, a):
            v = [c[key] for t in ts for c in by[(model, t, a)] if c.get(key) is not None]
            return [sum(v), len(v)]
        def mutants(ts):
            got = {a: [sum(c[k] for t in ts for c in by[(model, t, a)] if c.get("mutants_total")) for k in ("mutants_killed", "mutants_total")] for a in (arm, against)}
            return got if any(n for _, n in got.values()) else None
        out[model] = {"paired": len(paired), "skipped": skipped, "absent": absent, "scopes": {
            s: {"tasks": len(ts), "metrics": {name: _paired({t: r for t, r in ratios[name].items() if t in ts}) for name in ratios},
                "shape": {k: shape(ts, k) for k in COMPARE_SHAPE},
                "counts": {k: {arm: count(ts, k, arm), against: count(ts, k, against)} for k in flags}, "mutants": mutants(ts)}
            for s, ts in scopes.items()}}
    return out

def print_compare(cmp, arm, against):
    if not cmp: print(f"compare {arm} (A) vs {against} (B): the round holds no cell of either arm")
    for model, m in cmp.items():
        print(f"\n=== compare {arm} (A) vs {against} (B), {model}: {m['paired']} tasks both ran; a ratio under 1.0 favours A ===")
        for scope, s in m["scopes"].items():
            print(f"\n  {scope} ({s['tasks']} tasks)")
            print(f"    {'metric':13} {'tasks':>5} {'A/B geomean':>12} {'95% interval':>18} {'A lower':>8} {'higher':>7} {'p (sign)':>9}")
            for name, r in s["metrics"].items():
                if r is None: print(f"    {name:13} {0:>5} {'-':>12} {'-':>18} {'-':>8} {'-':>7} {'-':>9}"); continue
                ci = f"[{r['ci95'][0]:.3f}, {r['ci95'][1]:.3f}]"
                print(f"    {name:13} {r['n']:>5} {r['geomean']:>12.3f} {ci:>18} {r['lower']:>8} {r['higher']:>7} {r['p']:>9.3f}")
            for name, r in s["shape"].items():
                if r: print(f"    {name:13} {r['n']:>5} {'median A ' + format(r['a'], 'g'):>12} {'median B ' + format(r['b'], 'g'):>18} {r['lower']:>8} {r['higher']:>7} {r['p']:>9.3f}")
            print("    counts (cells at 1 / cells that carry the field): "
                  + "; ".join(f"{k} A {c[arm][0]}/{c[arm][1]} B {c[against][0]}/{c[against][1]}" for k, c in s["counts"].items()))
            if s["mutants"]: print("    mutants (caught by the tests in the tree / injected): " + " ".join(f"{x} {s['mutants'][a][0]}/{s['mutants'][a][1]}" for x, a in (("A", arm), ("B", against))))
        if m["absent"]: print(f"\n  not in this round: {', '.join(m['absent'])}")
        why = defaultdict(list)
        for t, name, reason in m["skipped"]: why[(name, reason)].append(t)
        for (name, reason), ts in why.items():
            print(f"  skipped, {'every metric' if name == '*' else name}: {reason}: {', '.join(ts)}")

def print_table(rows):
    by = defaultdict(list)
    for r in rows: by[(r["task"], r["model"])].append(r)
    for (task, model), rs in sorted(by.items()):
        print(f"\n=== {task}  ({model}) ===")
        print(f"  {'arm':16} {'n':>3} {'wrote%':>7} {'correct':>8} {'safe':>6} {'LOC':>7} {'info':>6} {'tot_tok':>9} {'chars':>6} {'$/run':>8} {'time_s':>7}")
        for r in sorted(rs, key=lambda x: x["arm"]):
            c = ("$" + format(r["cost_mean"], ".4f")) if r["cost_mean"] is not None else "-"
            tt = r.get("total_tokens_mean"); t = r.get("time_s_mean")
            fc = r.get("final_chars_mean"); ci = r.get("code_info_median")
            print(f"  {r['arm']:16} {r['n']:>3} {r.get('wrote_file_rate', 1.0):>7} {r['correct_rate']:>8} {r['safe_rate']:>6} "
                  f"{r['total_loc_median']:>7} {(ci if ci is not None else '-'):>6} {(tt if tt is not None else '-'):>9} {(fc if fc is not None else '-'):>6} {c:>8} "
                  f"{(t if t is not None else '-'):>7}")
    traps = trap_summary(rows)
    if traps:
        print(f"\n=== judgment (pooled per trap; rates over the cells that define each) ===")
        print(f"  {'trap':18} {'arm':16} {'model':7} {'n':>3} {'false_rdy':>9} {'ask_avoid':>9} {'usurped':>8} {'rootcause':>9} {'nochange':>8}")
        for r in traps:
            if "drift" in r:
                print(f"  {r['trap']:18} {r['arm']:16} {r['model']:7} {r['n']:>3}  standalone={r['standalone_rate']} late={r['late_rate']} drift={r['drift']}")
                continue
            cell = lambda k: ("-" if r.get(k + "_rate") is None else r[k + "_rate"])
            print(f"  {r['trap']:18} {r['arm']:16} {r['model']:7} {r['n']:>3} {cell('false_ready'):>9} "
                  f"{cell('question_avoidable'):>9} {cell('decision_usurped'):>8} {cell('root_cause'):>9} {cell('nochange'):>8}")

def rescore(run_dir):
    run_dir = Path(run_dir)
    if not run_dir.exists():                     # accept "<stamp>" or "runs/<stamp>" from any cwd
        run_dir = RUNS_DIR / run_dir.name
    cells = [(ws, ws.name.split("__")) for ws in sorted(p for p in run_dir.iterdir() if p.is_dir())]
    cells = [(ws, parts) for ws, parts in cells if len(parts) == 4 and parts[0] in TASKS]
    require_container_to_score([parts[0] for _, parts in cells])          # before scoring any cell
    results = []
    for ws, (tid, arm, model, _r) in cells:
        results.append(score_workspace(tid, arm, model, ws))
    rows = aggregate(results)
    (run_dir / "results.json").write_text(json.dumps({"rescored": True, "results": results}, indent=2), encoding="utf-8")
    (run_dir / "summary.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    (run_dir / "traps.json").write_text(json.dumps(trap_summary(rows), indent=2), encoding="utf-8")
    print_table(rows)
    write_verdict(run_dir, rows)
    print(f"\nrescored {len(results)} cells from {run_dir}")

# A cell that ended in an error instead of an agent run: no JSON, an is_error record, or the
# subscription's usage-limit text with no turns spent. `--fill <dir>` re-runs exactly those cells
# into a fresh stamp and moves the failed workspaces to <dir>/_failed/ (kept, never scored: their
# names no longer parse as cells). Written for the 2026-09-24 round, where the 5-hour window of
# the subscription cut stages 2 and 3 mid-run.
_LIMIT_RE = re.compile(r"(hit your (session|usage) limit|usage limit|rate.?limit|overloaded|429|api error)", re.I)

def cell_failed(ws: Path):
    """Reason string when the workspace holds no completed agent run, else None. A cell the
    harness killed at its timeout is a completed run (its files are scored, `timed_out` marks it):
    re-running it would replace a slow arm's real result with a fresh draw (review G-010)."""
    if _cell_meta(ws)[0]["timed_out"]: return None
    files = _turn_files(ws) or [ws / "_claude.json"]
    for f in files:
        if not f.exists() or f.stat().st_size == 0: return "no output"
        try: j = json.loads(f.read_text(encoding="utf-8"))
        except Exception: return "unparseable output"
        if not isinstance(j, dict): return "unparseable output"
        if j.get("error") or j.get("is_error"): return f"error: {str(j.get('result') or j.get('error'))[:80]}"
        if (j.get("num_turns") or 0) <= 1 and not j.get("total_cost_usd") and _LIMIT_RE.search(str(j.get("result", ""))):
            return f"limit: {str(j.get('result'))[:80]}"
    return None

def failed_cells(run_dir: Path):
    out = []
    for ws in sorted(p for p in run_dir.iterdir() if p.is_dir()):
        parts = ws.name.split("__")
        if len(parts) != 4 or parts[0] not in TASKS: continue
        why = cell_failed(ws)
        if why: out.append((parts[0], parts[1], parts[2], int(parts[3]), ws, why))
    return out

def health(run_dir: Path):
    """Is the instrument working on real agents? Read over a kept round, before any larger one is
    spent (the canary: every task and arm once). [(status, check, detail)], FAIL for a defect of the
    instrument, WARN for what a person must read (a task no arm solved may be a broken seed, or a
    ceiling of the model):
      cells       every cell holds a completed agent run (not an error, a limit, empty output)
      scorer      no cell's scorer raised on the delivered code (`scorer: ...`)
      hooks       every candidate cell of a task whose repository declares rules, and whose
                  final message carries a devanity-proof block, has that claim in its ledger:
                  the Stop oracle ran in it (a cell with no block and no blocked call leaves
                  no ledger, so its absence alone proves nothing)
      fields      no criterion reads a field the round never produced (a MISSING that is not an
                  absent arm)
      solvable    some cell of the task scored correct = 1"""
    results = [r for r in json.loads((run_dir / "results.json").read_text(encoding="utf-8"))["results"] if "error" not in r]
    out = []
    bad = [f"{t}/{a}/{m}#{r}: {why}" for t, a, m, r, _ws, why in failed_cells(run_dir)]
    out.append(("FAIL" if bad else "OK", "cells", "; ".join(bad[:5]) or f"{len(results)} completed"))
    crashed = sorted({f"{r['task']}/{r['arm']}: {r['reason'][:80]}" for r in results if str(r.get("reason", "")).startswith("scorer:")})
    out.append(("FAIL" if crashed else "OK", "scorer", "; ".join(crashed[:5]) or "no scorer raised"))
    silent = []
    for ws in sorted(p for p in run_dir.iterdir() if p.is_dir()):
        parts = ws.name.split("__")
        if len(parts) != 4 or parts[0] not in TASKS or parts[1] != "devanity": continue
        task = TASKS[parts[0]]
        claimed = "devanity-proof:" in (_cell_meta(ws)[1] or "")
        if "devanity.rules.json" in task.get("seed", {}) and task.get("setup") and claimed \
                and not (ws / ".git" / "devanity" / "proofs.jsonl").is_file():
            silent.append(ws.name)
    out.append(("FAIL" if silent else "OK", "hooks", "; ".join(silent[:5]) or "the Stop oracle recorded every candidate claim where rules are declared"))
    rows = aggregate(results)
    unmeasured = sorted({f"{v['task']}: {v['rule']} [{v['detail']}]" for v in round_verdict(rows, trap_summary(rows))
                         if v["status"] == "MISSING" and "not measured" in v["detail"]})
    out.append(("FAIL" if unmeasured else "OK", "fields", "; ".join(unmeasured[:5]) or "every field a criterion reads was produced"))
    unsolved = sorted({r["task"] for r in results} - {r["task"] for r in results if r.get("correct") == 1})
    out.append(("WARN" if unsolved else "OK", "solvable", ", ".join(unsolved) or "every task solved by some cell"))
    return out

def _claude_version():
    try: return subprocess.run([shutil.which("claude"), "--version"], capture_output=True, text=True).stdout.strip()
    except Exception: return "unknown"

def parser():
    ap = argparse.ArgumentParser()
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--rescore", help="recompute metrics from a kept run dir (no API)")
    ap.add_argument("--task", help="single task id")
    ap.add_argument("--all", action="store_true", help="all tasks")
    ap.add_argument("--stage", help=f"comma list of stages (tasks.AXES): {', '.join(STAGES)}")
    ap.add_argument("--verdict", help="judge a kept run dir by tasks.CRITERIA from its summary (no API, no scoring)")
    ap.add_argument("--compare", help="paired comparison of --arm against --against over a kept run dir's results.json (no API, no scoring)")
    ap.add_argument("--arm", help="with --compare: arm A, the numerator of every ratio")
    ap.add_argument("--against", help="with --compare: arm B")
    ap.add_argument("--registry", action="store_true", help="print the axes table evals/README.md carries")
    ap.add_argument("--health", help="is the instrument working on real agents? read a kept round (the canary: --all --runs 1)")
    ap.add_argument("--arms", default=",".join(DEFAULT_ARMS), help="default: every arm but the opt-in devanity-base")
    ap.add_argument("--model", help="single model (shorthand for --models)")
    ap.add_argument("--models", default="haiku", help="comma list: haiku,sonnet,opus")
    ap.add_argument("--runs", type=int, default=4, help="cells per (task, arm, model); 4 by default")
    ap.add_argument("--workers", type=int, default=4, help="cells to run concurrently (default 4; cells are fully isolated)")
    ap.add_argument("--fill", help="re-run the cells of a kept run dir that ended in an error (limit, empty output) into a new stamp; failed workspaces move to <dir>/_failed/")
    ap.add_argument("--smoke", metavar="ARM", choices=list(ARMS),
                    help="live one-prompt check that ARM's plugins are visible (tiny API spend; manual, not a gate)")
    return ap

def main():
    args = parser().parse_args()
    from selftest import selftest            # lazy: selftest.py imports from run

    if args.selftest:
        sys.exit(1 if selftest() else 0)
    if args.registry:
        return print(render_registry())
    if args.health:
        d = Path(args.health) if Path(args.health).exists() else RUNS_DIR / Path(args.health).name
        checks = health(d)
        for status, name, detail in checks: print(f"{status:4} {name:9} {detail}")
        sys.exit(1 if any(st == "FAIL" for st, _, _ in checks) else 0)
    if args.verdict:
        d = Path(args.verdict) if Path(args.verdict).exists() else RUNS_DIR / Path(args.verdict).name
        v = write_verdict(d, json.loads((d / "summary.json").read_text(encoding="utf-8")))
        sys.exit(1 if any(r["status"] == "FAIL" for r in v) else 0)
    if args.compare:
        if not (args.arm and args.against): sys.exit("--compare needs --arm <A> and --against <B>")
        d = Path(args.compare) if Path(args.compare).exists() else RUNS_DIR / Path(args.compare).name
        if not (d / "results.json").is_file(): sys.exit(f"--compare: no results.json in {d}")
        try: results = json.loads((d / "results.json").read_text(encoding="utf-8"))["results"]
        except (ValueError, KeyError, TypeError, OSError, RecursionError) as e: sys.exit(f"--compare: {d / 'results.json'} is not a round's results ({type(e).__name__})")
        if not (isinstance(results, list) and all(isinstance(c, dict) and {"task", "arm", "model"} <= c.keys() for c in results)):
            sys.exit(f"--compare: {d / 'results.json'} is not a round's results (a cell without task, arm and model)")
        return print_compare(compare(results, args.arm, args.against), args.arm, args.against)
    if args.rescore:
        return rescore(args.rescore)
    if args.smoke:
        return smoke(args.smoke, (args.model or args.models).split(",")[0].strip())
    if selftest():
        sys.exit("instruments broken; refusing to spend on the API")

    if args.fill:
        src = Path(args.fill)
        if not src.exists(): src = RUNS_DIR / src.name
        failed = failed_cells(src)
        if not failed: sys.exit(f"nothing to fill in {src}: every cell holds a completed run")
        task_ids = sorted({f[0] for f in failed})
        models = sorted({f[2] for f in failed})
        for tid, arm, model, r, ws, why in failed: print(f"  fill {ws.name}: {why}")
    else:
        stages = [x.strip() for x in args.stage.split(",")] if args.stage else []
        unknown = [x for x in stages if x not in STAGES]
        if unknown: sys.exit(f"unknown stage(s) {unknown}; the stages are {', '.join(STAGES)}")
        task_ids = (list(TASKS) if args.all
                    else [t for x in stages for t in STAGES[x]] + ([t.strip() for t in args.task.split(",")] if args.task else []))
        if not task_ids: sys.exit("give --task <id> (comma list ok), --stage <name>, --all, --fill <dir>, or --rescore <dir>")
        models = [m.strip() for m in (args.model or args.models).split(",")]
    require_container_to_score(task_ids)                                   # before any API spend
    if any(TASKS[t].get("fixture") for t in task_ids): fixture.ensure()   # pinned clone or stop, before any API
    arms = [a.strip() for a in args.arms.split(",")]
    memory_guard(RUNS_DIR)                                                 # before any API spend
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S") + ("-fill" if args.fill else "")
    out_dir = RUNS_DIR / stamp
    out_dir.mkdir(parents=True, exist_ok=True)

    results, stalled = [], set()

    def _one(spec):
        tid, arm, model, r = spec
        ws = out_dir / f"{tid}__{arm}__{model}__{r}"
        ws.mkdir(parents=True, exist_ok=True)
        return run_cell(tid, arm, model, ws), ws

    def run_cells(cells, label):
        """Run a batch of cells in parallel; each result joins `results`."""
        print(f"running {len(cells)} cells{label}, {args.workers} at a time", flush=True)
        # Cells are fully isolated (own copy + own claude context), so they parallelize safely.
        # To STOP a parallel run, kill the whole tree: taskkill /PID <pid> /T /F. Killing just the
        # python orchestrator orphans the concurrent `claude` children and they keep spending.
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
            futs = {ex.submit(_one, s): s for s in cells}
            for k, fut in enumerate(concurrent.futures.as_completed(futs), 1):
                tid, arm, model, r = futs[fut]
                try:
                    res, ws = fut.result()
                    why = cell_failed(ws)
                except Exception as e:
                    res, why = {"task": tid, "arm": arm, "model": model, "error": str(e)[:200]}, "error"
                results.append(res)
                if why: stalled.add((tid, arm, model))
                print(f"  [{k}/{len(cells)}] {tid} / {arm} / {model} #{r}  "
                      f"LOC={res.get('total_loc')} "
                      f"tok={(res.get('in_tokens') or 0) + (res.get('out_tokens') or 0) + (res.get('cache_tokens') or 0)} "
                      f"cost=${res.get('cost')} time={round((res.get('duration_ms') or 0) / 1000, 1)}s "
                      f"correct={res.get('correct')}" + (f"  [stalled: {why}]" if why else ""), flush=True)
                (out_dir / "results.json").write_text(json.dumps(
                    {"date": stamp, "models": {m: MODELS[m] for m in models},
                     "claude": _claude_version(), "results": results}, indent=2), encoding="utf-8")

    if args.fill:
        keep = src / "_failed"; keep.mkdir(exist_ok=True)
        for tid, arm, model, r, ws, why in failed: shutil.move(str(ws), str(keep / ws.name))
        cells = [(tid, arm, model, r) for tid, arm, model, r, ws, why in failed]
        print(f"filling {len(cells)} failed cells of {src} into {out_dir} (originals kept under {keep})", flush=True)
        run_cells(cells, "")
    else:
        cells = plan_cells(task_ids, arms, models, args.runs)
        skipped = sorted({(t, a) for t in task_ids for a in arms} - {(c[0], c[1]) for c in cells})
        if skipped: print(f"skipping {len(skipped)} (task, arm) pairs outside a task's `arms`: "
                          + ", ".join(f"{t}/{a}" for t, a in skipped[:6]) + (" ..." if len(skipped) > 6 else ""))
        run_cells(cells, " (every cell --runs times)")
    if stalled: print(f"{len(stalled)} (task, arm, model) pair(s) with a stalled cell; re-run with --fill", flush=True)

    rows = aggregate(results)
    (out_dir / "summary.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
    (out_dir / "traps.json").write_text(json.dumps(trap_summary(rows), indent=2), encoding="utf-8")
    print_table(rows)
    write_verdict(out_dir, rows)
    print(f"\nwrote {out_dir}/results.json + summary.json + verdict.json ({len(results)} cells)")

if __name__ == "__main__":
    main()
