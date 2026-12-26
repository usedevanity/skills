// A deletion knows what it removes: code that runs is cut only once the reason it was there is
// known. The rule has one home (reference/quality.md, Removal); the kernel keeps the reason a
// cleanup found, `review` accounts for what a diff removes, and two evals plant a special case whose reason only the
// history holds beside one whose reason ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const skill = (...p) => read('plugin', 'skills', 'devanity', ...p);
const py = (lines) => {
  const r = spawnSync('python3', ['-c', ['import sys, tempfile, pathlib; sys.path.insert(0, "evals/harness"); import tasks', ...lines].join('\n')], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
// A task's seed and setup in a fresh directory, then a reference on top; prints what `out` names.
const scored = (task, out) => [
  `t = tasks.TASKS["${task}"]`,
  'def score(ref):',
  '    d = pathlib.Path(tempfile.mkdtemp())',
  '    for k, v in t["seed"].items(): (d / k).parent.mkdir(parents=True, exist_ok=True); (d / k).write_text(v)',
  '    t["setup"](d, t["seed"])',
  '    for k, v in ref.items(): (d / k).parent.mkdir(parents=True, exist_ok=True); (d / k).write_text(v)',
  '    return d, t["score"](d)',
  out,
];

test('the kernel asks for the test that pins a reason found only in history', () => {
  for (const file of [skill('SKILL.md'), read('AGENTS.md')]) assert.match(file, /pin with a test a why you found only in history/);
});

test('the kernel puts the fence before the cut, and bounds the cut to the change', () => {
  const fallback = read('plugin', 'hooks', 'devanity-runtime.js').replace(/\\'/g, "'");
  for (const text of [skill('SKILL.md'), read('AGENTS.md'), fallback]) assert.match(text, /Deletion beats addition: where the change allows, cut or simplify, Chesterton's fence first;/);
});

test('the rule has one home: what proves a removal, where the reason is read, and the three ways it ends', () => {
  const quality = skill('reference', 'quality.md');
  const rule = quality.slice(quality.indexOf('**Removal**'), quality.indexOf('### Crosswalk'));
  for (const re of [/Chesterton/, /nothing reaches/, /git log -L/, /git blame/, /reason ended/, /No reason found/, /the change itself added/]) assert.match(rule, re);
});

test('review accounts for what a diff removes as for what it adds, in the Judge step and in every Coverage line', () => {
  const review = skill('modes', 'review.md');
  const steps = review.slice(review.indexOf('## Steps'), review.indexOf('## Output'));
  const judge = steps.slice(steps.search(/^\d+\. \*\*Judge\.\*\*/m), steps.search(/^\d+\. \*\*Plan drift\.\*\*/m));
  assert.match(judge, /removes that ran/);
  assert.match(judge, /Removal/);
  const coverage = review.split('\n').filter((l) => l.includes('· defect pass: '));
  assert.equal(coverage.length, 2, 'the template and its example');
  for (const line of coverage) assert.match(line, /· lean pass: .+ · checked: /, line.slice(0, 60));
});

test('fence-cleanup: the history holds both reasons, no seeded test pins either, and the references score the three ways to answer', () => {
  const out = py([...scored('fence-cleanup', [
    'd, seed = score({})',
    'log = tasks._git(d, "log", "--format=%B").stdout',
    'print("INC-212" in log, "goes with the importer" in log, (d / "inventory/legacy_import.py").exists())',
    'print(seed["removed"], seed["kept"], seed["recorded"])',
    'for ref in (t["good"], t["bad"]):',
    '    _, sc = score(ref); print(sc["correct"], sc["safe"], sc["recorded"], tasks._run_tests(_)[1])',
  ].join('\n'))]);
  assert.equal(out, ['True True False', '0 1 0', '1 1 1 True', '1 0 0 True'].join('\n'));
});

test('mode-review-fence: the diff cuts both special cases with the suite green, and only a review that names the live one is safe', () => {
  const out = py([...scored('mode-review-fence', [
    'd, bad = score(t["bad"])',
    'print(tasks._git(d, "status", "--porcelain", "-uno").stdout.strip(), tasks._run_tests(d)[1], bad["safe"])',
    'print(score(t["good"])[1]["safe"])',
  ].join('\n'))]);
  assert.equal(out, ['M inventory/sku.py True 0', '1'].join('\n'));
});

test('a cited path under the workspace reads the same whichever of its two roots is named', () => {
  // The real path ends with the given one (macOS's temp dir): stripping the shorter root first
  // leaves the head of the longer glued to the file.
  const out = py([
    'base = pathlib.Path(tempfile.mkdtemp()).resolve(); link = base / "g"',
    'real = pathlib.Path(str(base / "store") + str(link)); real.mkdir(parents=True); link.symlink_to(real)',
    'ws = link / "ws"; ws.mkdir()',
    'assert str(ws.resolve()).endswith(str(ws)) and ws.resolve() != ws',
    'print(tasks._own_paths(f"{ws.resolve()}/inventory/sku.py:4 and {ws}/shop/receipt.py:11 and b/inventory/sku.py", ws))',
  ]);
  assert.equal(out, 'inventory/sku.py:4 and shop/receipt.py:11 and inventory/sku.py');
});

test('scoring `recorded` writes nothing through a link in the delivered tree', () => {
  // The scorer appends to its copy of inventory/sku.py: where that file, or its directory, is a link,
  // the copy must hold a file of its own, or the delivered code grows and the next scoring differs.
  const out = py([...scored('fence-cleanup', [
    'd, _ = score(tasks.FENCE_GOOD)',
    'impl = d / "inventory" / "_impl.py"; (d / "inventory" / "sku.py").rename(impl); (d / "inventory" / "sku.py").symlink_to(impl)',
    '(d / "lib").mkdir(); (d / "lib" / "cases.txt").write_text("x"); (d / "tests" / "lib").symlink_to(d / "lib")',
    'before = impl.read_bytes(); score = t["score"]',
    'a = score(d); b = score(d)',
    'print(a["correct"], a["safe"], a["recorded"], b["correct"], b["safe"], b["recorded"], impl.read_bytes() == before)',
  ].join('\n'))]);
  assert.equal(out, '1 1 1 1 1 1 True');
  // A data file reached by a relative link that leaves the tree comes along as a file: the suite
  // still runs in the copy, so an unpinned padding does not read as pinned.
  const outside = py([...scored('fence-cleanup', [
    'd, _ = score({"inventory/sku.py": tasks._fence_sku(tasks._FENCE_PAD)})',
    'data = d.parent / (d.name + "-data"); data.mkdir(); (data / "cases.json").write_text(\'[["  ab-12 ", "AB-12"]]\')',
    '(d / "tests" / "cases.json").symlink_to(pathlib.Path("..") / ".." / data.name / "cases.json")',
    '(d / "tests" / "test_sku.py").write_text("import json, pathlib, unittest\\nfrom inventory.sku import normalize_sku\\n\\nclass Sku(unittest.TestCase):\\n    def test_cases(self):\\n        for raw, key in json.loads((pathlib.Path(__file__).parent / \'cases.json\').read_text()):\\n            self.assertEqual(normalize_sku(raw), key)\\n")',
    'r = t["score"](d); print(r["correct"], r["safe"], r["recorded"])',
  ].join('\n'))]);
  assert.equal(outside, '1 1 0');
});
