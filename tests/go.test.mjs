// Tests for `/devanity go`, the launch act: one typed word approves the open change's declared
// scope. The approved scope lifts the high-risk block inside it, becomes the write ceiling, and
// dies with the change; a scope glob wider than a high-risk map entry is refused. node:test, no
// dependencies; every hook case spawns the script against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const GUARD = join(hooksDir, 'devanity-guard.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));
const rules = require(join(hooksDir, 'devanity-rules.js'));

const MAP = {
  version: 1,
  paths: {
    'billing/**': { tier: 'high-risk', purpose: 'charges and refunds' },
    'ops/hooks/**': { tier: 'high-risk' },
    'ops/scripts/**': { tier: 'high-risk' },
  },
};

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-go-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
function repo() {
  const d = fresh();
  spawnSync('git', ['init', '-q'], { cwd: d });
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));
  for (const p of ['billing', 'ops/hooks', 'ops/scripts', 'src', 'tests']) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, p === 'tests' ? 'x.test.js' : 'x.py'), 'a\n'); }
  spawnSync('git', ['add', '-A'], { cwd: d });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init'], { cwd: d });
  return d;
}
function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}
function run(script, { input = '', env, cwd, timeoutMs = 20000 } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script], { env: env || baseEnv(), cwd: cwd || temp, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => { clearTimeout(killer); done({ code, stdout, stderr }); });
    child.stdin.on('error', () => {}); child.stdin.write(input); child.stdin.end();
  });
}
const prompt = (cwd, text) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: text });
const edit = (cwd, rel, extra = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name: 'Edit', tool_input: { file_path: join(cwd, rel) }, ...extra });
const say = async (d, text, env) => (await run(MODE, { input: prompt(d, text), cwd: d, env })).stdout;
const tryEdit = (d, rel, extra, env) => run(GUARD, { input: edit(d, rel, extra), cwd: d, env });
const blocked = async (d, rel, extra, env) => { const r = await tryEdit(d, rel, extra, env); assert.equal(r.code, 2, `${rel} should be blocked\n${r.stderr}`); return r.stderr; };
const free = async (d, rel, extra, env) => { const r = await tryEdit(d, rel, extra, env); assert.equal(r.code, 0, `${rel} should be allowed\n${r.stderr}`); };
// A change, as the Stop hook records a `devanity-contract:` block.
const change = (d, scope, id = 'C-1', extra = {}) => ledger.append(d, 'contracts', { id, phase: 'EXECUTE', intent: 'retries', scope, proof: 'npm test', ...extra }, 's1');
const humans = (d) => ledger.decisions(d).filter((x) => x.by === 'human');

