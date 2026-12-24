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
    assert.ok(/did not finish within 1\.5 s/.test(out.reason) && out.reason.includes('says nothing about the change'), out.reason);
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

describe('oracle: a node\'s claim is measured over the shared tree only when the tree moved while it lived', () => {
  test('a tree left as the node found it holds nothing of the node\'s: the claim is recorded, never corrected with the session\'s check', async () => {
    const d = await repo();
    await edit(d, 'billing/mod.js'); write(d, 'billing/mod.js', BROKEN);   // the session's own unfinished work
    await nodeStarts(d, 'a3');
    assert.equal(await stop(d, VERIFIED, node('a3')), null, 'the node worked elsewhere');
    const p = ledger.read(d, 'proofs').at(-1);
    assert.equal(p.node, 'a3'); assert.equal(p.measured, null); assert.equal(p.reason, oracle.REASONS.nodeElsewhere);
    assert.equal(events(d, 'false_ready').length, 0);
    assert.equal((await stop(d, 'Still working.')).decision, 'block', 'the node\'s stop paid nothing of the session\'s');
  });

  test('a tree that moved while the node lived is measured, and so is a node whose start left no record', async () => {
    const d = await repo();
    await nodeStarts(d, 'a4');
    await edit(d, 'billing/mod.js', node('a4')); write(d, 'billing/mod.js', BROKEN);
    const out = await stop(d, VERIFIED, node('a4'));
    assert.equal(out && out.decision, 'block');
    assert.ok(out.reason.includes('NOT_VERIFIED: check fails after'), out.reason);

    const e = await repo();
    await edit(e, 'billing/mod.js'); write(e, 'billing/mod.js', BROKEN);
    const unseen = await stop(e, VERIFIED, node('a5'));
    assert.equal(unseen && unseen.decision, 'block', 'no record of the start: measured as before');
  });

  test('the fingerprint is of one tree: a node that began in the session\'s and stops in its own worktree is measured there', async () => {
    const d = await repo();
    write(d, 'billing/mod.js', BROKEN);                     // the session's diff, as the node's start reads it
    await nodeStarts(d, 'a6');
    const wt = fresh('wt');
    assert.equal(git(d, 'worktree', 'add', '-q', '--detach', wt).status, 0);
    write(wt, 'billing/mod.js', BROKEN);                    // the same bytes, written by the node in its own tree
    const r = await run(ORACLE, { cwd: wt, input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's1', cwd: wt,
      agent_transcript_path: join(wt, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: VERIFIED, ...node('a6') }) });
    assert.equal(r.code, 0, r.stderr);
    const out = r.stdout ? JSON.parse(r.stdout) : null;
    assert.equal(out && out.decision, 'block', 'another tree holding the same change is not the tree the node found');
    assert.ok(out.reason.includes('NOT_VERIFIED: check fails after'), out.reason);
  });
});
