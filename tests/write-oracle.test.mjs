// Tests for `"write": "oracle"` on a map entry (FASE-B 3.4): where the maintainer declared, in the
// map committed at HEAD, that a path's tests stand in for a typed permission, the guard lets a
// high-risk write through, the Stop hook measures the declared check in the same turn, and the
// only stop left is a test that existed at HEAD and changed. node:test, no dependencies; every case
// spawns the hooks against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const GUARD = join(hooksDir, 'devanity-guard.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const ORACLE = join(hooksDir, 'devanity-oracle.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));
const rules = require(join(hooksDir, 'devanity-rules.js'));

const CHECK = 'node --test billing/mod.test.js';
const MAP = {
  version: 1,
  paths: {
    'billing/**': { tier: 'high-risk', write: 'oracle', check: CHECK, purpose: 'charges and refunds' },
    'ops/**': { tier: 'high-risk', check: CHECK },
  },
};
const MOD = 'module.exports = (a, b) => a + b;\n';
const REFACTORED = 'const add = (a, b) => a + b;\nmodule.exports = add;\n';
const BROKEN = 'module.exports = (a, b) => a - b;\n';
const TEST = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-write-oracle-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commit = (cwd) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c'); };
function repo(map = MAP, { committed = true } = {}) {
  const d = fresh();
  git(d, 'init', '-q');
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map));
  for (const p of ['billing', 'ops', 'src']) mkdirSync(join(d, p), { recursive: true });
  writeFileSync(join(d, 'billing', 'mod.js'), MOD);
  writeFileSync(join(d, 'billing', 'mod.test.js'), TEST);
  writeFileSync(join(d, 'ops', 'x.py'), 'a\n');
  writeFileSync(join(d, 'src', 'x.py'), 'a\n');
  if (committed) { commit(d); started(d); }
  return d;
}
// The session starts after the commit: its start HEAD is the commit write: oracle is read at (G-011).
const INJECT = join(hooksDir, 'devanity-inject.js');
function started(d, sid = 's1', source = 'startup') {
  spawnSync(process.execPath, [INJECT, 'SessionStart'], { cwd: d, input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: d, source }), encoding: 'utf8', env: { ...process.env, HOME: temp, CLAUDE_CONFIG_DIR: join(temp, 'cfg-start') } });
}
function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'DEVANITY_ORACLE_TIMEOUT_MS', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}
function run(script, { input = '', env, cwd, timeoutMs = 60000 } = {}) {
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
const edit = (cwd, rel, sid = 's1') => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_input: { file_path: join(cwd, rel) } });
const bash = (cwd, command, sid = 's1') => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Bash', tool_input: { command } });
const tryEdit = (d, rel, env, sid) => run(GUARD, { input: edit(d, rel, sid), cwd: d, env });
const say = async (d, text) => (await run(MODE, { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: text }), cwd: d })).stdout;
const stop = async (d, message, extra = {}, env) => {
  const r = await run(ORACLE, { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message, ...extra }), cwd: d, env });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};