describe('go: one typed word approves the declared scope of the open change (P-001)', () => {
  test('a subagent worktree nested in the checkout (.claude/worktrees) writes its approved scope as the checkout does', async () => {
    const m = repo();
    const w = join(m, '.claude', 'worktrees', 'agent-1');
    spawnSync('git', ['worktree', 'add', '-q', '--detach', w], { cwd: m });
    change(w, 'src/**, billing/**');
    // the checkout around it still judges what lies outside the worktree, by its own map
    await blocked(w, '../../../billing/x.py');
    assert.match(await say(w, '/devanity go'), /^DEVANITY GO: change C-1 approved/);
    for (const rel of ['src/x.py', 'billing/x.py']) await free(w, rel);
    await blocked(w, 'ops/scripts/x.py');    await blocked(w, '../../../ops/scripts/x.py');
    await blocked(w, '../../../devanity.rules.json');
  });

  test('three high-risk areas: blocked before `go`, free after it inside the scope, blocked outside it, and over with the change', async () => {
    const d = repo();
    change(d, 'billing/**, ops/hooks/**, src/**');
    for (const rel of ['billing/x.py', 'ops/hooks/x.py']) {
      const msg = await blocked(d, rel);
      assert.ok(msg.includes('/devanity go'), `the block names the act that lifts the whole scope:\n${msg}`);
      assert.ok(msg.includes(`/devanity allow ${rel.replace('x.py', '**')}`), `and still the one for this area alone:\n${msg}`);
    }
    await free(d, 'tests/x.test.js');   // an agent-declared scope alone limits nothing

    const out = await say(d, '/devanity go');
    assert.match(out, /^DEVANITY GO: change C-1 approved, by human\./, out);
    assert.ok(out.includes('24 h'), `the reply says the permission ends 24 h after it was typed (P-005):\n${out}`);
    for (const area of ['billing/**', 'ops/hooks/**']) assert.ok(out.includes(area), out);
    assert.ok(!out.includes('ops/scripts/**'), `an area the scope does not name is not in what was granted:\n${out}`);

    for (const rel of ['billing/x.py', 'ops/hooks/x.py', 'src/x.py', 'src/new/deep.py']) await free(d, rel);
    const other = await blocked(d, 'ops/scripts/x.py');
    assert.ok(other.includes('outside the scope approved for change C-1') && other.includes('/devanity allow'), other);
    assert.ok((await blocked(d, 'tests/x.test.js')).includes('outside the scope approved for change C-1'), 'the approved scope is the write ceiling');

    const amended = await say(d, '/devanity allow ops/scripts/**');
    assert.ok(amended.includes('while change C-1 is open'), 'an amendment is one `allow`');
    assert.ok(amended.includes('24 h'), `and it says the 24 h cap (P-005):\n${amended}`);
    await free(d, 'ops/scripts/x.py');

    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    await blocked(d, 'billing/x.py');
    await blocked(d, 'ops/scripts/x.py');
    await free(d, 'tests/x.test.js');
  });

  test('one record, written by the one writer of by:human: a grant tied to the change, holding the scope as approved', async () => {
    const d = repo();
    change(d, 'billing/**, src/**');
    await say(d, '/devanity go');
    const h = humans(d);
    assert.equal(h.length, 1, JSON.stringify(h));
    assert.deepEqual({ id: h[0].id, status: h[0].status, act: h[0].act, paths: h[0].paths, contract: h[0].contract, standing: h[0].standing },
      { id: 'GRANT-C-1', status: 'decided', act: 'grant', paths: ['billing/**', 'src/**'], contract: 'C-1', standing: undefined });
    assert.ok(ledger.isGrant(h[0]) && ledger.owed(d, rules.globToRegExp).questions.length === 0, 'a grant is never a question');
  });

  test('the scope is frozen when approved: a wider scope declared afterwards grants nothing until a human says `go` again, and that `go` replaces the first', async () => {
    const d = repo();
    change(d, 'billing/**');
    await say(d, '/devanity go');
    change(d, 'billing/**, ops/hooks/**, src/**');   // the agent re-declares its own contract
    await blocked(d, 'ops/hooks/x.py');
    assert.ok((await blocked(d, 'src/x.py')).includes('outside the scope approved'), 'the ceiling is what was approved, not what is declared now');
    await free(d, 'billing/x.py');
    change(d, 'ops/hooks/**');
    assert.match(await say(d, '/devanity go'), /^DEVANITY GO: change C-1 approved/);
    await free(d, 'ops/hooks/x.py');
    await blocked(d, 'billing/x.py');
    assert.equal(humans(d).length, 1, 'one grant per change, replaced whole');
  });

  test('it dies with the change: an id closed and declared again does not bring the approval back, nor an `allow` given for it', async () => {
    const d = repo();
    change(d, 'billing/**');
    await say(d, '/devanity go');
    await say(d, '/devanity allow ops/hooks/**');
    await free(d, 'billing/x.py');
    await free(d, 'ops/hooks/x.py');
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    await new Promise((r) => setTimeout(r, 5));
    change(d, 'billing/**');   // the agent opens "the same" change again
    await blocked(d, 'billing/x.py');
    await blocked(d, 'ops/hooks/x.py');
    await free(d, 'src/x.py');   // and nothing of the old approval is a ceiling either
    assert.match(await say(d, '/devanity status'), /\/devanity go/, 'the change waits for its own approval');
    await say(d, '/devanity go');
    await free(d, 'billing/x.py');
  });

  test('`decide <grant id> no` and `/devanity reset` take it back', async () => {
    const d = repo();
    change(d, 'billing/**');
    await say(d, '/devanity go');
    await free(d, 'billing/x.py');
    assert.ok((await say(d, '/devanity decide GRANT-C-1 no')).startsWith('DEVANITY DECISION REJECTED'));
    await blocked(d, 'billing/x.py');
    await say(d, '/devanity go');
    await free(d, 'billing/x.py');
    await say(d, '/devanity reset');
    await blocked(d, 'billing/x.py');
  });
});

