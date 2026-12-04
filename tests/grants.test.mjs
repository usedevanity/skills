// Tests for permission as its own act, apart from a choice: a block the guard raises names
// `/devanity allow`, never a `decide <option>` with nothing to choose; a permission request and a
// question are listed apart by `/devanity pending`, `/devanity status` and the session-start line;
// two grants never share a ledger id. node:test, no dependencies; every hook case spawns the script
// against a temporary git repository.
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
const INJECT = join(hooksDir, 'devanity-inject.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));

const MAP = {
  version: 1,
  paths: {
    'billing/**': { tier: 'high-risk', purpose: 'charges and refunds' },
    'ops/hooks/**': { tier: 'high-risk' },
    'ops/scripts/**': { tier: 'high-risk' },
  },
};

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-grants-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
function repo() {
  const d = fresh();
  spawnSync('git', ['init', '-q'], { cwd: d });
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));
  for (const p of ['billing', 'ops/hooks', 'ops/scripts', 'src', 'tests']) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, p === 'tests' ? 'x.test.js' : 'x.py'), 'a\n'); }
  return d;
}
function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}
function run(script, { input = '', env, cwd, args = [], timeoutMs = 20000 } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script, ...args], { env: env || baseEnv(), cwd: cwd || temp, stdio: ['pipe', 'pipe', 'pipe'] });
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
const bash = (cwd, command) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command } });
const say = (d, text, env) => run(MODE, { input: prompt(d, text), cwd: d, env });
const tryEdit = (d, rel, extra, env) => run(GUARD, { input: edit(d, rel, extra), cwd: d, env });
const nextStep = (r) => r.stderr.split('\n').find((l) => l.includes('Next step')) || '';
// A question, as the Stop hook queues a `[DECIDE]` block; a permission request, as the guard queues one.
const question = (d, id = 'G-001') => ledger.append(d, 'decisions', { id, kind: 'human', status: 'pending', by: 'agent', decide_kind: 'rule', question: 'How are refunds computed?', axis: 'billing/** × proration', options: 'prorate → by the day · full → whole cycle', recommendation: 'prorate, p=0.8' }, 's1');