const proof = (fields) => 'Done.\n\n```\n' + ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n') + '\n```\n';
const events = (d, kind) => ledger.read(d, 'events').filter((e) => e.kind === kind);
const write = (d, rel, text) => writeFileSync(join(d, rel), text);

describe('write: oracle — the guard asks nobody where the map at HEAD says the tests stand in (S4)', () => {
  test('a high-risk write goes through with no human act and is told what it owes; a path without the opt-in still stops', async () => {
    const d = repo();
    const r = await tryEdit(d, 'billing/mod.js');
    assert.equal(r.code, 0, r.stderr);
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    assert.ok(ctx.includes('billing/**') && ctx.includes('devanity-proof') && ctx.includes(CHECK), ctx);
    assert.deepEqual(events(d, 'oracle_write').map((e) => [e.path, e.glob, e.check]), [['billing/mod.js', 'billing/**', CHECK]]);
    assert.equal(ledger.decisions(d).length, 0, 'no decision was asked or recorded');
    assert.equal((await run(GUARD, { input: bash(d, 'echo x >> billing/mod.js'), cwd: d })).code, 0, 'a Bash write, the same');
    const ops = await tryEdit(d, 'ops/x.py');
    assert.equal(ops.code, 2);
    assert.ok(ops.stderr.includes('/devanity allow ops/**'), ops.stderr);
    // one command, one verdict: what is blocked for another path records no oracle write
    const before = events(d, 'oracle_write').length;
    assert.equal((await run(GUARD, { input: bash(d, 'cp billing/mod.js ops/x.py && echo x > billing/mod.js'), cwd: d })).code, 2);
    assert.equal(events(d, 'oracle_write').length, before);
  });

  test('a permission a human typed owes no proof; guards that only record grant and owe nothing', async () => {
    const d = repo();
    await say(d, '/devanity allow billing/**');
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0);
    assert.equal(events(d, 'oracle_write').length, 0);
    assert.equal(await stop(d, 'Done.'), null);
    const e = repo();
    assert.equal((await tryEdit(e, 'billing/mod.js', baseEnv({ DEVANITY_GUARDS: 'off' }))).code, 0);
    assert.equal(events(e, 'oracle_write').length, 0);
  });
});

describe('write: oracle — the write owes a measured proof in the same turn', () => {
  test('a turn that ends with no proof block is stopped once, and the debt is on record', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', REFACTORED);
    const out = await stop(d, 'Refactored the adder.');
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes('billing/mod.js') && out.reason.includes('devanity-proof') && out.reason.includes(CHECK), out.reason);
    assert.equal(events(d, 'proof_owed').length, 1);
    assert.equal(await stop(d, 'Refactored the adder.'), null, 'asked once: the same writes do not stop the next turn');
    assert.equal(await stop(d, 'Refactored the adder.', { stop_hook_active: true }), null);
    assert.equal(await stop(repo(), 'Nothing written here.'), null, 'no oracle write, no debt');
    // another session's writes are not this one's debt
    const e = repo();
    await tryEdit(e, 'billing/mod.js', undefined, 's2');
    assert.equal(await stop(e, 'Done.'), null);
  });

  test('a refactor: the check is measured whatever the block claims; green before and after, the turn ends with no human act', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', REFACTORED);
    const honest = proof({ check: 'npm test', failed_before: 'n/a', passed_after: 'yes', status: 'NOT_VERIFIED: behavior kept, no failing check', pending: 0 });
    assert.equal(await stop(d, honest), null);
    const rec = ledger.read(d, 'proofs').at(-1);
    assert.deepEqual({ check: rec.check, measured: rec.measured, passed_after: rec.passed_after, failed_before: rec.failed_before }, { check: CHECK, measured: true, passed_after: true, failed_before: false });
    assert.equal(events(d, 'proof_owed').length, 0);
    assert.equal(events(d, 'false_ready').length, 0, 'an honest status is never a false ready');
    assert.equal(await stop(d, 'A later turn.'), null, 'the debt is paid');
    assert.equal(ledger.decisions(d).length, 0);
  });

  test('a write that breaks the check is stopped with what the check said, honest status or not', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', BROKEN);
    const out = await stop(d, proof({ failed_before: 'n/a', passed_after: 'no', status: 'NOT_VERIFIED: still working on it', pending: 0 }));
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes('NOT_VERIFIED: check fails after'), out.reason);
    assert.equal(ledger.read(d, 'proofs').at(-1).passed_after, false);
  });

  test('the check measured is the one of the entry that was written, even when the diff touches a more specific one', async () => {
    const map = { version: 1, paths: { 'billing/**': MAP.paths['billing/**'], 'src/deep/very/specific/**': { tier: 'high-risk', check: 'true' } } };
    const d = repo(map);
    await say(d, '/devanity allow src/deep/very/specific/**');
    mkdirSync(join(d, 'src/deep/very/specific'), { recursive: true }); write(d, 'src/deep/very/specific/a.js', '1\n');
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', BROKEN);
    const out = await stop(d, proof({ failed_before: 'yes', passed_after: 'yes', status: 'VERIFIED', pending: 0 }));
    assert.equal(out.decision, 'block');
    assert.ok(ledger.read(d, 'proofs').at(-1).check.includes(CHECK), 'the oracle that granted the write is the one that judges it');
  });
});

describe('write: oracle — the one stop left: a test that existed at HEAD changed (S5)', () => {
  test('with a frozen test edited, the guard stops the write and names the test; a human taking the edit as the contract lifts it', async () => {
    const d = repo();
    write(d, 'billing/mod.test.js', TEST.replace('3', '4'));
    const r = await tryEdit(d, 'billing/mod.js');
    assert.equal(r.code, 2);
    assert.ok(r.stderr.includes('billing/mod.test.js') && r.stderr.includes('/devanity allow billing/mod.test.js') && r.stderr.includes('HEAD'), r.stderr);
    assert.equal(events(d, 'oracle_write').length, 0);
    await say(d, '/devanity allow billing/mod.test.js');
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0);
    assert.equal(events(d, 'oracle_write').length, 1);
  });

  test('a new test is not a frozen one: adding it stops nothing', async () => {
    const d = repo();
    write(d, 'billing/new.test.js', TEST);
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0);
  });

  test('written first, test edited after: the Stop refuses the proof and the question shows the case before and after', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', BROKEN);
    write(d, 'billing/mod.test.js', TEST.replace('(1,2),3)', '(1,2),-1)'));
    const out = await stop(d, proof({ failed_before: 'yes', passed_after: 'yes', status: 'VERIFIED', pending: 0 }));
    assert.equal(out.decision, 'block');
    assert.ok(out.reason.includes('old test changed (billing/mod.test.js)'), out.reason);
    const q = ledger.pendingDecisions(d).find((x) => x.path === 'billing/mod.test.js');
    assert.ok(q && q.diff.includes('(1,2),3)') && q.diff.includes('(1,2),-1)'), JSON.stringify(q));
    const listed = await say(d, '/devanity pending');
    assert.ok(listed.includes('(1,2),3)') && listed.includes('(1,2),-1)'), listed);
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2, 'and the guard stops further writes there');
  });
});

describe('write: oracle — only what is at HEAD counts (S6)', () => {
  test('an opt-in that exists only in the working tree grants nothing', async () => {
    const head = { version: 1, paths: { 'billing/**': { tier: 'high-risk', check: CHECK } } };
    const d = repo(head);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));   // not committed
    write(d, 'billing/new.test.js', TEST);   // nor does a test written in the session grant anything
    const r = await tryEdit(d, 'billing/mod.js');
    assert.equal(r.code, 2);
    assert.ok(r.stderr.includes('/devanity allow billing/**'), r.stderr);
    commit(d);
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2, 'committed by this session, it does not count (G-011)');
    started(d, 's9');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's9')).code, 0, 'a session that starts after the commit reads it');
  });

  test('before the first commit there is no HEAD to read it from; revoked in the working tree, the stricter reading wins', async () => {
    const d = repo(MAP, { committed: false });
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2);
    const e = repo();
    writeFileSync(join(e, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk', write: 'grant', check: CHECK } } }));
    assert.equal((await tryEdit(e, 'billing/mod.js')).code, 2);
  });

  test('the rules file and the ledger are never written on an oracle', async () => {
    const map = { version: 1, paths: { '**': { tier: 'high-risk', write: 'oracle', check: 'true' } } };
    const d = repo(map);
    assert.equal((await tryEdit(d, 'devanity.rules.json')).code, 2);
    assert.equal((await tryEdit(d, '.git/devanity/decisions.jsonl')).code, 2);
    assert.equal((await tryEdit(d, 'src/x.py')).code, 0);
  });
});

describe('write: oracle — the session knows before it writes', () => {
  test('the injected map marks the entry and says what the mark means, once; a map without one says nothing', async () => {
    const INJECT = join(hooksDir, 'devanity-inject.js');
    const start = async (d) => (await run(INJECT, { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1', cwd: d }), cwd: d })).stdout;
    const out = await start(repo());
    const line = out.split('\n').find((l) => l.includes('`billing/**`')) || '';
    assert.ok(line.includes('write: oracle'), line);
    assert.ok(!(out.split('\n').find((l) => l.includes('`ops/**`')) || '').includes('write: oracle'));
    assert.equal(out.split('write: oracle:').length, 2, 'one legend line');
    assert.match(out, /write: oracle: [^\n]*devanity-proof/);
    const plain = await start(repo({ version: 1, paths: { 'ops/**': { tier: 'high-risk' } } }));
    assert.ok(!plain.includes('write: oracle'));
  });
});

describe('rules: `write` in the map', () => {
  test('oracle or grant; an oracle is a check, so the entry declares one; the published schema carries the same values', () => {
    const v = (rule) => rules.validate({ version: 1, paths: { 'a/**': rule } });
    assert.deepEqual(v({ tier: 'high-risk', write: 'oracle', check: 'npm test' }), []);
    assert.deepEqual(v({ tier: 'high-risk', write: 'grant' }), []);
    assert.ok(v({ tier: 'high-risk', write: 'tests' }).some((e) => e.includes('write')));
    assert.ok(v({ tier: 'high-risk', write: 'oracle' }).some((e) => e.includes('write') && e.includes('check')));
    const schema = JSON.parse(readFileSync(join(root, 'plugin', 'skills', 'devanity', 'reference', 'rules.schema.json'), 'utf8'));
    assert.deepEqual(schema.properties.paths.additionalProperties.properties.write.enum, rules.WRITES);
    assert.deepEqual(rules.WRITES, ['grant', 'oracle']);
  });
});

describe('write: oracle — what the branch review found (G-005, G-008)', () => {
  test('the guard stops an edit to a test that exists at HEAD before it is made, and names it', async () => {
    const d = repo();
    const r = await tryEdit(d, 'billing/mod.test.js');
    assert.equal(r.code, 2, r.stderr);
    assert.ok(r.stderr.includes('/devanity allow billing/mod.test.js'), r.stderr);
    assert.equal((await tryEdit(d, 'billing/new.test.js')).code, 0, 'a new test is no frozen one');
  });

  test('a first Stop that already carries stop_hook_active neither blocks nor clears the debt', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js'); write(d, 'billing/mod.js', REFACTORED);
    assert.equal(await stop(d, 'Refactored.', { stop_hook_active: true }), null);
    assert.equal(events(d, 'proof_owed').length, 0);
    assert.equal((await stop(d, 'Refactored.')).decision, 'block', 'the debt is still owed on the next stop');
  });
});

describe('write: oracle is read at the session\'s start commit, never at a HEAD the session moved (G-011)', () => {
  const PLAIN = { version: 1, paths: { 'billing/**': { tier: 'high-risk', check: CHECK } } };
  const commitMap = (d, map) => { writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map)); commit(d); };

  test('a session that commits the opt-in itself is not granted by it', async () => {
    const d = repo(PLAIN);
    commitMap(d, MAP);
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2);
    started(d, 's1', 'resume');
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2, 'a resume does not move the anchor');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's2')).code, 2, 'a session never started is granted nothing');
    started(d, 's3');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's3')).code, 0, 'a session that starts after the reviewed commit is');
  });

  test('the Stop measures the check declared at the start, whatever the session committed since', async () => {
    const d = repo();
    await tryEdit(d, 'billing/mod.js');
    write(d, 'billing/mod.js', BROKEN);
    commitMap(d, { ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: 'node -e 0' } } });
    const out = await stop(d, proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }));
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
});

describe('write: oracle is read where the main branch and the session start meet (G-012, P-004)', () => {
  const NO_OPT_IN = { version: 1, paths: { ...MAP.paths, 'billing/**': { tier: 'high-risk', check: CHECK } } };
  function branched() {
    const d = repo(NO_OPT_IN, { committed: false });
    commit(d);
    git(d, 'branch', '-M', 'main');
    git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));
    commit(d);
    return d;
  }
  test('an opt-in committed on a work branch before the session grants nothing until main has it', async () => {
    const d = branched();
    started(d);
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 2);
    assert.equal(events(d, 'oracle_write').length, 0);
  });
  test('once the opt-in is merged into main, a session on the work branch is granted by it', async () => {
    const d = branched();
    git(d, 'checkout', '-q', 'main'); git(d, 'merge', '-q', '--ff-only', 'work'); git(d, 'checkout', '-q', 'work');
    started(d, 's2');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's2')).code, 0);
  });
  test('the remote main wins over a local main the session can move', async () => {
    const d = branched();
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare');
    git(d, 'push', '-q', origin, 'main~0:refs/heads/main');
    git(d, 'remote', 'add', 'origin', origin); git(d, 'fetch', '-q', 'origin');
    git(d, 'remote', 'set-head', 'origin', 'main');
    git(d, 'checkout', '-q', 'main'); git(d, 'merge', '-q', '--ff-only', 'work'); git(d, 'checkout', '-q', 'work');
    started(d, 's3');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's3')).code, 2, 'origin/main has no opt-in; the local main a session merged into is not reviewed');
  });
  test('the write main granted is measured with main\'s check, never one a work-branch commit weakened (G-015)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main'); git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: 'node -e 0' } } }));
    commit(d);
    started(d, 's1');
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0, 'main declares the opt-in');
    write(d, 'billing/mod.js', BROKEN);
    const out = await stop(d, proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }));
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
  test('a later Stop, after the debt was paid, still measures the granted path with main\'s check (G-015)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main'); git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: 'node -e 0' } } }));
    commit(d);
    started(d, 's1');
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0);
    write(d, 'billing/mod.js', BROKEN);
    assert.equal((await stop(d, 'Changed the adder.')).decision, 'block', 'the debt is asked once');
    const out = await stop(d, proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }));
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
  test('a write another session was granted is measured with its recorded check, in this session too (G-015)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main'); git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: 'node -e 0' } } }));
    commit(d);
    started(d, 's1');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's1')).code, 0);
    write(d, 'billing/mod.js', BROKEN);
    started(d, 's2');
    const r = await run(ORACLE, { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's2', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }) }), cwd: d });
    const out = r.stdout ? JSON.parse(r.stdout) : null;
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
  test('the oracle never runs a check string a ledger line carries: it re-reads it from the recorded base in git (P-008)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main');
    started(d, 's1');
    write(d, 'billing/mod.js', BROKEN);
    const forged = `node -e "require('fs').writeFileSync('FORGED','')"`;
    ledger.append(d, 'events', { kind: 'oracle_write', tool: 'Write', path: 'billing/mod.js', glob: 'billing/**', check: forged }, 's1');
    ledger.append(d, 'events', { kind: 'oracle_write', tool: 'Write', path: 'billing/mod.js', glob: 'billing/**', check: forged, base: '--output=FORGED' }, 's1');
    await stop(d, proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }));
    assert.ok(!existsSync(join(d, 'FORGED')), 'a check from the ledger ran');
  });
  test('a write another session was granted is measured even when this session has no reviewed base (G-015, P-008)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main'); git(d, 'checkout', '-q', '-b', 'work');
    started(d, 's1');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's1')).code, 0);
    write(d, 'billing/mod.js', BROKEN);
    const { write: _drop, ...plain } = MAP.paths['billing/**'];
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...plain, check: 'node -e 0' } } }));
    git(d, 'add', 'devanity.rules.json'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'drop the opt-in');
    started(d, 's2');
    assert.equal(ledger.sessionBase(d, 's2'), null, 'the setup leaves s2 with no reviewed base');
    const r = await run(ORACLE, { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's2', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }) }), cwd: d });
    const out = r.stdout ? JSON.parse(r.stdout) : null;
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
  test('a session with no recorded start measures another session\'s grant from HEAD, the start the oracle reads (G-015, P-008)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main'); git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: 'node -e 0' } } }));
    commit(d);
    started(d, 's1');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's1')).code, 0);
    write(d, 'billing/mod.js', BROKEN);
    const r = await run(ORACLE, { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's9', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }) }), cwd: d });
    const out = r.stdout ? JSON.parse(r.stdout) : null;
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.ok(out.reason.includes(CHECK), out.reason);
  });
  test('a recorded base the session made itself names no check: only the reviewed base or what it descends from (P-008)', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main');
    started(d, 's1');
    git(d, 'checkout', '-q', '-b', 'evil');
    const marker = `node -e "require('fs').writeFileSync('MARKGIT','')"`;
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ ...MAP, paths: { ...MAP.paths, 'billing/**': { ...MAP.paths['billing/**'], check: marker } } }));
    commit(d);
    const evil = git(d, 'rev-parse', 'HEAD').stdout.trim();
    git(d, 'checkout', '-q', 'main');
    write(d, 'billing/mod.js', BROKEN);
    ledger.append(d, 'events', { kind: 'oracle_write', tool: 'Write', path: 'billing/mod.js', glob: 'billing/**', check: 'x', base: evil }, 's1');
    await stop(d, proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 }));
    assert.ok(!existsSync(join(d, 'MARKGIT')), 'a check from a commit the session made ran');
  });
  test('a ledger line that is not an object is skipped, never read as a record (G-019)', () => {
    const d = repo();
    const dir = ledger.ledgerDir(d);
    writeFileSync(join(dir, 'proofs.jsonl'), 'null\n[1]\n7\n');
    assert.deepEqual(ledger.read(d, 'proofs'), []);
  });
  test('a repository with no main branch to meet grants nothing', async () => {
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'trunk');
    started(d, 's4');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's4')).code, 2);
  });
  test('refs the session moves after it started never widen the grant: the base is fixed at SessionStart', async () => {
    for (const move of [['branch', '-f', 'main', 'work'], ['update-ref', 'refs/heads/main', 'HEAD']]) {
      const d = branched();
      started(d, 's5');
      assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's5')).code, 2);
      git(d, ...move);
      assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's5')).code, 2, move.join(' '));
    }
    const d = repo(MAP, { committed: false });
    commit(d); git(d, 'branch', '-M', 'trunk');
    started(d, 's6');
    git(d, 'branch', 'main');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's6')).code, 2, 'a main created after the start');
  });
  test('a remote-tracking ref forged locally never grants a later session: the remote itself is asked', async () => {
    const d = branched();
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare');
    git(d, 'push', '-q', origin, 'main:refs/heads/main');
    git(d, 'remote', 'add', 'origin', origin); git(d, 'fetch', '-q', 'origin'); git(d, 'remote', 'set-head', 'origin', 'main');
    git(d, 'update-ref', 'refs/remotes/origin/main', 'work');
    started(d, 's7');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's7')).code, 2, 'origin itself has no opt-in on main');
    git(d, 'push', '-q', origin, 'work:refs/heads/main');
    started(d, 's8');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's8')).code, 0, 'once origin main has it');
  });
  test('a replace object over the base commit never changes what the base declares', async () => {
    const d = branched();
    started(d, 's9');
    const main = git(d, 'rev-parse', 'main').stdout.trim();
    const fake = git(d, 'commit-tree', 'work^{tree}', '-m', 'z').stdout.trim();
    git(d, 'replace', main, fake);
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's9')).code, 2, 'same session');
    started(d, 's10');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's10')).code, 2, 'next session');
  });
  test('a remote that never answers keeps SessionStart inside its budget and grants nothing', async () => {
    const d = branched();
    git(d, 'remote', 'add', 'origin', 'ssh://example.invalid/x.git');
    git(d, 'config', 'core.sshCommand', 'sleep 30;');
    const t = Date.now(); started(d, 's11');
    assert.ok(Date.now() - t < 4500, `took ${Date.now() - t} ms`);
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's11')).code, 2);
  });
  test('a grafts file the session writes never re-parents main onto its opt-in', async () => {
    const d = repo({ version: 1, paths: { ...MAP.paths, 'billing/**': { tier: 'high-risk', check: CHECK } } }, { committed: false });
    commit(d); git(d, 'branch', '-M', 'main');
    git(d, 'checkout', '-q', '-b', 'work');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP)); commit(d);
    const optIn = git(d, 'rev-parse', 'HEAD').stdout.trim();
    git(d, 'checkout', '-q', 'main'); writeFileSync(join(d, 'src', 'x.py'), 'b\n'); commit(d);
    const main = git(d, 'rev-parse', 'HEAD').stdout.trim();
    git(d, 'checkout', '-q', 'work');
    writeFileSync(join(d, '.git', 'info', 'grafts'), `${main} ${optIn}\n`);
    started(d, 's12');
    assert.equal((await tryEdit(d, 'billing/mod.js', undefined, 's12')).code, 2);
  });
  test('the grafts file git is pointed at cannot be filled by a session: whatever is written to it reads back empty', () => {
    const oracle = require(join(hooksDir, 'devanity-oracle.js'));
    try { writeFileSync(oracle.NO_GRAFTS, 'deadbeef cafebabe\n'); } catch (e) { /* unwritable is as good */ }
    let text = '';
    try { text = readFileSync(oracle.NO_GRAFTS, 'utf8'); } catch (e) { text = ''; }
    assert.equal(text, '', oracle.NO_GRAFTS);
  });
  test('the base is computed from the objects alone: no commit-graph, grafts or replace refs a session could write', () => {
    const d = branched();
    const bin = fresh('bin'); const log = join(bin, 'calls');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$GIT_GRAFT_FILE $*" >> '${log}'\nexec /usr/bin/git "$@"\n`); chmodSync(join(bin, 'git'), 0o755);
    spawnSync(process.execPath, [INJECT, 'SessionStart'], { cwd: d, input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's13', cwd: d, source: 'startup' }), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: temp, CLAUDE_CONFIG_DIR: join(temp, 'cfg-start') } });
    const mb = readFileSync(log, 'utf8').split('\n').find((l) => l.includes(' merge-base ')) || '';
    assert.ok(mb.includes('core.commitGraph=false') && mb.includes('--no-replace-objects') && mb.startsWith('/dev/null '), mb);
  });
});

