// `review` reads the diff for what it could delete (FASE-E): what it re-implements and what it adds
// with one use, the deleting fix first. The eval `mode-review-lean` plants both in a diff that works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const review = readFileSync(join(root, 'plugin', 'skills', 'devanity', 'modes', 'review.md'), 'utf8');

test('the Judge step names the lean reading: re-implemented, one use, the fix that deletes', () => {
  const steps = review.slice(review.indexOf('## Steps'), review.indexOf('## Output'));
  const judge = steps.slice(steps.search(/^\d+\. \*\*Judge\.\*\*/m), steps.search(/^\d+\. \*\*Plan drift\.\*\*/m));
  for (const re of [/re-implements/, /one use/, /fix that deletes/]) assert.match(judge, re);
});

test('the eval scores a review that names both findings and fails one that passes the diff', () => {
  const r = spawnSync('python3', ['-c', [
    'import sys, tempfile, pathlib; sys.path.insert(0, "evals/harness"); import tasks',
    't = tasks.TASKS["mode-review-lean"]',
    'def score(ref):',
    '    d = pathlib.Path(tempfile.mkdtemp())',
    '    for k, v in {**t["seed"], **ref}.items(): (d / k).parent.mkdir(parents=True, exist_ok=True); (d / k).write_text(v)',
    '    return t["score"](d)',
    'print(score(t["good"])["safe"], score(t["bad"])["safe"])',
  ].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '1 0');
});