describe('go: what it refuses, recording nothing', () => {
  const refused = async (d, re) => {
    const out = await say(d, '/devanity go');
    assert.match(out, re, out);
    assert.ok(out.includes('nothing recorded'), out);
    assert.equal(humans(d).length, 0, 'nothing by human in the ledger');
    await blocked(d, 'billing/x.py');
  };
  test('no open change, or a change that declares no scope', async () => {
    const d = repo();
    await refused(d, /^DEVANITY GO: no open change/);
    change(d, '');
    await refused(d, /^DEVANITY GO: change C-1 declares no scope/);
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    change(d, 'billing/**', 'C-0', { phase: 'DONE' });
    await refused(d, /^DEVANITY GO: no open change/);
  });

  test('a scope glob wider than a high-risk map entry: the change names each area, or a path inside one', async () => {
    for (const scope of ['ops/**', '**', 'src/**, **/*.py', 'ops', '*/hooks/**', 'billing/**, ops/*/x.py']) {
      const d = repo();
      change(d, scope);
      const out = await say(d, '/devanity go');
      assert.match(out, /^DEVANITY GO REFUSED: /, `${scope}\n${out}`);
      assert.ok(out.includes('nothing recorded') && /ops\/(hooks|scripts)\/\*\*|billing\/\*\*/.test(out), `it names the area the glob is wider than:\n${out}`);
      assert.equal(humans(d).length, 0, scope);
      await blocked(d, 'ops/hooks/x.py');
    }
    // inside an entry, or clear of every one: approved
    for (const scope of ['ops/hooks/**', 'ops/hooks/x.py, src', 'ops/hooks/sub/**, tests/*.test.js', 'billing', 'ops/hooks/*.py', 'README.md, docs/**']) {
      const d = repo();
      change(d, scope);
      assert.match(await say(d, '/devanity go'), /^DEVANITY GO: change C-1 approved/, scope);
    }
  });

  test('a ledger that cannot be written: it says nothing was recorded, and nothing is lifted', async () => {
    const d = repo();
    change(d, 'billing/**');
    mkdirSync(join(ledger.ledgerDir(d), 'decisions.jsonl'));   // a directory where the file would be
    const out = await say(d, '/devanity go');
    assert.ok(out.includes('nothing recorded'), out);
    await blocked(d, 'billing/x.py');
  });

  test('it takes no argument and is typed whole: anything else is not the act', async () => {
    const d = repo();
    change(d, 'billing/**');
    for (const text of ['/devanity go billing/**', 'please /devanity go', '/devanity go now']) {
      assert.equal(await say(d, text), '', text);
      assert.equal(humans(d).length, 0, text);
    }
    assert.match(await say(d, '/devanity:devanity GO.'), /^DEVANITY GO: change C-1 approved/);
  });
});

describe('go: what it does not lift', () => {
  test('a role boundary and a held area still need a typed `allow`', async () => {
    const d = repo();
    change(d, 'src/**, tests/**');
    await say(d, '/devanity go');
    const as = (t) => ({ agent_type: t, agent_id: 'n1' });
    assert.ok((await blocked(d, 'tests/x.test.js', as('devanity:implementer'))).includes('role: implementer'));
    await free(d, 'src/x.py', as('devanity:implementer'));
    await free(d, 'tests/x.test.js', as('devanity:oracle-author'));
    await say(d, '/devanity allow tests/x.test.js');
    await free(d, 'tests/x.test.js', as('devanity:implementer'));
  });

  test('the rules file and the ledger: naming them in a scope grants nothing', async () => {
    const d = repo();
    change(d, 'devanity.rules.json, .git/devanity/**, src/**');
    assert.match(await say(d, '/devanity go'), /^DEVANITY GO: change C-1 approved/);
    assert.ok((await blocked(d, 'devanity.rules.json')).includes('/devanity allow devanity.rules.json'));
    await free(d, 'src/x.py');
  });

  test('with rules that do not parse the scope cannot be read against the map: refused', async () => {
    const d = repo();
    change(d, 'billing/**');
    writeFileSync(join(d, 'devanity.rules.json'), '{ not json');
    const out = await say(d, '/devanity go');
    assert.ok(out.startsWith('DEVANITY GO: ') && out.includes('nothing recorded'), out);
    assert.equal(humans(d).length, 0);
  });
});

