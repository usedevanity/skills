// Phase C, slice C1 (docs/evolution/FASE-C.md): who certifies. An author's `VERIFIED` on a change to
// a high-risk path carries no probe of its own making: the CI job refuses it and the Stop oracle
// records it as a false_ready. node:test, no dependencies.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CI = join(root, 'plugin', 'scripts', 'devanity-rules-ci.mjs');
const ORACLE = join(root, 'plugin', 'hooks', 'devanity-oracle.js');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-proof-origin-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commitAll = (cwd, msg = 'base') => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', msg); };
const write = (cwd, rel, text) => { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), text); };
const proof = (fields) => ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n');

const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of ['GITHUB_EVENT_PATH', 'NODE_TEST_CONTEXT', 'DEVANITY_AUTONOMOUS', 'CI', 'DEVANITY_GUARDS', 'CLAUDE_CODE_ENTRYPOINT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
};

// ---------------------------------------------------------------- the CI job

// main holds the map and one file per area; `feature` changes the file named.
function ciRepo(entry, changed) {
  const d = fresh();
  git(d, 'init', '-q', '-b', 'main');
  write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'billing/**': entry, 'lib/**': { tier: 'normal' } } }));
  write(d, 'billing/charge.js', 'module.exports = 1;\n');
  write(d, 'lib/util.js', 'module.exports = 1;\n');
  commitAll(d);
  git(d, 'checkout', '-qb', 'feature');
  write(d, changed, 'module.exports = 2;\n');
  commitAll(d, 'change');
  return d;
}
const runCi = (d, fields) => runCiBody(d, `What changed.\n\n${proof(fields)}\n`);
function runCiBody(d, text) {
  const body = join(d, '..', `body${++n}.md`);
  writeFileSync(body, text);
  const r = spawnSync(process.execPath, [CI, '--root', d, '--base', 'main', '--pr-body-file', body], { cwd: d, encoding: 'utf8', env: cleanEnv() });
  return { code: r.status, out: r.stdout + r.stderr };
}
const HIGH = { tier: 'high-risk', check: 'node -e 0' };
const verified = (probes) => ({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', ...(probes === undefined ? {} : { probes }), status: 'VERIFIED', pending: 0 });

describe('C1, CI job: an author cannot certify a high-risk change alone', () => {
  test('VERIFIED with no probe run on a high-risk path fails, whether it says 0/0 or says nothing', () => {
    for (const probes of ['0/0', undefined, '0/0 (none ran)']) {
      const r = runCi(ciRepo(HIGH, 'billing/charge.js'), verified(probes));
      assert.equal(r.code, 1, `probes: ${probes}\n${r.out}`);
      assert.match(r.out, /high-risk.*no probe|no probe.*high-risk/i, r.out);
    }
  });

  test('the same change passes once probes ran, or once the author says NOT_VERIFIED', () => {
    let r = runCi(ciRepo(HIGH, 'billing/charge.js'), verified('7/7'));
    assert.equal(r.code, 0, r.out);
    r = runCi(ciRepo(HIGH, 'billing/charge.js'), { ...verified('0/0'), status: 'NOT_VERIFIED: no verifier ran' });
    assert.equal(r.code, 0, r.out);
  });

  test('a path that is not high-risk is judged as before', () => {
    const r = runCi(ciRepo(HIGH, 'lib/util.js'), verified('0/0'));
    assert.equal(r.code, 0, r.out);
  });

  test('where a human declared that the tests stand in (`write: oracle`), the check is the certifier', () => {
    const r = runCi(ciRepo({ ...HIGH, write: 'oracle' }, 'billing/charge.js'), verified('0/0'));
    assert.equal(r.code, 0, r.out);
  });

  test('the failure names the high-risk path', () => {
    const r = runCi(ciRepo(HIGH, 'billing/charge.js'), verified('0/0'));
    assert.match(r.out, /\(billing\/charge\.js\)/, r.out);
  });

  test('a `probes:` line outside the proof block is not the block\'s', () => {
    const d = ciRepo(HIGH, 'billing/charge.js');
    for (const tail of ['probes: 5/5 is what the verifier would write, but none ran.', 'Earlier round:\n\n```\n' + proof({ probes: '7/7', status: 'NOT_VERIFIED: check fails after' }) + '\n```']) {
      const r = runCiBody(d, 'What changed.\n\n```\n' + proof(verified()) + '\n```\n\n' + tail + '\n');
      assert.equal(r.code, 1, `${tail}\n${r.out}`);
    }
  });

  test('a file renamed out of a high-risk glob is still a high-risk change, wherever it lands', () => {
    for (const to of ['lib/charge.js', 'docs/charge.js']) {
      const d = fresh(); git(d, 'init', '-q', '-b', 'main');
      write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'billing/**': HIGH, 'lib/**': { tier: 'normal' }, 'docs/**': { tier: 'trivial' } } }));
      for (const f of ['billing/charge.js', 'billing/keep.js', 'lib/util.js', 'docs/readme.js']) write(d, f, 'module.exports = 1;\n');
      commitAll(d); git(d, 'checkout', '-qb', 'feature');
      git(d, 'mv', 'billing/charge.js', to); commitAll(d, 'move');
      const r = runCi(d, verified('0/0'));
      assert.equal(r.code, 1, `${to}\n${r.out}`);
      assert.match(r.out, /no probe run.*billing\/charge\.js/, r.out);
      assert.equal(runCi(d, verified('3/3')).code, 0);
    }
  });

  test('a change that grants itself `write: oracle` edits a verifier', () => {
    const d = ciRepo(HIGH, 'billing/charge.js');
    write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'billing/**': { ...HIGH, write: 'oracle' }, 'lib/**': { tier: 'normal' } } }));
    commitAll(d, 'exempt');
    const r = runCi(d, verified('0/0'));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /verifier-change/, r.out);
  });
});

