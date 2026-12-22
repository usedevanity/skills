#!/usr/bin/env python3
"""Generate the harness-local plugins (evals/harness/plugins/, gitignored).

  python3 evals/harness/build_plugins.py           # devanity from the working tree
  python3 evals/harness/build_plugins.py --fetch   # also the competitors at their pins
  python3 evals/harness/build_plugins.py --base [<ref>]   # also devanity-base: plugin/ as committed at <ref>

`devanity` is the candidate: the working tree's plugin/, the installable unit the marketplace ships,
copied whole, so the arm measures exactly what a user installs. Layout follows Claude Code's plugin
contract: .claude-plugin/plugin.json at the root, skills/<name>/SKILL.md with its reference/ and
modes/, and agents/*.md so the worker/verifier subagents the skills delegate to exist.

`devanity-base` is the same unit at a git revision (default origin/main; DEVANITY_HARNESS_BASE_REF or
`--base <ref>` names another), so a round pairs the candidate against the kernel before the change.
"""
import os, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UNIT = ROOT / "plugin"                                   # the installable unit (marketplace source)
PLUGINS = Path(__file__).resolve().parent / "plugins"
IGNORE = shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store")

# The competitor plugins at pinned commits. ponytail at the commit its vendored benchmark comes from
# (evals/vendor/MANIFEST.json); superpowers at the commit the official marketplace pins
# (claude-plugins-official@fbe07fb6).
COMPETITORS = {
    "ponytail":    ("https://github.com/DietrichGebert/ponytail", "c01848810e995f356b91dfcf5d1d24fa8c5dda67"),
    "superpowers": ("https://github.com/obra/superpowers", "5bf4e78011075bcfc0dc295f0724994cd123ee71"),
}

def build_candidate():
    """The working tree's plugin/, copied whole: what the marketplace installs is what the arm runs."""
    if not (UNIT / "skills" / "devanity" / "SKILL.md").exists():
        sys.exit("plugin/skills/devanity/SKILL.md not present, nothing built")
    out = PLUGINS / "devanity"
    if out.exists(): shutil.rmtree(out)
    shutil.copytree(UNIT, out, ignore=IGNORE)
    return out

BASE_REF = "origin/main"                                 # the kernel before the change under test

def build_base(ref, repo=ROOT, plugins=PLUGINS):
    """plugin/ as committed at `ref`, from `git archive`, never the working tree. The older build
    goes first, so a ref that fails leaves no base a round could run by mistake."""
    out = plugins / "devanity-base"
    if out.exists(): shutil.rmtree(out)
    sha = subprocess.run(["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], cwd=repo, capture_output=True, text=True).stdout.strip()
    if not sha: sys.exit(f"devanity-base: {ref} is not a commit here; fetch it, or name another (--base <ref>, DEVANITY_HARNESS_BASE_REF)")
    tar = subprocess.run(["git", "archive", sha, "plugin"], cwd=repo, capture_output=True)
    if tar.returncode: sys.exit(f"devanity-base: {ref} ({sha[:7]}) has no plugin/")
    out.mkdir(parents=True)
    subprocess.run(["tar", "-x", "--strip-components=1", "-C", str(out)], input=tar.stdout, check=True)
    if not (out / ".claude-plugin" / "plugin.json").is_file(): sys.exit(f"devanity-base: {ref} ({sha[:7]}): no plugin/.claude-plugin/plugin.json")
    return out, sha

def _git(*args, cwd=None):
    subprocess.run(["git", *args], cwd=cwd, check=True, stdout=subprocess.DEVNULL)

def fetch_competitors():
    """Each competitor plugin as a plain tree at its pin under plugins/<name>, where run.py resolves it."""
    for name, (url, sha) in COMPETITORS.items():
        repo = PLUGINS / "_src" / name
        if not (repo / ".git").is_dir():
            repo.mkdir(parents=True, exist_ok=True)
            _git("init", "-q", cwd=repo); _git("remote", "add", "origin", url, cwd=repo)
        if subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], cwd=repo, capture_output=True).returncode:
            _git("fetch", "-q", "--filter=blob:none", "origin", cwd=repo)
        out = PLUGINS / name
        if out.exists(): shutil.rmtree(out)
        out.mkdir(parents=True)
        tar = subprocess.run(["git", "archive", sha], cwd=repo, check=True, capture_output=True).stdout
        subprocess.run(["tar", "-x", "-C", str(out)], input=tar, check=True)
        if not (out / ".claude-plugin" / "plugin.json").is_file(): sys.exit(f"{name}@{sha[:7]}: no .claude-plugin/plugin.json")
        print(f"built {out} from {name}@{sha[:7]}")

def main():
    out = build_candidate()
    print(f"built {out} from the working tree ({sum(1 for p in out.rglob('*') if p.is_file())} files)")
    args = sys.argv[1:]
    if "--fetch" in args: fetch_competitors()
    if "--base" in args:
        ref = next((a for a in args[args.index("--base") + 1:][:1] if not a.startswith("--")), None)
        ref = ref or os.environ.get("DEVANITY_HARNESS_BASE_REF") or BASE_REF
        out, sha = build_base(ref)
        print(f"built {out} from plugin/ at {ref} ({sha[:7]})")

if __name__ == "__main__":
    main()