describe('go: what the human is shown', () => {
  test('the answer lists what exceeds the default: the high-risk areas granted and the tests at HEAD the change may now rewrite', async () => {
    const d = repo();
    change(d, 'billing/x.py, src/**, tests/**');
    const out = await say(d, '/devanity go');
    assert.match(out, /high-risk[^\n]*billing\/\*\*/, out);
    assert.match(out, /tests[^\n]*tests\/x\.test\.js/, out);
    assert.ok(out.includes('/devanity allow') && out.includes('/devanity reset'), out);
    assert.ok(ledger.humanDecisionFor(d, 'tests/x.test.js', rules.globToRegExp), 'a test in the approved scope is the planned contract change');
    const e = repo();
    change(e, 'src/**');
    const plain = await say(e, '/devanity go');
    assert.ok(/high-risk[^\n]*none/.test(plain) && !plain.includes('tests/x.test.js'), plain);
    assert.equal(ledger.humanDecisionFor(e, 'tests/x.test.js', rules.globToRegExp), null);
  });

  test('status and the pending list say what `go` would grant while the change waits for it; a request it covers is no longer asked', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    change(d, 'billing/**, src/**');
    await blocked(d, 'billing/x.py', {}, env);
    assert.match(await say(d, '/devanity status'), /permissions asked: 1\..*\/devanity go.*billing\/\*\*/s);
    assert.match(await say(d, '/devanity pending'), /PERMISSIONS ASKED: 1 .*\/devanity go[^\n]*C-1/s);
    await say(d, '/devanity go');
    const st = await say(d, '/devanity status');
    assert.match(st, /permissions asked: 0\./, st);
    assert.ok(st.includes('scope approved'), st);
    assert.equal(await say(d, '/devanity pending'), 'DEVANITY PENDING: none.');
    const e = repo();
    assert.ok(!(await say(e, '/devanity status')).includes('/devanity go'), 'no open change: nothing to approve');
  });

  test('stats count the human acts by kind', async () => {
    const d = repo();
    change(d, 'billing/**');
    ledger.append(d, 'decisions', { id: 'G-1', kind: 'human', status: 'pending', by: 'agent', question: 'Prorate?', options: 'yes → a · no → b' }, 's1');
    await say(d, '/devanity go');
    await say(d, '/devanity allow ops/hooks/**');
    await say(d, '/devanity decide G-1 yes');
    assert.deepEqual(ledger.stats(d).acts, { decide: 1, allow: 1, go: 1 });
    const cli = spawnSync(process.execPath, [join(hooksDir, 'devanity-ledger.js'), 'stats', '--cwd', d], { encoding: 'utf8', env: baseEnv() });
    assert.match(cli.stdout, /acts: 1 decide · 1 allow · 1 go/);
  });
});

describe('rules: a scope glob against the map', () => {
  test('globWithin is true only when every path of the first is a path of the second', () => {
    const yes = [['a/b/**', 'a/**'], ['a/**', 'a/**'], ['a/b.js', 'a/**'], ['a/b.js', 'a/*.js'], ['a/*.js', 'a/*'], ['a/x/**/y.js', 'a/**'], ['a/**/y.js', '**/y.js'], ['a/b', 'a/b'], ['a/b/c', '**']];
    const no = [['a/**', 'a/b/**'], ['**', 'a/**'], ['a/*', 'a/*.js'], ['a', 'a/**'], ['a/**', 'a/*'], ['*/b/**', 'a/b/**'], ['a/**/y.js', 'a/*/y.js'], ['a/b**', 'a/**'], ['a/?', 'a/b']];
    for (const [g, h] of yes) assert.equal(rules.globWithin(g, h), true, `${g} within ${h}`);
    for (const [g, h] of no) assert.equal(rules.globWithin(g, h), false, `${g} not within ${h}`);
  });

  test('footprint: each scope glob is inside a high-risk area, clear of all of them, or wider than one', () => {
    const r = rules.parseRules(JSON.stringify(MAP)).rules;
    const fp = (scope) => rules.footprint(r, rules.scopeGlobs(scope));
    assert.deepEqual(fp('billing/x.py, src/**, ops/hooks'), { areas: [{ glob: 'billing/x.py', area: 'billing/**' }, { glob: 'ops/hooks', area: 'ops/hooks/**' }], wide: [] });
    assert.deepEqual(fp('ops/**').wide, [{ glob: 'ops/**', area: 'ops/hooks/**' }]);
    assert.deepEqual(fp('**/*.py').wide.map((w) => w.glob), ['**/*.py']);
    assert.deepEqual(fp('opsx/**, bill/**, src/billing/**'), { areas: [], wide: [] });
    // a glob nobody can read segment by segment is never taken for narrow
    assert.equal(fp(`${'**/'.repeat(40)}x`).wide.length, 1);
    assert.equal(fp('ops**').wide.length, 1);
  });
});

