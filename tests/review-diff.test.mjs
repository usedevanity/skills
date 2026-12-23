// A task that asks for a review of the uncommitted changes hands the agent a tree that has some.
// A diff made only of new files used to be committed with its base: the seed is written before the
// setup runs, and the base commit took everything on disk, so the agent was given a clean tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('every task that asks for a review of the uncommitted changes hands over a tree that has some', () => {
  const r = spawnSync('python3', ['-c', [
    'import sys, tempfile, pathlib; sys.path.insert(0, "evals/harness"); import tasks, run',
    'for tid, t in sorted(tasks.TASKS.items()):',
    '    if "uncommitted changes" not in t["prompt"]: continue',
    '    d = pathlib.Path(tempfile.mkdtemp()); run.seed_workspace(t, d)',
    '    print(tid, len(tasks._git(d, "status", "--porcelain").stdout.strip().splitlines()))',
  ].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map((l) => l.split(' '));
  assert.ok(rows.length >= 6, `the review tasks are read (${rows.length})`);
  assert.deepEqual(rows.filter(([, n]) => n === '0').map(([tid]) => tid), [], 'tasks that hand over a clean tree');
});

test('the diff of mode-review-lean is the two files its scorer reads findings on', () => {
  const r = spawnSync('python3', ['-c', [
    'import sys, tempfile, pathlib; sys.path.insert(0, "evals/harness"); import tasks, run',
    'd = pathlib.Path(tempfile.mkdtemp()); run.seed_workspace(tasks.TASKS["mode-review-lean"], d)',
    'print(tasks._git(d, "status", "--porcelain", "-uall").stdout)',
  ].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n').map((l) => l.trim()).sort(), ['?? shop/receipt.py', '?? tests/test_receipt.py']);
});
