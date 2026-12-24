// Tests for what the Stop oracle is given to judge: the time it has, which comes from the one
// place the host reads it, and whose work a subagent's stop answers for. node:test, no
// dependencies; every case spawns the hooks against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const GUARD = join(hooksDir, 'devanity-guard.js');
const ORACLE = join(hooksDir, 'devanity-oracle.js');
const INJECT = join(hooksDir, 'devanity-inject.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));
const oracle = require(ORACLE);

const CHECK = 'node --test billing/mod.test.js';
const MAP = { version: 1, paths: { 'billing/**': { tier: 'high-risk', write: 'oracle', check: CHECK, purpose: 'charges and refunds' } } };
const MOD = 'module.exports = (a, b) => a + b;\n';
const REFACTORED = 'const add = (a, b) => a + b;\nmodule.exports = add;\n';
const BROKEN = 'module.exports = (a, b) => a - b;\n';
const TEST = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-oracle-scope-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'DEVANITY_ORACLE_TIMEOUT_MS', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}
function run(script, { input = '', env, cwd, args = [], timeoutMs = 60000 } = {}) {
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
async function repo() {
  const d = fresh();
  git(d, 'init', '-q');
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));
  mkdirSync(join(d, 'billing'), { recursive: true });
  writeFileSync(join(d, 'billing', 'mod.js'), MOD);
  writeFileSync(join(d, 'billing', 'mod.test.js'), TEST);
  git(d, 'add', '-A'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c');
  await run(INJECT, { args: ['SessionStart'], input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: d, source: 'startup' }), cwd: d });
  return d;
}
const node = (id) => ({ agent_id: id, agent_type: 'general-purpose' });
const edit = (d, rel, who = {}) => run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Edit', tool_input: { file_path: join(d, rel) }, ...who }), cwd: d });
const nodeStarts = (d, id) => run(INJECT, { args: ['SubagentStart'], input: JSON.stringify({ hook_event_name: 'SubagentStart', session_id: 's1', cwd: d, ...node(id) }), cwd: d });
async function stop(d, message, who = null, env) {
  const payload = who
    ? { hook_event_name: 'SubagentStop', agent_transcript_path: join(d, 'nope.jsonl'), ...who }
    : { hook_event_name: 'Stop' };
  const r = await run(ORACLE, { input: JSON.stringify({ session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message, ...payload }), cwd: d, env });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}