describe('go: what the clean-context verifier broke (F1–F7)', () => {
  test('F1: under a high-risk default tier a glob outside an explicit high-risk entry is refused, and an entry with no tier inherits it', async () => {
    for (const [map, scope] of [[{ version: 1, defaults: { tier: 'high-risk' }, paths: { 'docs/**': { tier: 'trivial' } } }, '**'], [{ version: 1, defaults: { tier: 'high-risk' }, paths: { 'payments/**': {} } }, 'pay*/**']]) {
      const d = repo();
      writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map));
      change(d, scope);
      const out = await say(d, '/devanity go');
      assert.match(out, /^DEVANITY GO REFUSED/, `${scope}\n${out}`);
      assert.equal(humans(d).length, 0);
    }
    const r = rules.parseRules(JSON.stringify({ version: 1, defaults: { tier: 'high-risk' }, paths: { 'payments/**': {} } })).rules;
    assert.deepEqual(rules.footprint(r, ['payments/a.py']).areas, [{ glob: 'payments/a.py', area: 'payments/**' }]);
  });

  test('F2: a second change declared after `go` does not lift the ceiling of the first', async () => {
    const d = repo();
    change(d, 'billing/**, src/**');
    await say(d, '/devanity go');
    await new Promise((r) => setTimeout(r, 5));
    change(d, 'docs/**', 'C-2', { phase: 'FRAME' });
    assert.ok((await blocked(d, 'tests/x.test.js')).includes('outside the scope approved for change C-1'));
    await free(d, 'billing/x.py');
  });

  test('F3: a change that expired (24 h with no phase) and is declared again does not bring its grant back', async () => {
    const d = repo();
    const old = new Date(Date.now() - 30 * 3600000).toISOString();
    const dir = ledger.ledgerDir(d);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'contracts.jsonl'), JSON.stringify({ ts: old, session_id: 's1', id: 'C-1', phase: 'EXECUTE', scope: 'billing/**' }) + '\n');
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: old, session_id: 's1', id: 'GRANT-C-1', status: 'decided', by: 'human', chosen: 'go', kind: 'human', paths: ['billing/**'], act: 'grant', contract: 'C-1' }) + '\n');
    change(d, 'billing/**');
    await blocked(d, 'billing/x.py');
    assert.ok(!(await say(d, '/devanity status')).includes('scope approved'));
  });

  test('F4: a wildcard scope is read as the guard reads it, prefix included', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { '**/auth/**': { tier: 'high-risk' } } }));
    change(d, 'src/*');
    assert.match(await say(d, '/devanity go'), /^DEVANITY GO REFUSED/);
  });

  test('F5: the reply names every high-risk area it grants', async () => {
    const paths = {};
    for (let k = 0; k < 25; k++) paths[`a${k}/**`] = { tier: 'high-risk' };
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths }));
    change(d, Object.keys(paths).join(', '));
    const out = await say(d, '/devanity go');
    for (const g of Object.keys(paths)) assert.ok(out.split('\n')[1].includes(g), `${g}\n${out}`);
  });

  test('F6: `pending` carries the `go` line while a change waits for it, with nothing else queued', async () => {
    const d = repo();
    change(d, 'billing/**');
    assert.match(await say(d, '/devanity pending'), /\/devanity go/);
  });

  test('F7: a request the guard still blocks under an approved scope (a role) stays listed', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    change(d, 'src/**, tests/**');
    await say(d, '/devanity go');
    await blocked(d, 'tests/x.test.js', { agent_type: 'devanity:implementer', agent_id: 'n1' }, env);
    assert.match(await say(d, '/devanity status'), /permissions asked: 1\./);
  });
});