describe('a block the guard raises asks for permission, never for a choice', () => {
  test('a high-risk path names `/devanity allow <glob>`: no option to pick, no decision id to copy', async () => {
    const d = repo();
    for (const r of [await tryEdit(d, 'billing/x.py'), await run(GUARD, { input: bash(d, 'echo hi > billing/x.py'), cwd: d })]) {
      assert.equal(r.code, 2, r.stderr);
      assert.ok(nextStep(r).includes('/devanity allow billing/**'), r.stderr);
      assert.ok(!r.stderr.includes('<option>') && !r.stderr.includes('/devanity decide'), `a permission offers nothing to choose:\n${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, r.stderr.trimEnd());
    }
    assert.ok((await say(d, '/devanity allow billing/**')).stdout.includes('path billing/**, by human'));
    assert.equal((await tryEdit(d, 'billing/x.py')).code, 0, 'the command the message names lifts the block');
  });

  test('a role boundary, a held area and a write outside the approved scope name `/devanity allow` too', async () => {
    const d = repo();
    const role = await tryEdit(d, 'tests/x.test.js', { agent_type: 'devanity:implementer', agent_id: 'a1' });
    assert.equal(role.code, 2); assert.ok(nextStep(role).includes('/devanity allow tests/x.test.js') && !role.stderr.includes('<option>'), role.stderr);

    ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/**', proof: 'npm test' }, 's1');
    ledger.append(d, 'contracts', { id: 'C-2', parent: 'C-1', agent: 'n1', phase: 'EXECUTE', intent: 'child', scope: 'src/**' }, 's1');
    const held = await tryEdit(d, 'src/x.py');
    assert.equal(held.code, 2); assert.ok(nextStep(held).includes('/devanity allow src/x.py') && !held.stderr.includes('<option>'), held.stderr);

    const e = repo();
    ledger.append(e, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/**', proof: 'npm test' }, 's1');
    await say(e, '/devanity allow billing/**');
    const outside = await tryEdit(e, 'tests/x.test.js');
    assert.equal(outside.code, 2); assert.ok(outside.stderr.includes('outside the scope approved for change C-1'), outside.stderr);
    assert.ok(nextStep(outside).includes('/devanity allow <glob>') && !outside.stderr.includes('<option>'), outside.stderr);
  });
});

describe('two grants are two records', () => {
  test('allowing a second glob that shares its first segment leaves the first one in force', async () => {
    const d = repo();
    await say(d, '/devanity allow ops/hooks/**');
    await say(d, '/devanity allow ops/scripts/**');
    assert.equal((await tryEdit(d, 'ops/hooks/x.py')).code, 0, 'the first grant must survive the second');
    assert.equal((await tryEdit(d, 'ops/scripts/x.py')).code, 0);
    const before = ledger.decisions(d).length;
    await say(d, '/devanity allow ops/hooks/** --standing');
    assert.equal(ledger.decisions(d).length, before, 'the same glob again is the same grant, now standing');
    assert.equal(ledger.decisions(d).find((x) => x.path === 'ops/hooks/**').standing, true);
  });
});

describe('a permission and a question are recorded and listed apart', () => {
  test('the records say which act they are', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    await tryEdit(d, 'billing/x.py', {}, env);
    assert.equal(ledger.pendingDecisions(d).find((x) => x.path === 'billing/x.py').act, 'grant', 'what the guard queues is a permission request');
    await say(d, '/devanity allow ops/hooks/**');
    assert.equal(ledger.decisions(d).find((x) => x.path === 'ops/hooks/**').act, 'grant');
    await say(d, '/devanity decide D-new yes --path ops/scripts/**');
    assert.equal(ledger.decisions(d).find((x) => x.id === 'D-new').act, 'grant', 'an id nobody asked, with a path: a permission in the older syntax');
    question(d);
    await say(d, '/devanity decide G-001 prorate');
    assert.notEqual(ledger.decisions(d).find((x) => x.id === 'G-001').act, 'grant', 'an answer is not a grant');
  });

  test('/devanity pending lists questions under `decide` and permissions under `allow`; a permission a human already covers is no longer asked', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    await tryEdit(d, 'billing/x.py', {}, env);
    let out = (await say(d, '/devanity pending')).stdout;
    assert.match(out, /^DEVANITY PENDING: no question waiting\./, out);
    assert.match(out, /DEVANITY PERMISSIONS ASKED: 1 .*\/devanity allow <glob>/, out);
    assert.ok(out.includes('billing/**') && out.includes('billing/x.py') && out.includes('charges and refunds'), `the request names the area, the file and what the area is:\n${out}`);
    assert.ok(!/waiting for a human[^\n]*\n- D-billing/.test(out), 'a permission is never listed as a question');

    question(d);
    out = (await say(d, '/devanity pending')).stdout;
    assert.match(out, /^DEVANITY PENDING: 1 question\(s\) waiting for a human .*\/devanity decide <id> <option>/, out);
    assert.ok(out.indexOf('G-001: How are refunds computed?') < out.indexOf('DEVANITY PERMISSIONS ASKED: 1'), out);

    await say(d, '/devanity allow billing/**');
    out = (await say(d, '/devanity pending')).stdout;
    assert.ok(out.includes('G-001') && !out.includes('PERMISSIONS ASKED'), `allowed: no longer asked, the question stays:\n${out}`);
    await say(d, '/devanity decide G-001 prorate');
    assert.equal((await say(d, '/devanity pending')).stdout, 'DEVANITY PENDING: none.');
  });

  test('/devanity status and the session-start line count them apart', async () => {
    const d = repo();
    await tryEdit(d, 'billing/x.py', {}, baseEnv({ DEVANITY_AUTONOMOUS: '1' }));
    question(d);
    assert.match((await say(d, '/devanity status')).stdout, /pending decisions: 1; permissions asked: 1\./);
    const start = await run(INJECT, { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: d }), cwd: d, args: ['SessionStart'] });
    assert.match(start.stdout, /Pending human decisions \(1\): G-001 \(How are refunds computed\?\)\. Record one with \/devanity decide <id> <option>\./, start.stdout.slice(0, 600));
    assert.match(start.stdout, /Permissions asked \(1\): billing\/\*\*\. A human grants one with \/devanity allow <glob>\./, start.stdout.slice(0, 600));
    await say(d, '/devanity allow billing/**');
    assert.match((await say(d, '/devanity status')).stdout, /pending decisions: 1; permissions asked: 0\./);
  });
});

describe('the edges of a permission', () => {
  test('a path with a space in it: the command the block names grants that path and no other', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'my docs/**': { tier: 'high-risk' }, 'my/**': { tier: 'high-risk' } } }));
    for (const p of ['my docs', 'my']) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, 'a.md'), 'a\n'); }
    const r = await tryEdit(d, 'my docs/a.md');
    assert.equal(r.code, 2); assert.ok(nextStep(r).endsWith('/devanity allow my docs/**'), r.stderr);
    assert.ok((await say(d, '/devanity allow my docs/** --standing')).stdout.includes('path my docs/**, by human'));
    assert.equal((await tryEdit(d, 'my docs/a.md')).code, 0, 'the named command lifts the block');
    assert.equal((await tryEdit(d, 'my/a.md')).code, 2, 'an area the message never named stays blocked');
  });

  test('whatever the path looks like, typing the command the block names lifts that block and no other', async () => {
    // [the area blocked, a sibling the same words could be mistaken for]
    for (const [area, sibling] of [['notes --draft', 'notes'], ['my  docs', 'my docs'], ['x --standing y', 'x y'], ['--y', 'y'], ['<gen>', 'gen']]) {
      const d = repo();
      writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { [`${area}/**`]: { tier: 'high-risk' }, [`${sibling}/**`]: { tier: 'high-risk' } } }));
      for (const p of [area, sibling]) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, 'a.md'), 'a\n'); }
      const named = nextStep(await tryEdit(d, `${area}/a.md`)).split('with: ')[1];
      assert.equal(named, `/devanity allow ${area}/**`);
      const said = (await say(d, named)).stdout;
      assert.equal((await tryEdit(d, `${area}/a.md`)).code, 0, `"${named}" must lift its own block: ${said}`);
      assert.equal((await tryEdit(d, `${sibling}/a.md`)).code, 2, `"${named}" must not open ${sibling}/: ${said}`);
      assert.notEqual(ledger.decisions(d).find((x) => x.by === 'human').standing, true, 'a word inside a path is never the flag');
    }
  });

  test('a plain allow after a standing one, or after a refusal, is not standing', async () => {
    const d = repo();
    const grant = () => ledger.decisions(d).find((x) => x.path === 'billing/**');
    await say(d, '/devanity allow --standing billing/**');
    assert.equal(grant().standing, true, 'the flag is read as the first word too');
    await say(d, '/devanity allow billing/**');
    assert.notEqual(grant().standing, true, 'for the open change is narrower than for good: the later word wins');
    await say(d, '/devanity allow billing/** --standing');
    await say(d, `/devanity decide ${grant().id} no`);
    await say(d, '/devanity allow billing/**');
    assert.equal(grant().status, 'decided'); assert.notEqual(grant().standing, true);
  });

  test('a path the command could not carry as typed is never put in a command', async () => {
    // `--standing` as the last or first word of a name would be read as the flag: a standing grant on a sibling.
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'x --standing': { tier: 'high-risk' }, '--standing y/**': { tier: 'high-risk' }, 'x/**': { tier: 'high-risk' }, 'y/**': { tier: 'high-risk' } } }));
    for (const p of ['x', 'y', '--standing y']) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, 'a.md'), 'a\n'); }
    writeFileSync(join(d, 'x --standing'), 'a\n'); writeFileSync(join(d, 'tests', 't --standing'), 'a\n');
    writeFileSync(join(d, 'tests', 'a\u2028b.test.js'), 'a\n');
    const impl = { agent_type: 'devanity:implementer', agent_id: 'a1' };
    for (const r of [await tryEdit(d, 'x --standing'), await tryEdit(d, '--standing y/a.md'), await tryEdit(d, 'tests/t --standing', impl), await tryEdit(d, 'tests/a\u2028b.test.js', impl)]) {
      assert.equal(r.code, 2);
      assert.ok(nextStep(r).includes('/devanity allow <glob>') && !nextStep(r).includes('--standing') && !nextStep(r).includes('\u2028'), `no command a human would copy into a wider grant:\n${r.stderr}`);
      // The placeholder typed as it stands is not a grant.
      assert.match((await say(d, nextStep(r).split('with: ')[1])).stdout, /^DEVANITY ALLOW: usage/);
    }
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0);
  });

  test('the older spelling does not carry a standing grant onto another path', async () => {
    const d = repo();
    await say(d, '/devanity allow ops/hooks/** --standing');
    await say(d, '/devanity decide A-ops yes --path billing/**');
    assert.notEqual(ledger.decisions(d).find((x) => x.id === 'A-ops').standing, true);
  });

  test('a request never lands on an id something else holds', async () => {
    const d = repo();
    ledger.append(d, 'decisions', { id: 'D-tests', kind: 'human', status: 'pending', by: 'agent', question: 'Rewrite the old test?', path: 'tests/x.test.js' }, 's1');
    await tryEdit(d, 'tests/x.test.js', { agent_type: 'devanity:implementer', agent_id: 'a1' }, baseEnv({ DEVANITY_AUTONOMOUS: '1' }));
    assert.match((await say(d, '/devanity status')).stdout, /pending decisions: 1; permissions asked: 1\./);
    assert.ok((await say(d, '/devanity pending')).stdout.includes('D-tests: Rewrite the old test?'), 'the question keeps its id and its text');
  });

  test('a malformed human record tied to the open change does not switch the guard off', async () => {
    const d = repo();
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/**', proof: 'npm test' }, 's1');
    ledger.append(d, 'decisions', { id: 'H-1', status: 'decided', by: 'human', chosen: 'yes', path: 42, contract: 'C-1' }, 's1');
    assert.equal((await tryEdit(d, 'billing/x.py')).code, 2);
    assert.equal((await run(GUARD, { input: bash(d, 'echo hi > billing/x.py'), cwd: d })).code, 2);
  });

  test('what is still blocked is still asked: a narrower grant hides no area, and a grant on one file hides no other file', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    writeFileSync(join(d, 'billing', 'y.py'), 'a\n');
    for (const f of ['x', 'y']) await tryEdit(d, `billing/${f}.py`, {}, env);
    await say(d, '/devanity allow billing/x.py');
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 1\./, 'the request stands for billing/**: a grant on one file leaves the area asked');
    assert.equal((await tryEdit(d, 'billing/y.py', {}, env)).code, 2);
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 1\./, 'and the area, still asked, is listed once');
    assert.match((await say(d, '/devanity pending')).stdout, /- billing\/\*\*  asked for: billing\/y\.py  /, 'naming the file still blocked, not the one already granted');
    // A glob that reads like the area but does not reach the file leaves it asked; so does answering another file's request by id.
    mkdirSync(join(d, 'billing', 'sub')); writeFileSync(join(d, 'billing', 'sub', 'deep.py'), 'a\n');
    for (let k = 0; k < 3; k++) await tryEdit(d, 'billing/sub/deep.py', {}, env);
    await say(d, '/devanity allow billing/*');
    assert.equal((await tryEdit(d, 'billing/sub/deep.py', {}, env)).code, 2);
    assert.match((await say(d, '/devanity pending')).stdout, /- billing\/\*\*  asked for: billing\/sub\/deep\.py  /);
    assert.equal(ledger.pendingDecisions(d).filter((x) => x.path === 'billing/sub/deep.py').length, 1, 'one record per file, however often it is tried');
    assert.ok((await say(d, '/devanity pending')).stdout.includes('billing/**'));
    await say(d, '/devanity allow billing/**');
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 0\./);

    // Files with no map area are each their own request: granting one must not hide the others.
    const e = repo();
    const impl = { agent_type: 'devanity:implementer', agent_id: 'a1' };
    for (const f of ['a', 'b', 'c']) writeFileSync(join(e, 'tests', `${f}.test.js`), 'a\n');
    for (const f of ['a', 'b', 'c', 'a']) assert.equal((await tryEdit(e, `tests/${f}.test.js`, impl, env)).code, 2);
    assert.match((await say(e, '/devanity status')).stdout, /permissions asked: 3\./);
    await say(e, '/devanity allow tests/a.test.js');
    assert.match((await say(e, '/devanity status')).stdout, /permissions asked: 2\./, 'b and c are still blocked and still listed');

    // So are high-risk entries that name one file each.
    const g = repo();
    writeFileSync(join(g, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'config/prod.yml': { tier: 'high-risk' }, 'config/secrets.yml': { tier: 'high-risk' } } }));
    mkdirSync(join(g, 'config')); for (const f of ['prod', 'secrets']) writeFileSync(join(g, 'config', `${f}.yml`), 'a\n');
    for (const f of ['prod', 'secrets']) assert.equal((await tryEdit(g, `config/${f}.yml`, {}, env)).code, 2);
    assert.deepEqual(ledger.pendingDecisions(g).map((x) => x.path).sort(), ['config/prod.yml', 'config/secrets.yml']);
  });

  test('a ledger line with no usable path silences nothing and opens nothing', async () => {
    const d = repo();
    question(d);
    ledger.append(d, 'decisions', { id: 'M-1', act: 'grant', status: 'pending', by: 'agent' }, 's1');
    ledger.append(d, 'decisions', { id: 'H-1', status: 'decided', by: 'human', chosen: 'yes', path: 42 }, 's1');
    await say(d, '/devanity allow src/**');
    assert.equal((await tryEdit(d, 'billing/x.py')).code, 2, 'a malformed human record must not switch the guard off');
    assert.match((await say(d, '/devanity pending')).stdout, /^DEVANITY PENDING: 1 question\(s\)[^\n]*\n- G-001: How are refunds computed\?/);
    assert.match((await say(d, '/devanity status')).stdout, /pending decisions: 1; permissions asked: 1\./);
    const start = await run(INJECT, { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: d }), cwd: d, args: ['SessionStart'] });
    assert.match(start.stdout, /Pending human decisions \(1\): G-001/);
  });

  test('a permission declined after it was given is asked again', async () => {
    const d = repo();
    await tryEdit(d, 'billing/x.py', {}, baseEnv({ DEVANITY_AUTONOMOUS: '1' }));
    await say(d, '/devanity allow billing/**');
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 0\./);
    await say(d, '/devanity decide A-billing no');
    assert.equal((await tryEdit(d, 'billing/x.py')).code, 2);
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 1\./);
  });

  test('an unattended session queues each file that asked once, and every surface counts areas the same', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    writeFileSync(join(d, 'billing', 'y.py'), 'a\n');
    for (const f of ['ops/hooks/x.py', 'ops/scripts/x.py', 'billing/x.py', 'billing/x.py', 'billing/y.py']) assert.equal((await tryEdit(d, f, {}, env)).code, 2);
    const asked = ledger.pendingDecisions(d);
    assert.deepEqual(asked.map((x) => x.path).sort(), ['billing/x.py', 'billing/y.py', 'ops/hooks/x.py', 'ops/scripts/x.py'], 'one record per file that asked, once');
    assert.equal(new Set(asked.map((x) => x.id)).size, 4);
    // Three areas: a second area under the same first segment is its own; a second file of one area is not.
    assert.match((await say(d, '/devanity pending')).stdout, /- billing\/\*\*  asked for: billing\/x\.py, billing\/y\.py  /);
    assert.match((await say(d, '/devanity status')).stdout, /permissions asked: 3\./);
    assert.match((await say(d, '/devanity pending')).stdout, /DEVANITY PERMISSIONS ASKED: 3 /);
    const start = await run(INJECT, { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: d }), cwd: d, args: ['SessionStart'] });
    assert.match(start.stdout, /Permissions asked \(3\): /);
  });
});