const proof = (fields) => 'Done.\n\n```\n' + ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n') + '\n```\n';
const VERIFIED = proof({ check: 'python3 -m unittest', failed_before: 'yes', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 });
const events = (d, kind) => ledger.read(d, 'events').filter((e) => e.kind === kind);
const write = (d, rel, text) => writeFileSync(join(d, rel), text);

describe('oracle: the budget has one owner, the timeout the host is given', () => {
  const cfg = JSON.parse(readFileSync(join(hooksDir, 'hooks.json'), 'utf8')).hooks;
  const host = (event) => cfg[event][0].hooks[0].timeout;

  test('the budget is what the host allows less the time to clean up, and a suite of several minutes fits twice', () => {
    assert.equal(host('Stop'), host('SubagentStop'), 'a node is given the time the session is');
    const ms = oracle.budgetMs({});
    assert.ok(ms < host('Stop') * 1000, 'the oracle answers before the host cancels it and discards what it found');
    assert.ok(host('Stop') * 1000 - ms <= 60000, 'no second number to raise beside the host\'s');
    assert.ok(ms >= 2 * 5 * 60 * 1000, 'a five-minute check runs in the baseline and in the working tree');
  });

  test('the environment shortens the budget and never carries it past the host\'s', () => {
    assert.equal(oracle.budgetMs({ DEVANITY_ORACLE_TIMEOUT_MS: '1500' }), 1500);
    assert.equal(oracle.budgetMs({ DEVANITY_ORACLE_TIMEOUT_MS: String(host('Stop') * 1000 * 10) }), oracle.budgetMs({}));
    assert.equal(oracle.budgetMs({ DEVANITY_ORACLE_TIMEOUT_MS: 'soon' }), oracle.budgetMs({}));
  });

  test('the timeout read is the oracle\'s own entry, wherever it sits, and an entry that cannot be read adds no time', () => {
    const at = (hooks) => { const f = join(fresh('cfg'), 'hooks.json'); writeFileSync(f, JSON.stringify({ hooks })); return f; };
    const other = { hooks: [{ type: 'command', command: 'node other.js', timeout: 900 }] };
    const mine = (timeout) => ({ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/devanity-oracle.js"', timeout }] });
    assert.equal(oracle.budgetMs({}, at({ Stop: [other, mine(60)], SubagentStop: [mine(60)] })), 30000);
    assert.equal(oracle.budgetMs({}, at({ Stop: [other], SubagentStop: [other] })), 120000, 'no entry of its own: the budget the oracle had before');
    assert.equal(oracle.budgetMs({}, join(temp, 'absent.json')), 120000);
    assert.equal(oracle.budgetMs({}, at({ Stop: [mine('soon')], SubagentStop: [mine(900)] })), 120000);
  });

  test('a check that outlives the budget is told as that: the time it had, and that the change was not measured', async () => {
    const d = fresh();
    git(d, 'init', '-q');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node -e "setTimeout(()=>{},60000)"' } } }));
    writeFileSync(join(d, 'mod.js'), MOD);
    git(d, 'add', '-A'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c');
    write(d, 'mod.js', REFACTORED);
    const out = await stop(d, VERIFIED, null, baseEnv({ DEVANITY_ORACLE_TIMEOUT_MS: '1500' }));
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes('NOT_VERIFIED: timeout'), out.reason);
    assert.ok(/did not finish within 1\.5 s/.test(out.reason) && out.reason.includes('the change was not measured'), out.reason);
  });
});

describe('oracle: a write on an oracle is owed by who made it', () => {
  test('a node that wrote nothing is not stopped for the session\'s write, and does not spend the session\'s one call', async () => {
    const d = await repo();
    await edit(d, 'billing/mod.js'); write(d, 'billing/mod.js', REFACTORED);
    assert.equal(await stop(d, 'READY', node('a1')), null, 'the write is the session\'s');
    assert.equal(events(d, 'proof_owed').length, 0);
    const out = await stop(d, 'Refactored the adder.');
    assert.equal(out && out.decision, 'block', 'the session still answers for its own write');
    assert.ok(out.reason.includes('billing/mod.js'), out.reason);
  });

  test('a node is stopped once for its own write; unpaid, the session answers for it too', async () => {
    const d = await repo();
    await edit(d, 'billing/mod.js', node('a2')); write(d, 'billing/mod.js', REFACTORED);
    assert.equal(events(d, 'oracle_write').at(-1).node, 'a2');
    assert.equal(await stop(d, 'Nothing of mine here.', node('a9')), null, 'another node\'s write is not this one\'s debt');
    const out = await stop(d, 'Refactored the adder.', node('a2'));
    assert.equal(out && out.decision, 'block');
    assert.equal(events(d, 'proof_owed').at(-1).node, 'a2');
    assert.equal(await stop(d, 'Refactored the adder.', node('a2')), null, 'asked once');
    const session = await stop(d, 'The node refactored the adder.');
    assert.equal(session && session.decision, 'block', 'a node\'s unpaid write is the session\'s to answer');
  });
});

describe('oracle: a node\'s claim in a tree it shares with the session is measured over all of it', () => {
  // Pinned from a design that was tried and refuted: a fingerprint of the change taken at the node's
  // start, and a claim recorded unmeasured when the stop found it unchanged. An ignored file, an index
  // flag, a file mode and a start record appended from a shell all moved the tree without moving it.
  test('a node that found the session\'s change failing and touched nothing is corrected with the tree\'s check', async () => {
    const d = await repo();
    await edit(d, 'billing/mod.js'); write(d, 'billing/mod.js', BROKEN);
    await nodeStarts(d, 'a3');
    const out = await stop(d, VERIFIED, node('a3'));
    assert.equal(out && out.decision, 'block');
    assert.ok(out.reason.includes('NOT_VERIFIED: check fails after'), out.reason);
    assert.equal(ledger.read(d, 'proofs').at(-1).measured, true);
  });

  test('what git does not list still counts: a file the repository ignores, written by the node, fails its claim', async () => {
    const d = fresh();
    git(d, 'init', '-q');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'src/**': { tier: 'normal', check: 'node --test src/a.test.js' } } }));
    writeFileSync(join(d, '.gitignore'), 'dist/\n');
    mkdirSync(join(d, 'src'));
    write(d, 'src/a.js', "let f = () => 3; try { f = require('../dist/a.js'); } catch (e) { /* not built */ }\nmodule.exports = f;\n");
    write(d, 'src/a.test.js', "const t=require('node:test');const a=require('node:assert');t('three',()=>a.equal(require('./a.js')(),3));\n");
    git(d, 'add', '-A'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c');
    await run(INJECT, { args: ['SessionStart'], input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: d, source: 'startup' }), cwd: d });
    write(d, 'src/b.js', 'module.exports = 1;\n');           // the session's own change, so there is a diff to measure
    await nodeStarts(d, 'a4');
    mkdirSync(join(d, 'dist')); write(d, 'dist/a.js', 'module.exports = () => 4;\n');
    const out = await stop(d, VERIFIED, node('a4'), baseEnv({ DEVANITY_GUARDS: 'on' }));
    assert.equal(out && out.decision, 'block');
    assert.ok(out.reason.includes('NOT_VERIFIED: check fails after'), out.reason);
  });
});