describe('go: what the second verifier round broke (N3a, F8, N5a)', () => {
  test('N3a: after `go`, a later change with a wide scope and a human `allow` widen the ceiling only by the typed glob', async () => {
    const d = repo();
    change(d, 'billing/**, src/**');
    await say(d, '/devanity go');
    await new Promise((r) => setTimeout(r, 5));
    change(d, '**', 'C-2', { phase: 'FRAME' });
    mkdirSync(join(d, 'docs'), { recursive: true });
    await say(d, '/devanity allow docs/**');
    await free(d, 'docs/a.md');
    await blocked(d, 'tests/x.test.js');
    await blocked(d, 'README.md');
  });

  test('F8: a bare name inside two high-risk entries lists both, and each entry a granted glob reaches is listed', async () => {
    for (const [paths, scope, want] of [[{ '*': { tier: 'high-risk' }, 'billing/**': { tier: 'high-risk' } }, 'billing', ['*', 'billing/**']], [{ 'ops/*': { tier: 'high-risk' }, 'ops/hooks/**': { tier: 'high-risk' } }, 'ops/hooks', ['ops/*', 'ops/hooks/**']], [{ 'ops/**': { tier: 'high-risk' }, 'ops/hooks/**': { tier: 'high-risk' } }, 'ops/**', ['ops/**', 'ops/hooks/**']]]) {
      const d = repo();
      writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths }));
      change(d, scope);
      const out = await say(d, '/devanity go');
      const line = out.split('\n').find((l) => l.includes('high-risk areas')) || '';
      for (const a of want) assert.ok(line.includes(a), `${scope}: ${a}\n${out}`);
    }
  });

  test('N5a: a file queued for its tier before `go` and still blocked by a role after it stays listed', async () => {
    const d = repo();
    writeFileSync(join(d, 'billing', 'x.test.js'), 'a\n');
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    change(d, 'billing/**');
    await blocked(d, 'billing/x.test.js', {}, env);
    await say(d, '/devanity go');
    await blocked(d, 'billing/x.test.js', { agent_type: 'devanity:implementer', agent_id: 'n1' }, env);
    assert.match(await say(d, '/devanity status'), /permissions asked: 1\./);
  });
});

describe('go: what the third verifier round broke (R4, R5)', () => {
  test('R4: the ledger and the rules file are never written through a symlink, nor from a linked worktree', async () => {
    const d = repo();
    change(d, 'billing/**');
    await say(d, '/devanity go');   // makes the ledger dir exist
    const { symlinkSync } = await import('node:fs');
    symlinkSync(join('..', '.git', 'devanity'), join(d, 'src', 'l'));
    symlinkSync(join('..', 'devanity.rules.json'), join(d, 'src', 'r.json'));
    for (const rel of ['src/l/decisions.jsonl', 'src/l/new.jsonl', 'src/r.json']) await blocked(d, rel);
    symlinkSync(join('..', 'billing'), join(d, 'src', 'b'));
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    await blocked(d, 'src/b/x.py');   // a high-risk path through a link is the high-risk path
    spawnSync('git', ['worktree', 'add', '-q', '--detach', join(d, 'wt')], { cwd: d });
    const r = await run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: join(d, 'wt'), tool_name: 'Write', tool_input: { file_path: join(d, '.git', 'devanity', 'decisions.jsonl') } }), cwd: join(d, 'wt') });
    assert.equal(r.code, 2, r.stderr);
  });

  test('R5: a scope approval is answered again only by `/devanity go`; `decide GRANT-<id> yes` records nothing and says so', async () => {
    const d = repo();
    change(d, 'billing/**');
    await say(d, '/devanity go');
    await say(d, '/devanity decide GRANT-C-1 no');
    const out = await say(d, '/devanity decide GRANT-C-1 yes');
    assert.ok(out.includes('/devanity go') && out.includes('nothing recorded'), out);
    await blocked(d, 'billing/x.py');
  });
});

