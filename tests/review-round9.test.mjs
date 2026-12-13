// Tests for the full review of FASE-B after #57 (round 9): each case is a promise of
// docs/evolution/FASE-B.md the branch broke or left out, written before its fix. node:test, no
// dependencies; every case spawns the hooks against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, chmodSync, rmSync, linkSync } from 'node:fs';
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
const INJECT = join(hooksDir, 'devanity-inject.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));

const CHECK = 'node --test billing/mod.test.js';
const MAP = {
  version: 1,
  paths: {
    'billing/**': { tier: 'high-risk', write: 'oracle', check: CHECK, purpose: 'charges and refunds' },
    'ops/**': { tier: 'high-risk', check: CHECK },
    'src/**': { tier: 'normal' },
  },
};
const MOD = 'module.exports = (a, b) => a + b;\n';
const TEST = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-round9-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commit = (cwd) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c'); };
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
const startSession = (d, sid = 's1') => run(INJECT, { args: ['SessionStart'], input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: d, source: 'startup' }), cwd: d });
async function repo(map = MAP, { start = true } = {}) {
  const d = fresh();
  git(d, 'init', '-q');
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map));
  for (const p of ['billing', 'ops', 'src']) mkdirSync(join(d, p), { recursive: true });
  writeFileSync(join(d, 'billing', 'mod.js'), MOD);
  writeFileSync(join(d, 'billing', 'mod.test.js'), TEST);
  writeFileSync(join(d, 'ops', 'x.py'), 'a\n');
  writeFileSync(join(d, 'src', 'x.py'), 'a\n');
  commit(d);
  if (start) await startSession(d);
  return d;
}
const edit = (cwd, rel, sid = 's1') => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_input: { file_path: join(cwd, rel) } });
const tryEdit = (d, rel, sid, env) => run(GUARD, { input: edit(d, rel, sid), cwd: d, env });
const say = async (d, text, env) => (await run(MODE, { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: text }), cwd: d, env })).stdout;
const stop = async (d, message, sid = 's1') => {
  const r = await run(ORACLE, { input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message }), cwd: d });
  assert.equal(r.code, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
};
const proof = (fields) => 'Done.\n\n```\n' + ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n') + '\n```\n';
const VERIFIED = proof({ check: CHECK, failed_before: 'yes', passed_after: 'yes', status: 'VERIFIED' });
const events = (d, kind) => ledger.read(d, 'events').filter((e) => e.kind === kind);
const change = (d, scope, id = 'C-1', extra = {}) => ledger.append(d, 'contracts', { id, phase: 'EXECUTE', intent: 'retries', scope, proof: 'npm test', ...extra }, 's1');
const head = (d) => git(d, 'rev-parse', 'HEAD').stdout.trim();
const contextOf = (stdout) => { try { return JSON.parse(stdout).hookSpecificOutput.additionalContext || ''; } catch (e) { return stdout; } };

describe('the session-start anchor never falls back to a HEAD the session moved (review 12, 17)', () => {
  test('the guard records the start on the first tool call when SessionStart did not, before anything the session runs', async () => {
    const d = await repo(MAP, { start: false });
    const at = head(d);
    assert.equal((await tryEdit(d, 'src/x.py', 'g1')).code, 0);
    assert.equal(ledger.sessionHead(d, 'g1'), at);
    assert.equal(ledger.sessionHead(d, 'g1', { granting: true }), null, 'inferred: it measures, it never grants');
    assert.equal(events(d, 'session_start')[0].inferred, true, 'the record is the trace');
  });

  test('a session that commits a swapped check after its first tool call is measured with the check of its start', async () => {
    const d = await repo(MAP, { start: false });
    await tryEdit(d, 'src/x.py', 'zz');
    const swapped = JSON.parse(JSON.stringify(MAP)); swapped.paths['billing/**'].check = 'true';
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(swapped));
    writeFileSync(join(d, 'billing', 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    commit(d);
    writeFileSync(join(d, 'billing', 'mod.js'), 'module.exports = (a, b) => a * b;\n');
    await stop(d, VERIFIED, 'zz');
    assert.equal(ledger.read(d, 'proofs').at(-1).check, CHECK);
  });
});

describe('the order of §3.3: the oracle answers before an approved scope (review 14)', () => {
  test('`go` on another area does not switch off a path the map says is write: oracle', async () => {
    const d = await repo();
    assert.equal((await tryEdit(d, 'billing/mod.js')).code, 0);
    change(d, 'ops/**');
    await say(d, '/devanity go');
    const r = await tryEdit(d, 'billing/mod.js');
    assert.equal(r.code, 0, r.stderr);
    assert.equal((await tryEdit(d, 'src/x.py')).code, 2, 'the ceiling still holds for a path no oracle covers');
  });
});

describe('a risk acceptance expires: it is never a principle, never signed in a batch (review 1, 15)', () => {
  const acceptance = (id, extra = {}) => ({ id, status: 'pending', by: 'agent', kind: 'human', decide_kind: 'acceptance', question: 'Accept the residual risk?', axis: 'billing/** × residual', rule: 'the residual caller-coverage risk is accepted until 2027-01-31.', options: 'accept → x; also decides y · decline → z; also decides w', recommendation: 'accept, p=0.7', ...extra });
  test('`decide` records the acceptance in the ledger and writes nothing into the map', async () => {
    const d = await repo();
    const before = readFileSync(join(d, 'devanity.rules.json'), 'utf8');
    ledger.append(d, 'decisions', acceptance('G-9'), 's1');
    const out = await say(d, '/devanity decide G-9 accept');
    assert.match(out, /DEVANITY DECISION RECORDED: G-9 = accept/);
    assert.match(out, /acceptance/i);
    assert.ok(!/Written to the map/.test(out), out);
    assert.equal(readFileSync(join(d, 'devanity.rules.json'), 'utf8'), before, 'the map is untouched');
  });

  test('`/devanity accept` leaves a provisional acceptance pending and names its own line', async () => {
    const d = await repo();
    ledger.append(d, 'decisions', acceptance('G-8', { provisional: true }), 's1');
    ledger.append(d, 'decisions', { id: 'G-7', status: 'pending', by: 'agent', kind: 'human', decide_kind: 'rule', provisional: true, question: 'q', options: 'yes → a · no → b', recommendation: 'yes' }, 's1');
    const out = await say(d, '/devanity accept');
    const byId = Object.fromEntries(ledger.decisions(d).map((x) => [x.id, x]));
    assert.equal(byId['G-7'].status, 'decided');
    assert.equal(byId['G-8'].status, 'pending', 'a risk is signed one by one');
    assert.ok(out.includes('/devanity decide G-8'), out);
  });
});

describe('what the ledger measures (review 2, 3; §9 signals)', () => {
  test('permissions are never principle candidates; repeated permissions on one area are counted', async () => {
    const d = await repo();
    for (const g of ['ops/a/**', 'ops/b/**', 'ops/c/**']) await say(d, `/devanity allow ${g}`);
    assert.deepEqual(ledger.stats(d).principles.candidates, [], 'three permissions under one area are no principle candidate');
    for (let i = 0; i < 3; i++) await say(d, '/devanity allow ops/**');
    const s = ledger.stats(d);
    assert.deepEqual(s.grants_repeated, [{ area: 'ops/**', count: 6 }]);
  });

  test('human acts per closed change, by act', async () => {
    const d = await repo();
    change(d, 'ops/**');
    await say(d, '/devanity go');
    await say(d, '/devanity allow src/**');
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    assert.deepEqual(ledger.stats(d).acts_per_change, { closed_changes: 1, decide: 0, accept: 0, allow: 1, go: 1 });
  });

  test('scope declared and never touched is counted (the B-4 review trigger, FASE-B §6)', async () => {
    const d = await repo();
    change(d, 'billing/**, ops/**, src/**');
    writeFileSync(join(d, 'billing', 'mod.js'), 'module.exports = (a, b) => b + a;\n');
    await stop(d, proof({ check: CHECK, failed_before: 'n/a', passed_after: 'yes', status: 'NOT_VERIFIED: refactor', contract: 'C-1' }));
    assert.equal(ledger.read(d, 'proofs').at(-1).untouched, 2, 'ops/** and src/** were declared and not touched');
    assert.deepEqual(ledger.stats(d).scope_untouched, { changes: 1, declared: 3, untouched: 2 });
  });

  test('an answer outside the options, given after one inside them, is not scored as the first (FASE-D)', async () => {
    const d = await repo();
    ledger.append(d, 'decisions', { id: 'Q-1', status: 'pending', by: 'agent', kind: 'human', question: 'q', options: 'a → x · b → y', recommendation: 'a' }, 's1');
    await say(d, '/devanity decide Q-1 a');
    await say(d, '/devanity decide Q-1 neither of these');
    const r = ledger.stats(d).recommendation;
    assert.equal(r.scored, 0, 'the answer that stands named no option');
  });

  test('a repeated permission is counted by the grant recorded, whatever path was typed (FASE-D)', async () => {
    const d = await repo();
    await say(d, `/devanity allow ${join(d, 'src', 'a.py')}`);
    await say(d, '/devanity allow src/b.py');
    for (let i = 0; i < 2; i++) await say(d, `/devanity allow ${join(temp, 'no-repository-here', 'z.py')}`);
    assert.deepEqual(ledger.stats(d).grants_repeated, [{ area: 'src/**', count: 2 }], 'two grants in src/**; a refused allow grants nothing');
  });

  test('debt promotes a repeated permission to a standing one or an oracle, never to a principle', () => {
    const debt = readFileSync(join(root, 'plugin', 'skills', 'devanity', 'modes', 'debt.md'), 'utf8');
    assert.ok(debt.includes('grants_repeated') && debt.includes('allow <glob> --standing') && debt.includes('"write": "oracle"'), 'the debt lane names the signal and both promotions');
  });

  test('audit proposes `write: oracle` for a high-risk entry only on mutant evidence, for a human to accept (review 7, §3.4)', () => {
    const audit = readFileSync(join(root, 'plugin', 'skills', 'devanity', 'modes', 'audit.md'), 'utf8');
    assert.ok(audit.includes('mutants.mjs') && audit.includes('"write": "oracle"'), 'audit names the probe and the opt-in it proposes');
  });
});

describe('a block names the level that would have avoided it (review 4, §3.3)', () => {
  test('the message names a standing permission and the oracle opt-in; the event records the level', async () => {
    const d = await repo();
    const r = await tryEdit(d, 'ops/x.py');
    assert.equal(r.code, 2);
    assert.ok(r.stderr.includes('--standing') && r.stderr.includes('"write": "oracle"'), r.stderr);
    assert.equal(events(d, 'blocked').at(-1).level, 'allow');
    change(d, 'ops/**');
    await tryEdit(d, 'ops/x.py');
    assert.equal(events(d, 'blocked').at(-1).level, 'go');
  });
});

describe('what the human reads lists what is owed, whole (review 5, 16)', () => {
  test('`/devanity status` lists each owed line, not only its count', async () => {
    const d = await repo();
    ledger.append(d, 'decisions', { id: 'G-1', status: 'pending', by: 'agent', kind: 'human', decide_kind: 'rule', question: 'Money in cents?', options: 'yes → a · no → b', recommendation: 'yes' }, 's1');
    const out = await say(d, '/devanity status');
    assert.ok(out.includes('/devanity decide G-1 yes'), out);
  });

  test('the launch line names every high-risk area `go` would grant, unclipped', async () => {
    const paths = {};
    for (let i = 0; i < 10; i++) paths[`area${i}/**`] = { tier: 'high-risk', check: 'true' };
    const d = await repo({ version: 1, paths });
    change(d, Object.keys(paths).join(', '));
    const out = await say(d, '/devanity status');
    for (const a of Object.keys(paths)) assert.ok(out.includes(a), `${a} in:\n${out}`);
    assert.ok(!/more\)/.test(out), out);
  });
});

describe('a frozen test is shown as it was at the session start, and lifted with `allow` (review 9, 19)', () => {
  test('a test the session edited and committed still shows its before and after, and the note names `allow`', async () => {
    const d = await repo();
    writeFileSync(join(d, 'billing', 'mod.test.js'), TEST.replace('3));', '3);a.ok(true));'));
    commit(d);
    const out = await stop(d, VERIFIED);
    const t = ledger.decisions(d).find((x) => String(x.id).startsWith('T-'));
    assert.ok(t && t.diff && t.diff.includes('a.ok(true)'), JSON.stringify(t));
    assert.ok(out && out.reason && out.reason.includes('/devanity allow billing/mod.test.js'), JSON.stringify(out));
    assert.ok(!out.reason.includes('decide <id> <option>'), out.reason);
  });
});

describe('the next session sees a change waiting for its `go`; the situation says when git could not answer (review 6, 10, 18)', () => {
  test('the session-start queue carries the launch line of a change an unattended session left', async () => {
    const d = await repo();
    change(d, 'ops/**');
    const ctx = contextOf((await startSession(d, 's2')).stdout);
    assert.ok(ctx.includes('/devanity go') && ctx.includes('ops/**'), ctx);
  });

  test('a git that fails says the state is unavailable and leaves a trace, never a silent next line', async () => {
    const d = await repo();
    writeFileSync(join(d, 'src', 'x.py'), 'changed\n');
    const bin = fresh('bin');
    writeFileSync(join(bin, 'git'), '#!/bin/sh\ncase "$1" in status) exit 128;; esac\nexec /usr/bin/git "$@"\n');
    chmodSync(join(bin, 'git'), 0o755);
    const out = await say(d, '/devanity', baseEnv({ PATH: `${bin}:${process.env.PATH}` }));
    assert.match(out, /unavailable/i, out);
    assert.ok(!/next: ask the goal/.test(out), out);
    assert.equal(events(d, 'situation_partial').length, 1);
  });

  test('the session-start rules say the opt-in is read at the session start, never that committing it grants it', async () => {
    const d = await repo();
    const ctx = contextOf((await startSession(d, 's3')).stdout);
    assert.ok(ctx.includes('write: oracle'), ctx);
    assert.ok(!ctx.includes('once committed at HEAD'), ctx);
  });
});

describe('the fail-first baseline is the session start, whatever the session committed (verifier on round 9)', () => {
  const MAP2 = { version: 1, paths: { 'src/**': { tier: 'high-risk', check: 'node --test src/mod.test.js' } } };
  const STEST = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";
  // `src/**` is high-risk: the claim carries the probes somebody ran (FASE-C, C1).
  const VER2 = proof({ check: 'node --test src/mod.test.js', failed_before: 'yes', passed_after: 'yes', probes: '1/1', status: 'VERIFIED' });
  async function seeded(mod) {
    const d = fresh(); git(d, 'init', '-q');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP2));
    mkdirSync(join(d, 'src')); writeFileSync(join(d, 'src', 'mod.js'), mod);
    commit(d); await startSession(d); return d;
  }
  test('a fix committed before the Stop is measured against the start: VERIFIED, as the same edit uncommitted', async () => {
    const d = await seeded('module.exports = (a, b) => a - b;\n');
    await say(d, '/devanity allow src/**');   // the write is permitted, as the guard would have required (G-031)
    writeFileSync(join(d, 'src', 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'src', 'mod.test.js'), STEST);
    commit(d);
    assert.equal(await stop(d, VER2), null, 'a true claim is not corrected');
    const p = ledger.read(d, 'proofs').at(-1);
    assert.equal(p.failed_before, true, JSON.stringify(p));
    assert.equal(p.status, 'VERIFIED');
    assert.equal(p.lines, 3, 'the cost is the diff from the start, committed or not: mod.js 1+1, the new test 1');
  });
  test('broken work committed then restored uncommitted is no fail-first: the check passes at the start', async () => {
    const d = await seeded('module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'src', 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'src', 'mod.test.js'), STEST);
    commit(d);
    writeFileSync(join(d, 'src', 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    const out = await stop(d, VER2);
    assert.equal(out && out.decision, 'block', JSON.stringify(out));
    assert.equal(ledger.read(d, 'proofs').at(-1).failed_before, false);
  });
  test('a session started before the first commit is measured from the empty tree, whatever it committed', async () => {
    const d = fresh(); git(d, 'init', '-q'); await startSession(d);
    assert.equal(events(d, 'session_start').length, 1, 'the unborn start is recorded');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP2));
    mkdirSync(join(d, 'src')); writeFileSync(join(d, 'src', 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'src', 'mod.test.js'), STEST);
    commit(d);
    assert.equal(await stop(d, VER2), null, 'all committed: the check fails on the empty tree and passes now');
    const p = ledger.read(d, 'proofs').at(-1);
    assert.equal(p.failed_before, true, JSON.stringify(p));
    assert.equal(p.files, 3, JSON.stringify(p));
    assert.equal(ledger.sessionHead(d, 's1', { granting: true }), null, 'an unborn start grants nothing');
  });
  test('a git that fails at SessionStart in a repository with commits never records the session as unborn', async () => {
    const d = await seeded('module.exports = (a, b) => a + b;\n');
    const bin = fresh('bin');
    writeFileSync(join(bin, 'git'), '#!/bin/sh\ncase "$1 $2" in "rev-parse --verify") exit 128;; esac\nexec /usr/bin/git "$@"\n');
    chmodSync(join(bin, 'git'), 0o755);
    await run(INJECT, { args: ['SessionStart'], input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's7', cwd: d, source: 'startup' }), cwd: d, env: baseEnv({ PATH: `${bin}:${process.env.PATH}` }) });
    assert.equal(ledger.startedUnborn(d, 's7'), false, JSON.stringify(events(d, 'session_start')));
  });
  test('a session started on an orphan branch is unborn: measured from the empty tree, whatever it committed', async () => {
    const d = await seeded('module.exports = (a, b) => a + b;\n');
    git(d, 'checkout', '-q', '--orphan', 'fresh');
    await run(INJECT, { args: ['SessionStart'], input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's8', cwd: d, source: 'startup' }), cwd: d });
    assert.equal(ledger.startedUnborn(d, 's8'), true, JSON.stringify(events(d, 'session_start')));
  });
  test('a file committed then restored costs nothing: the cost is the net diff from the start, as uncommitted', async () => {
    const body = 'module.exports = (a, b) => a + b;\n' + Array.from({ length: 50 }, (_, i) => `// line ${i}`).join('\n') + '\n';
    const d = await seeded(body);
    writeFileSync(join(d, 'src', 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'src', 'mod.test.js'), STEST);
    commit(d);
    writeFileSync(join(d, 'src', 'mod.js'), body);
    await stop(d, VER2);
    const p = ledger.read(d, 'proofs').at(-1);
    assert.equal(p.files, 1, JSON.stringify(p));
    assert.equal(p.lines, 1, JSON.stringify(p));
  });
});

describe('the session-start queue keeps what is owed within its budget (verifier on round 9)', () => {
  test('a launch line over a long scope never pushes a pending decision out', async () => {
    const paths = {};
    for (let i = 0; i < 40; i++) paths[`area${i}/**`] = { tier: 'high-risk', check: 'true' };
    const d = await repo({ version: 1, paths });
    ledger.append(d, 'decisions', { id: 'G-1', status: 'pending', by: 'agent', kind: 'human', decide_kind: 'rule', question: 'Money in cents?', options: 'yes → a · no → b', recommendation: 'yes' }, 's1');
    change(d, Array.from({ length: 400 }, (_, i) => `area${i % 40}/deep/path/to/file-number-${i}.py`).join(', '));
    const ctx = contextOf((await startSession(d, 's9')).stdout);
    assert.ok(ctx.includes('G-1'), ctx.slice(0, 2000));
    assert.ok(ctx.includes('/devanity go'), 'the launch is still named, clipped');
    const cut = ledger.read(d, 'events').filter((e) => e.kind === 'inject_truncated');
    assert.ok(!cut.some((e) => e.dropped.includes('queue') || e.dropped.includes('rules')), JSON.stringify(cut));
  });
  test('a wide-scope launch line with a long id and long names still names /devanity go after the clip', async () => {
    const long = 'x'.repeat(68);
    const d = await repo({ version: 1, paths: { [`payments/${long}/refunds/**`]: { tier: 'high-risk', check: 'true' } } });
    change(d, `payments/${long}/**`, 'refund-rounding-' + 'y'.repeat(24));
    const ctx = contextOf((await startSession(d, 's9')).stdout);
    const line = ctx.split('\n').find((l) => l.startsWith('Waiting for its launch')) || '';
    assert.ok(line.includes('/devanity go'), line);
  });
});

describe('a second name for a protected file is judged by its inode (mutation probe on round 9)', () => {
  test('a hard link to the rules file is blocked; a hard-linked ordinary file is not', async () => {
    const d = await repo();
    linkSync(join(d, 'devanity.rules.json'), join(d, 'notes.json'));
    const r = await tryEdit(d, 'notes.json');
    assert.equal(r.code, 2, r.stderr);
    writeFileSync(join(d, 'readme.txt'), 'x\n'); linkSync(join(d, 'readme.txt'), join(d, 'readme2.txt'));
    const ok = await tryEdit(d, 'readme2.txt');
    assert.equal(ok.code, 0, ok.stderr);
  });
});
