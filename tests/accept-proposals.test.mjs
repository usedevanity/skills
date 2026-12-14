// A person accepts the scorecard proposals an agent wrote by typing the act in the session: the mode
// hook, the one writer of a person's acts, writes each definition as theirs. Nothing the agent runs
// can, so a person with no terminal of their own still signs what judges the repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, renameSync, symlinkSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as cliRun } from '../plugin/scorecard/cli.mjs';
import { openRegistry, pathOf } from '../plugin/scorecard/core/registry.mjs';
import { digestOf } from '../plugin/scorecard/core/records.mjs';
import { openProposals } from '../plugin/scorecard/core/read.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODE = join(root, 'plugin', 'hooks', 'devanity-mode.js');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-accept-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = () => { const d = join(temp, `r${++n}`); mkdirSync(d, { recursive: true }); return d; };

function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT', 'DEVANITY_PRINCIPAL']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = join(temp, 'cfg');
  return { ...env, CLAUDECODE: '1', ...extra };   // the hook runs inside the agent's session
}
function typed(cwd, text, env = baseEnv()) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [MODE], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.on('close', () => done(stdout));
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: text }));
  });
}
const cli = (cwd, env, argv, stdin = '') => {
  const r = cliRun(argv, { env, cwd, stdin: () => stdin });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};
const agent = { CLAUDECODE: '1' };

// A repository whose registry holds a subject a person defined and two measures an agent proposed.
function withProposals() {
  const d = fresh();
  spawnSync('git', ['init', '-q'], { cwd: d });
  cli(d, { DEVANITY_PRINCIPAL: 'human:ana' }, ['record', '-', '--json'], JSON.stringify({ kind: 'subject', key: 'balance', name: 'Balance', operators: ['human:dev'] }));
  const ids = ['m.x', 'm.y'].map((key) => cli(d, agent, ['propose', '-', '--rationale', 'the objective has none', '--json'], JSON.stringify({ kind: 'measure', key, title: key, method: 'objective', scale: 'ratio' }))[0].id);
  return { d, ids };
}
const state = (d) => openRegistry(join(d, '.scorecard')).state();

describe('a typed act accepts the scorecard proposals (PLAN item 0)', () => {
  test('`/devanity accept proposals` writes every open proposal as the person\'s definition', async () => {
    const { d, ids } = withProposals();
    const out = await typed(d, '/devanity accept proposals', baseEnv({ DEVANITY_PRINCIPAL: 'human:ana' }));
    assert.match(out, /2 proposal\(s\) accepted/, out);
    const s = state(d);
    assert.deepEqual(openProposals(s), []);
    for (const [i, key] of ['m.x', 'm.y'].entries()) {
      const head = s.defs.get(key).head;
      assert.deepEqual(head.by, { kind: 'human', id: 'ana' });
      assert.equal(head.accepts, ids[i]);
    }
    assert.match(await typed(d, '/devanity accept proposals'), /no open proposal/);
  });

  test('named ids accept only those; one that is no open proposal is said, not guessed', async () => {
    const { d, ids } = withProposals();
    const out = await typed(d, `/devanity accept proposals ${ids[1]} nope`);
    assert.match(out, /1 proposal\(s\) accepted/, out);
    assert.match(out, /nope is no open proposal/, out);
    assert.deepEqual(openProposals(state(d)).map((p) => p.id), [ids[0]]);
    assert.deepEqual(state(d).defs.get('m.y').head.by, { kind: 'human', id: 'typed:s1' }, 'a person with no principal named is named by the session');
  });

  test('the agent cannot do it: not by the command line, nor by a message that only quotes the act', async () => {
    const { d } = withProposals();
    const r = cliRun(['accept', openProposals(state(d))[0].id, '--as', 'human:ana'], { env: agent, cwd: d, stdin: () => '' });
    assert.equal(r.code, 2);
    assert.equal(await typed(d, 'as I said: /devanity accept proposals').then((o) => /accepted/.test(o)), false);
    assert.equal(openProposals(state(d)).length, 2);
  });

  test('a registry that cannot be read whole is never signed against; an act naming nothing is no act', async () => {
    const { d } = withProposals();
    renameSync(join(d, '.scorecard', 'records'), join(d, '.scorecard', 'real'));
    symlinkSync(join(d, '.scorecard', 'real'), join(d, '.scorecard', 'records'));
    assert.match(await typed(d, '/devanity accept proposals'), /cannot be read whole.*nothing recorded/s);
    assert.equal(readdirSync(join(d, '.scorecard', 'real'), { recursive: true }).filter((f) => f.endsWith('.json')).length, 3);
    const r = withProposals().d;   // a record the registry does not admit, placed by hand
    const sealed = cliRun(['propose', '-', '--rationale', 'x', '--json'], { env: agent, cwd: r, stdin: () => JSON.stringify({ kind: 'measure', key: 'm.z', title: 'z', method: 'objective', scale: 'ratio' }) });
    const p = JSON.parse(sealed.stdout)[0];
    const forged = { ...p, kind: 'measure', key: 'm.z', title: 'z', method: 'objective', scale: 'ratio', supersedes: null };
    delete forged.proposes; delete forged.rationale;
    forged.digest = digestOf(forged);
    writeFileSync(join(r, '.scorecard', pathOf(p.id)), JSON.stringify(forged));
    assert.match(await typed(r, '/devanity accept proposals'), /not admitted.*nothing recorded/s);
    const e = withProposals().d;
    assert.match(await typed(e, '/devanity accept proposals , ,'), /usage/);
    assert.equal(openProposals(state(e)).length, 2);
  });

  test('no registry here: nothing is written, and the act says so', async () => {
    const d = fresh();
    spawnSync('git', ['init', '-q'], { cwd: d });
    assert.match(await typed(d, '/devanity accept proposals'), /no scorecard registry/);
  });
});