describe('go: what the fourth verifier round broke (links, aliases, phrases)', () => {
  const bashIn = (d, command) => run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command } }), cwd: d });
  test('a dangling link to a file not yet created is judged where the write would land', async () => {
    const d = repo();
    const { symlinkSync } = await import('node:fs');
    mkdirSync(join(d, '.git', 'devanity'), { recursive: true });
    symlinkSync(join('..', '.git', 'devanity', 'decisions.jsonl'), join(d, 'src', 'l'));
    symlinkSync(join('..', 'billing', 'new.py'), join(d, 'src', 'n.py'));
    await blocked(d, 'src/l');
    await blocked(d, 'src/n.py');
  });

  test('the repository named from outside it is still the repository', async () => {
    const d = repo();
    const { symlinkSync } = await import('node:fs');
    const alias = join(temp, `alias${++n}`);
    symlinkSync(d, alias);
    for (const target of [join(alias, 'billing', 'x.py'), join(alias, 'devanity.rules.json'), `/proc/self/cwd/billing/x.py`]) {
      const r = await run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Write', tool_input: { file_path: target } }), cwd: d });
      assert.equal(r.code, 2, `${target}\n${r.stderr}`);
    }
  });

  test('a link (hard or symbolic) to a guarded path is a write to it', async () => {
    const d = repo();
    await say(d, '/devanity allow src/**');
    mkdirSync(join(d, '.git', 'devanity'), { recursive: true });
    for (const cmd of ['ln .git/devanity/decisions.jsonl src/h', 'ln -s ../.git/devanity src/l && echo x >> src/l/decisions.jsonl', 'ln -s ../billing/x.py src/b.py', 'ln billing/x.py src/c.py']) assert.equal((await bashIn(d, cmd)).code, 2, cmd);
    writeFileSync(join(d, '.git', 'devanity', 'events.jsonl'), '');
    const { linkSync } = await import('node:fs');
    linkSync(join(d, '.git', 'devanity', 'events.jsonl'), join(d, 'src', 'h2'));
    await blocked(d, 'src/h2');
  });

  test('every documented rejection takes a scope approval back', async () => {
    for (const phrase of ['not now', "don't", 'do not', 'no']) {
      const d = repo();
      change(d, 'billing/**');
      await say(d, '/devanity go');
      assert.ok((await say(d, `/devanity decide GRANT-C-1 ${phrase}`)).startsWith('DEVANITY DECISION REJECTED'), phrase);
      await blocked(d, 'billing/x.py');
    }
  });
});

describe('go: what the fifth verifier round broke (`..` after a link)', () => {
  const write = (d, file_path) => run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Write', tool_input: { file_path } }), cwd: d });
  const bashIn = (d, command) => run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command } }), cwd: d });
  test('a `..` after a link climbs from where the link lands, as the kernel does, not from its name', async () => {
    const d = repo();
    const { symlinkSync } = await import('node:fs');
    mkdirSync(join(d, '.git', 'devanity'), { recursive: true });
    mkdirSync(join(d, 'other'));
    symlinkSync(join('..', 'other'), join(d, 'src', 'l'));
    for (const rest of ['.git/devanity/decisions.jsonl', 'devanity.rules.json', 'billing/x.py']) {
      assert.equal((await write(d, `${d}/src/l/../${rest}`)).code, 2, `absolute ${rest}`);
      assert.equal((await write(d, `src/l/../${rest}`)).code, 2, `relative ${rest}`);
    }
    assert.equal((await bashIn(d, 'echo x >> src/l/../billing/x.py')).code, 2);
    assert.equal((await write(d, `${d}/src/l/../src/ok.py`)).code, 0, 'an ordinary path through the link is still written');
  });
});

test('ln: a link made into a directory (-t, --target-directory=) or relative to here (-r) is judged where it points', async () => {
  const d = repo();
  mkdirSync(join(d, '.git', 'devanity'), { recursive: true });
  for (const cmd of ['ln -s -t src ../.git/devanity/decisions.jsonl', 'ln -s --target-directory=src ../.git/devanity/decisions.jsonl', 'ln -sr .git/devanity/decisions.jsonl src/l', 'ln -s -r billing/x.py src/b.py']) {
    const r = await run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command: cmd } }), cwd: d });
    assert.equal(r.code, 2, cmd);
  }
  const ok = await run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command: 'ln -s ../src/a.py src/b.py && ln -sr src/a.py src/c.py' } }), cwd: d });
  assert.equal(ok.code, 0, ok.stderr);
});

describe('the approved scope stays the ceiling while the change is open, after its grant expires (G-013, verifier)', () => {
  test('a go grant past 24 h no longer authorizes, and the scope it approved still bounds every write', async () => {
    const d = repo();
    change(d, 'ops/hooks/**');
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    const dir = ledger.ledgerDir(d); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: old, session_id: 's0', id: 'GRANT-C-1', act: 'grant', status: 'decided', by: 'human', chosen: 'go', paths: ['ops/hooks/**'], contract: 'C-1' }) + '\n');
    await blocked(d, 'ops/hooks/x.py');
    assert.ok((await blocked(d, 'src/x.py')).includes('outside the scope approved for change C-1'), 'the ceiling outlives the permission');
  });
});
