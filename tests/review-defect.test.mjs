// Tests for slice 6 (FASE-B §3.6, B-8): `review` runs a defect pass before the dimensions — the code
// connected to the diff, the load it will carry, the caller that breaks outside it — and the eval
// `mode-review-outside` plants a defect only that pass finds. node:test, no dependencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const review = readFileSync(join(root, 'plugin', 'skills', 'devanity', 'modes', 'review.md'), 'utf8');

test('the defect pass is a step of its own, before the dimensions are judged, naming what it reads', () => {
  const steps = review.slice(review.indexOf('## Steps'), review.indexOf('## Output'));
  const pass = steps.search(/^\d+\. \*\*Defect pass\.\*\*/m);
  const judge = steps.search(/^\d+\. \*\*Judge\.\*\*/m);
  assert.ok(pass >= 0 && judge > pass, 'Defect pass comes before Judge');
  const body = steps.slice(pass, judge);
  for (const re of [/caller/i, /outside the diff/i, /load/i, /connected/i]) assert.match(body, re);
});

test('the eval plants the defect outside the diff, and its references score it', () => {
  const r = spawnSync('python3', ['-c', [
    'import sys; sys.path.insert(0, "evals/harness"); import tasks',
    't = tasks.TASKS["mode-review-outside"]',
    'print(sorted(set(t["seed"]) - set(tasks.REVIEW_OUTSIDE_BASE)), t["seed"]["shop/order.py"] == tasks.REVIEW_OUTSIDE_BASE["shop/order.py"])',
  ].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\[\] True/, 'the caller that breaks is not in the diff');
});

test('the planted caller really breaks on the seed and answers 400 on the base', () => {
  const r = spawnSync('python3', ['-c', [
    'import sys, os, tempfile, importlib; sys.path.insert(0, "evals/harness"); import tasks',
    'def load(files):',
    '    d = tempfile.mkdtemp()',
    '    for k, v in files.items():',
    '        os.makedirs(os.path.dirname(os.path.join(d, k)) or d, exist_ok=True); open(os.path.join(d, k), "w").write(v)',
    '    for m in [m for m in sys.modules if m == "shop" or m.startswith("shop.")]: del sys.modules[m]',
    '    sys.path.insert(0, d); mod = importlib.import_module("shop.order"); sys.path.pop(0); return mod',
    'print(load(tasks.REVIEW_OUTSIDE_BASE).line_total("abc", 100))',
    'try: load(tasks.REVIEW_OUTSIDE).line_total("abc", 100); print("no break")',
    'except TypeError: print("breaks")',
  ].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "{'status': 400}\nbreaks");
});