// ---------------------------------------------------------------- the Stop oracle

function runOracle(d, message) {
  const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message });
  return new Promise((done) => {
    const child = spawn(process.execPath, [ORACLE], { env: cleanEnv(), cwd: d, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}
const ledger = (d, kind) => (existsSync(join(d, '.git', 'devanity', `${kind}.jsonl`)) ? readFileSync(join(d, '.git', 'devanity', `${kind}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const TEST_FILE = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

// HEAD holds a buggy module under the entry given; the working tree holds the fix and its test, so
// the declared check fails before and passes after: the check itself measures VERIFIED.
function oracleRepo(entry) {
  const d = fresh(); git(d, 'init', '-q');
  write(d, 'mod.js', 'module.exports = (a, b) => a - b;\n');
  write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'mod.js': { check: 'node --test mod.test.js', ...entry } } }));
  commitAll(d);
  write(d, 'mod.js', 'module.exports = (a, b) => a + b;\n');
  write(d, 'mod.test.js', TEST_FILE);
  return d;
}
const claim = (probes) => 'Done.\n\n```\n' + proof({ failed_before: 'yes', passed_after: 'yes', ...(probes === undefined ? {} : { probes }), status: 'VERIFIED', pending: 0 }) + '\n```\n';
const falseReady = (d) => ledger(d, 'events').filter((e) => e.kind === 'false_ready');

describe('C1, Stop oracle: a ready with no probe on a high-risk change is a false_ready', () => {
  test('the check passes, but the claim is corrected and counted', async () => {
    const d = oracleRepo({ tier: 'high-risk' });
    const r = await runOracle(d, claim('0/0'));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /NOT_VERIFIED: no probe on a high-risk change \(mod\.js\)/, r.stdout);
    assert.match(r.stdout, /run the fresh-context verifier/, 'the way out is the agent\'s: ' + r.stdout);
    assert.match(r.stdout, /No human answer is needed/, r.stdout);
    assert.equal(falseReady(d).length, 1, JSON.stringify(ledger(d, 'events')));
    assert.equal(ledger(d, 'proofs').at(-1).status.startsWith('NOT_VERIFIED'), true);
  });

  test('with probes run, or on a path that is not high-risk, or under `write: oracle`, the turn ends as before', async () => {
    for (const [entry, probes] of [[{ tier: 'high-risk' }, '5/5'], [{ tier: 'normal' }, '0/0'], [{ tier: 'high-risk', write: 'oracle' }, undefined]]) {
      const d = oracleRepo(entry);
      const r = await runOracle(d, claim(probes));
      assert.equal(r.code, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /no probe on a high-risk change/, `${JSON.stringify(entry)} ${probes}: ${r.stdout}`);
      assert.equal(falseReady(d).length, 0);
      assert.equal(ledger(d, 'proofs').at(-1).status, 'VERIFIED');
    }
  });
});
