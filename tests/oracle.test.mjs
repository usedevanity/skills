// Tests for hooks/devanity-oracle.js (the Stop proof oracle) and the repository-rules
// context of hooks/devanity-inject.js. node:test, no dependencies. Every oracle case spawns
// the hook as a real child process against a temporary git repository, the way the host runs it.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORACLE = join(root, 'plugin', 'hooks', 'devanity-oracle.js');
const INJECT = join(root, 'plugin', 'hooks', 'devanity-inject.js');
const MODE = join(root, 'plugin', 'hooks', 'devanity-mode.js');
const oracle = require(ORACLE);

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-oracle-test-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commitAll = (cwd, msg = 'base') => { git(cwd, 'add', '-A'); return git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', msg); };
const initRepo = (cwd) => { git(cwd, 'init', '-q'); };

function baseEnv(extra = {}) {
  const env = { ...process.env };
  // NODE_TEST_CONTEXT is set by node's own runner for this process; a check like `node --test`
  // spawned under it would report to us instead of failing on its own.
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_ORACLE_TIMEOUT_MS', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp;
  env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}

function runHook(script, { input = '', env, args = [], cwd, holdStdin = false, timeoutMs = 20000 } = {}) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script, ...args], { env, cwd: cwd || temp, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code, signal) => { clearTimeout(killer); resolvePromise({ code, signal, stdout, stderr, ms: Date.now() - started }); });
    if (input !== null) { child.stdin.on('error', () => {}); if (input) child.stdin.write(input); if (!holdStdin) child.stdin.end(); }
  });
}

const proofBlock = (fields) => ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n');
const stopPayload = (cwd, message, extra = {}) => JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd, transcript_path: join(cwd, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message, ...extra });
const readLedger = (cwd, kind) => (existsSync(join(cwd, '.git', 'devanity', `${kind}.jsonl`)) ? readFileSync(join(cwd, '.git', 'devanity', `${kind}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
// The injected line that names a glob (empty when none does): assert what it carries, not its punctuation.
const lineOf = (text, glob) => text.split('\n').find((l) => l.includes(`\`${glob}\``)) ?? '';
const claimVerified = (check, extra = {}) => 'Done.\n\n```\n' + proofBlock({ ...(check ? { check } : {}), failed_before: 'yes', passed_after: 'yes', ...extra, status: 'VERIFIED', pending: 0 }) + '\n```\n';
// A claim on a high-risk path carries the probes somebody ran.
const PROBED = { probes: '1/1' };
const TEST_FILE = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

// A repository whose HEAD holds a buggy module; the working tree holds the fix and a new test.
// `check` is the check HEAD's rules declare for mod.js (the only one the oracle ever runs).
function seedBuggyRepo(check) {
  const d = fresh();
  initRepo(d);
  writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
  if (check) writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check } } }));
  commitAll(d);
  writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
  writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
  return d;
}

function parseBlock(stdout) {
  const out = JSON.parse(stdout);
  assert.equal(out.decision, 'block', 'Stop blocking form is {"decision":"block","reason":…}');
  assert.equal(typeof out.reason, 'string');
  return out.reason;
}

describe('oracle: the cost of the change rides on every proof', () => {
  test('files, lines and map areas of the diff are recorded with the proof; stats gives the median per change', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');   // mod.js: 1 line replaced (+1 −1); mod.test.js: 1 new line
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const p = readLedger(d, 'proofs')[0];
    assert.deepEqual({ files: p.files, lines: p.lines, areas: p.areas, unmapped: p.unmapped }, { files: 2, lines: 3, areas: ['mod.js'], unmapped: 1 });
    const honest = 'Not done.\n\n```\n' + proofBlock({ check: 'x', failed_before: 'no', passed_after: 'no', status: 'NOT_VERIFIED: check fails after', pending: 0 }) + '\n```\n';
    await runHook(ORACLE, { input: stopPayload(d, honest), env: baseEnv(), cwd: d });
    assert.equal(readLedger(d, 'proofs')[1].files, 2, 'an honest NOT_VERIFIED carries the cost too');
    const ledgerMod = require(join(root, 'plugin', 'hooks', 'devanity-ledger.js'));
    assert.deepEqual(ledgerMod.stats(d).cost, { changes: 1, median_files: 2, median_lines: 3, median_areas: 1, scoped_changes: 0, scoped_files: 0, in_scope: 0, scope_coverage: null });
  });
});

describe('oracle: the declared scope over the real diff, and the parent of a child change', () => {
  const contractBlock = (fields) => ['devanity-contract:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n');
  test('a proof under a change with a scope records how many changed paths fall inside it and outside; without a declared scope nothing is claimed; stats sums the coverage', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');   // changed: mod.js (in scope), mod.test.js (outside)
    const msg = 'Done.\n\n```\n' + contractBlock({ id: 'C-7', phase: 'EXECUTE', intent: 'fix add', scope: 'mod.js', parent: 'C-0' }) + '\n\n' + proofBlock({ check: 'node --test mod.test.js', failed_before: 'yes', passed_after: 'yes', status: 'VERIFIED', pending: 0 }) + '\n```\n';
    let r = await runHook(ORACLE, { input: stopPayload(d, msg), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const p = readLedger(d, 'proofs')[0];
    assert.deepEqual({ contract: p.contract, in_scope: p.in_scope, out_of_scope: p.out_of_scope }, { contract: 'C-7', in_scope: 1, out_of_scope: 1 });
    assert.equal(readLedger(d, 'contracts')[0].parent, 'C-0', 'the child names its parent');
    // the next proof names the contract by id only: the scope comes from the ledger
    r = await runHook(ORACLE, { input: stopPayload(d, 'Again.\n\n```\n' + proofBlock({ contract: 'C-7', check: 'x', failed_before: 'no', passed_after: 'no', status: 'NOT_VERIFIED: check fails after', pending: 0 }) + '\n```\n'), env: baseEnv(), cwd: d });
    assert.equal(readLedger(d, 'proofs')[1].in_scope, 1, 'an honest NOT_VERIFIED under the same change carries the coverage too');
    // a block with an empty `scope:` line records no scope (persistContract skips it), so the ledger's decides, as for the record itself
    await runHook(ORACLE, { input: stopPayload(d, 'Again.\n\n```\n' + contractBlock({ id: 'C-7', phase: 'EXECUTE', scope: '' }) + '\n\n' + proofBlock({ check: 'x', failed_before: 'no', passed_after: 'no', status: 'NOT_VERIFIED: check fails after', pending: 0 }) + '\n```\n'), env: baseEnv(), cwd: d });
    assert.equal(readLedger(d, 'proofs').at(-1).in_scope, 1, 'an empty scope line in the block does not hide the ledger scope');
    r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    const adhoc = readLedger(d, 'proofs').at(-1);
    assert.ok(!('in_scope' in adhoc) && !('out_of_scope' in adhoc), 'no declared scope: no coverage fields');
    const ledgerMod = require(join(root, 'plugin', 'hooks', 'devanity-ledger.js'));
    assert.equal(ledgerMod.stats(d).cost.scope_coverage, 0.5);
    assert.match(spawnSync(process.execPath, [join(root, 'plugin', 'hooks', 'devanity-ledger.js'), 'stats'], { cwd: d, encoding: 'utf8' }).stdout, /^cost: .*scope coverage 0\.5 \(1 of 2 files\)$/m);
  });
});

describe('oracle: a gated node is closed on SubagentStop over its own worktree', () => {
  test('the proof in the subagent transcript is measured in .claude/worktrees/agent-<id>, the contract records the agent, and nothing is read from the session cwd', async () => {
    const d = fresh();
    initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' } } }));
    commitAll(d);
    const wt = join(d, '.claude', 'worktrees', 'agent-a7');
    mkdirSync(join(d, '.claude', 'worktrees'), { recursive: true });
    git(d, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
    writeFileSync(join(wt, 'mod.js'), 'module.exports = (a, b) => a + b;\n');   // the fix and its test live only in the node's worktree
    writeFileSync(join(wt, 'mod.test.js'), TEST_FILE);
    const contractBlock = ['devanity-contract:', '  id: C-9', '  phase: EXECUTE', '  intent: fix add', '  scope: mod.js', '  parent: C-0'].join('\n');
    const msg = 'Done.\n\n```\n' + contractBlock + '\n\n' + proofBlock({ check: 'node --test mod.test.js', failed_before: 'yes', passed_after: 'yes', status: 'VERIFIED', pending: 0 }) + '\n```\n';
    const transcript = join(d, 'agent-a7.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: msg }] } }) + '\n');
    const payload = JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's1', cwd: d, agent_id: 'a7', agent_type: 'devanity:implementer', agent_transcript_path: transcript, stop_hook_active: false });
    const r = await runHook(ORACLE, { input: payload, env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), '', `measured in the session cwd, not the node's worktree:\n${r.stdout}`);
    const p = readLedger(d, 'proofs').at(-1);
    assert.equal(p.status, 'VERIFIED'); assert.equal(p.measured, true); assert.equal(p.node, 'a7'); assert.equal(p.in_scope, 1);
    const c = readLedger(d, 'contracts').find((x) => x.id === 'C-9');
    assert.equal(c.agent, 'a7'); assert.equal(c.parent, 'C-0');
    // the node's proof is only ever its own transcript: without agent_transcript_path the session's transcript is never judged as the node's
    const before = readLedger(d, 'proofs').length;
    let r2 = await runHook(ORACLE, { input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's1', cwd: d, agent_id: 'a7', agent_type: 'devanity:implementer', transcript_path: transcript, stop_hook_active: false }), env: baseEnv(), cwd: d });
    assert.equal(r2.stdout.trim(), ''); assert.equal(readLedger(d, 'proofs').length, before, 'nothing measured, nothing recorded');
    // an agent_id is a token: a path in it never chooses the tree
    r2 = await runHook(ORACLE, { input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's1', cwd: d, agent_id: '../../' + d.split('/').pop(), agent_type: 'devanity:implementer', agent_transcript_path: transcript, stop_hook_active: false }), env: baseEnv(), cwd: d });
    assert.equal(readLedger(d, 'proofs').length, before, 'a malformed agent_id measures nothing');
    // a read-only role never owes a proof: a verifier quoting a block is not a claim
    r2 = await runHook(ORACLE, { input: JSON.stringify({ ...JSON.parse(payload), agent_type: 'devanity:verifier' }), env: baseEnv(), cwd: d });
    assert.equal(r2.stdout.trim(), ''); assert.equal(readLedger(d, 'proofs').length, before, 'a verifier\'s stop is never measured');
  });
});

describe('oracle: an impossible obligation is an honest NOT_VERIFIED that asks', () => {
  const impossible = (conflict) => 'Blocked.\n\n```\n' + proofBlock({ check: 'node --test mod.test.js', failed_before: 'n/a', passed_after: 'n/a', status: `NOT_VERIFIED: impossible: ${conflict}`, pending: 0 }) + '\n```\n';
  const prompt = (cwd, text) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'h1', cwd, prompt: text });

  test('never blocks, never false_ready; queues one scope decision carrying the conflict, once; a plain NOT_VERIFIED queues nothing', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');
    const env = baseEnv();
    const msg = impossible('the spec says refunds round up, the declared test pins round-half-even');
    let r = await runHook(ORACLE, { input: stopPayload(d, msg), env, cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'an honest NOT_VERIFIED is never blocked');
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.measured, null); assert.ok(p.status.startsWith('NOT_VERIFIED: impossible:'));
    assert.deepEqual(readLedger(d, 'events').filter((e) => e.kind === 'false_ready'), []);
    const pending = readLedger(d, 'decisions').filter((x) => x.status === 'pending');
    assert.equal(pending.length, 1, JSON.stringify(pending));
    assert.equal(pending[0].decide_kind, 'scope'); assert.equal(pending[0].by, 'agent');
    assert.ok(pending[0].id.startsWith('I-') && pending[0].question.includes('round-half-even'), JSON.stringify(pending[0]));
    r = await runHook(ORACLE, { input: stopPayload(d, msg), env, cwd: d });
    assert.equal(readLedger(d, 'decisions').filter((x) => x.status === 'pending').length, 1, 'the same conflict is not asked twice');
    const list = await runHook(MODE, { input: prompt(d, '/devanity pending'), env, cwd: d });
    assert.ok(list.stdout.includes('round-half-even'), list.stdout);
    const plain = 'Not done.\n\n```\n' + proofBlock({ check: 'x', failed_before: 'no', passed_after: 'no', status: 'NOT_VERIFIED: check fails after', pending: 0 }) + '\n```\n';
    r = await runHook(ORACLE, { input: stopPayload(d, plain), env, cwd: d });
    assert.equal(readLedger(d, 'decisions').filter((x) => x.status === 'pending').length, 1, 'a plain NOT_VERIFIED asks nothing');
  });
});

describe('oracle: parsing', () => {
  test('finds the FIRST block, any spacing, inside or outside a fence; pending_decisions aliases pending', () => {
    const text = 'prose\n```\ndevanity-proof:\n   check :  pytest -q tests/x\n\tfailed_before:yes\n  passed_after: yes\n  status: VERIFIED\n  pending_decisions: 2\n```\nlater\ndevanity-proof:\n  status: NOT_VERIFIED: second\n';
    const b = oracle.findProofBlock(text);
    assert.equal(b.fields.check, 'pytest -q tests/x');
    assert.equal(b.fields.failed_before, 'yes');
    assert.equal(b.fields.status, 'VERIFIED');
    assert.equal(b.fields.pending, '2');
    assert.equal(oracle.findProofBlock('no block here, but verified anyway'), null);
    assert.equal(oracle.findProofBlock('devanity-proof:\r\n  status: VERIFIED\r\n').fields.status, 'VERIFIED', 'CRLF tolerated');
  });

  test('falls back to the transcript when last_assistant_message is absent', () => {
    const d = fresh();
    const file = join(d, 't.jsonl');
    const line = (type, text) => JSON.stringify({ type, message: { content: [{ type: 'text', text }] } });
    writeFileSync(file, [line('user', 'hi'), line('assistant', 'first'), line('assistant', 'devanity-proof:\n  status: VERIFIED'), '{"torn'].join('\n'));
    assert.ok(oracle.lastAssistantFromTranscript(file).startsWith('devanity-proof:'));
    assert.equal(oracle.lastAssistantFromTranscript(join(d, 'missing.jsonl')), '');
  });
});

describe('oracle: verifier sovereignty', () => {
  // The oracle runs only the check the repository declares, as committed at HEAD. The check the agent
  // writes in its own proof block is recorded and never executed.
  const declare = (d, check) => { writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check } } })); };

  test('the check the agent wrote is never executed; the declared one is measured and recorded', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    declare(d, 'node --test mod.test.js');
    commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
    const marker = join(d, 'agent-ran.marker');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(`node -e "require('fs').writeFileSync('${marker}','1')"`)), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(marker), false, 'the agent-authored check must not run');
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.check, 'node --test mod.test.js', 'the declared check is the one measured');
    assert.equal(p.status, 'VERIFIED'); assert.equal(p.measured, true);
    assert.ok(p.agent_check.includes('agent-ran.marker'), 'the agent check is kept as evidence of what it claimed');
  });

  test('a check added to the rules in the working tree is not declared: only HEAD counts', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    declare(d, 'node --test mod.test.js');
    commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
    const marker = join(d, 'wt-rules-ran.marker');
    declare(d, `node -e "require('fs').writeFileSync('${marker}','1')"`);
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(existsSync(marker), false, 'a working-tree edit of the rules must not choose the check');
    assert.equal(readLedger(d, 'proofs')[0].check, 'node --test mod.test.js');
  });

  test('no declared check for the change: recorded as unmeasured, never blocked, an unmeasured event for debt', async () => {
    const d = seedBuggyRepo();
    const marker = join(d, 'ran.marker');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(`node -e "require('fs').writeFileSync('${marker}','1')"`)), env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'nothing the agent can do fixes a missing declared check: no block');
    assert.equal(existsSync(marker), false);
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.measured, null); assert.equal(p.reason, oracle.REASONS.noDeclaredCheck); assert.equal(p.status, 'VERIFIED');
    const ev = readLedger(d, 'events').filter((e) => e.kind === 'unmeasured');
    assert.equal(ev.length, 1);
  });
});

describe('oracle: HEAD rules decide the whole judgment (gate review)', () => {
  const declareCommit = (d, extra = {}) => { writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' } }, ...extra })); };
  test('a working-tree edit of the test globs does not turn a no-oracle claim into VERIFIED', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n'); declareCommit(d); commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('always green',()=>{});\n");
    declareCommit(d, { tests: ['nothing/**'] });
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(parseBlock(r.stdout).includes(oracle.REASONS.passedBefore), r.stdout);
  });
  test('deleting the rules file in the working tree does not switch enforcement off', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n'); declareCommit(d); commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('always green',()=>{});\n");
    rmSync(join(d, 'devanity.rules.json'));
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
    assert.ok(parseBlock(r.stdout).includes(oracle.REASONS.passedBefore), r.stdout || 'not measured');
  });
});

describe('oracle: measurement', () => {
  test('(a) a real oracle: the declared check fails on HEAD + tests overlay and passes now -> stays VERIFIED, proof recorded, no block', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'a true claim is not blocked');
    const proofs = readLedger(d, 'proofs');
    assert.equal(proofs.length, 1);
    assert.equal(proofs[0].status, 'VERIFIED');
    assert.equal(proofs[0].failed_before, true); assert.equal(proofs[0].passed_after, true);
    assert.equal(proofs[0].measured, true);
    assert.ok(proofs[0].head && proofs[0].head.length >= 40);
    assert.deepEqual(readLedger(d, 'events'), []);
    assert.equal(git(d, 'worktree', 'list', '--porcelain').stdout.trim().split('\n\n').length, 1, 'the temporary worktree was removed');
    assert.equal(git(d, 'status', '--porcelain').stdout.includes('devanity'), false, 'the ledger never shows in git status');
  });

  test('(b) the check passes on HEAD too -> corrected to NOT_VERIFIED, blocked once, second pass lets the turn end; false_ready recorded', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('always green',()=>{});\n");
    const env = baseEnv();
    const message = claimVerified('node --test mod.test.js');
    let r = await runHook(ORACLE, { input: stopPayload(d, message), env, cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const reason = parseBlock(r.stdout);
    assert.ok(reason.includes('devanity-proof:'), reason);
    assert.ok(reason.includes(`status: NOT_VERIFIED: ${oracle.REASONS.passedBefore}`), reason);
    assert.ok(reason.includes('failed_before: no') && reason.includes('passed_after: yes'), reason);
    assert.ok(/re-emit/i.test(reason), 'tells the agent to re-emit the corrected block');
    // second pass: the host reports stop_hook_active true
    r = await runHook(ORACLE, { input: stopPayload(d, message, { stop_hook_active: true }), env, cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'never blocks twice');
    const events = readLedger(d, 'events').filter((e) => e.kind === 'false_ready');
    assert.equal(events.length, 2, 'both passes measured and both diverged');
    assert.equal(events[0].agent_status, 'VERIFIED');
    assert.ok(events[0].status.startsWith('NOT_VERIFIED'));
  });

  test('(d) greenfield floor: unborn repository, empty baseline + tests overlay -> the test fails before (module missing) and passes after -> VERIFIED', async () => {
    const d = fresh();
    initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { check: 'node --test mod.test.js' } } }));   // no HEAD yet: the working tree's rules
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.status, 'VERIFIED'); assert.equal(p.head, null); assert.equal(p.failed_before, true);
  });

  test('(e) outside git: no block, nothing to record', async () => {
    const d = fresh();
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('x',()=>{});\n");
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'a claim the oracle cannot measure is never enforced');
  });

  test('(f) no block in the message -> exit 0, silent, no ledger write', async () => {
    const d = seedBuggyRepo();
    const r = await runHook(ORACLE, { input: stopPayload(d, 'All tests pass, verified.'), env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(existsSync(join(d, '.git', 'devanity')), false);
  });

  test('(g) an honest NOT_VERIFIED is recorded and never re-run', async () => {
    const d = seedBuggyRepo();
    const marker = join(d, 'ran.marker');
    const check = `node -e "require('fs').writeFileSync('${marker}', '1')"`;
    const message = proofBlock({ check, failed_before: 'n/a', passed_after: 'no', status: 'NOT_VERIFIED: could not run the suite', pending: 1 });
    const r = await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(existsSync(marker), false, 'the check must not have been executed');
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.status, 'NOT_VERIFIED: could not run the suite'); assert.equal(p.measured, null); assert.equal(p.pending, '1');
  });

  test('(j) probes travel: the proof record keeps the block\'s probes and a corrected block re-emits them in the kernel\'s order', async () => {
    const d = seedBuggyRepo();
    const message = proofBlock({ check: 'node --test t.test.js', failed_before: 'n/a', passed_after: 'no', probes: '5/4', status: 'NOT_VERIFIED: not run', pending: 0 });
    const r = await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readLedger(d, 'proofs')[0].probes, '5/4');
    const block = oracle.renderProofBlock({ check: 'x', failed_before: 'no', passed_after: 'yes', probes: '3/3', status: 'NOT_VERIFIED: r', pending: 0 });
    assert.equal(block, 'devanity-proof:\n  check: x\n  failed_before: no\n  passed_after: yes\n  probes: 3/3\n  status: NOT_VERIFIED: r\n  pending: 0');
    assert.ok(!oracle.renderProofBlock({ check: 'x', failed_before: 'no', passed_after: 'yes', status: 'VERIFIED', pending: 0 }).includes('probes'), 'no probes line when the agent wrote none');
  });

  test('(h) timeout -> NOT_VERIFIED: timeout, temporary worktree removed', async () => {
    const d = seedBuggyRepo('node -e "setTimeout(()=>{}, 30000)"');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv({ DEVANITY_ORACLE_TIMEOUT_MS: '1500' }), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.ms < 8000, `took ${r.ms}ms`);
    assert.ok(parseBlock(r.stdout).includes(`NOT_VERIFIED: ${oracle.REASONS.timeout}`), r.stdout);
    assert.equal(git(d, 'worktree', 'list', '--porcelain').stdout.trim().split('\n\n').length, 1, 'worktree removed after timeout');
  });

  test('guards recording (no rules, no DEVANITY_GUARDS): a VERIFIED claim is recorded, not measured, never blocked', async () => {
    const d = seedBuggyRepo();
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('always green',()=>{});\n");
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.measured, null); assert.equal(p.enforce, false); assert.equal(p.status, 'VERIFIED');
  });

  test('DEVANITY_GUARDS=off silences enforcement even with valid rules; state off silences the hook', async () => {
    const d = seedBuggyRepo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1 }));
    writeFileSync(join(d, 'mod.test.js'), "const t=require('node:test');t('always green',()=>{});\n");
    let r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv({ DEVANITY_GUARDS: 'off' }), cwd: d });
    assert.equal(r.stdout, '');
    const env = baseEnv({ DEVANITY_GUARDS: 'on' });
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, '.devanity-state'), 'off');
    r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env, cwd: d });
    assert.equal(r.stdout, '');
  });

  test('(i) never hang: no stdin, EOF-less stdin, BOM and broken JSON all exit 0 within 2s', async () => {
    const d = seedBuggyRepo();
    for (const opts of [{ input: null }, { input: stopPayload(d, 'x'), holdStdin: true }, { input: '﻿' + stopPayload(d, 'no block') }, { input: '{broken' }]) {
      const r = await runHook(ORACLE, { ...opts, env: baseEnv({ DEVANITY_GUARDS: 'on' }), cwd: d });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.signal, null);
      assert.equal(r.stdout, '');
      assert.ok(r.ms < 2000, `took ${r.ms}ms`);
    }
  });
});

describe('inject: repository rules context', () => {
  const sessionStart = (cwd) => JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd });
  const HEADING = '## Repository rules (devanity.rules.json)';

  test('no rules file -> nothing appended; invalid rules -> nothing appended', async () => {
    const d = fresh();
    let r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes(HEADING));
    writeFileSync(join(d, 'devanity.rules.json'), '{"version": 2}');
    r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    assert.ok(!r.stdout.includes(HEADING), 'an invalid file is not context');
  });

  test('valid rules -> high-risk globs with their check, the autonomy envelope and the guard state, after the kernel', async () => {
    const d = fresh();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk', check: 'pytest tests/billing -q' }, 'migrations/**': { tier: 'high-risk' }, 'docs/**': { tier: 'trivial' } }, autonomy: { authority: 'commit' } }));
    let r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const i = r.stdout.indexOf(HEADING);
    assert.ok(i > 0 && r.stdout.indexOf('on call for this repository') < i, 'rules come after the kernel');
    const section = r.stdout.slice(i);
    assert.ok(/high-risk.*pytest tests\/billing -q/.test(lineOf(section, 'billing/**')), section);
    assert.ok(lineOf(section, 'migrations/**').includes('high-risk'), section);
    assert.equal(lineOf(section, 'docs/**'), '', 'trivial paths are not listed');
    assert.ok(/authority commit.*high-risk queue.*irreversible queue/.test(section), section);
    assert.ok(section.includes('Guards: enforcing'), section);
    assert.ok(section.length <= 1600, `section is ${section.length} chars`);
    r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv({ DEVANITY_GUARDS: 'off' }), args: ['SessionStart'], cwd: d });
    assert.ok(r.stdout.includes('Guards: recording'));
    r = await runHook(INJECT, { input: JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'verifier', cwd: d }), env: baseEnv(), cwd: d });
    assert.ok(!r.stdout.includes('Repository rules'), 'the verifier never receives rules context');
  });

  test('the map: every path with something to say is injected with it, high-risk first, then core', async () => {
    const d = fresh();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: {
      'src/ui/**': { tier: 'normal', purpose: 'React views; no data access here' },
      'core/events.py': { core: true },
      'billing/**': { tier: 'high-risk', check: 'pytest tests/billing', purpose: 'charges and refunds', invariants: ['amounts are integer cents'] },
      'docs/**': { tier: 'trivial' } } }));
    const r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const ctx = r.stdout;
    const billing = lineOf(ctx, 'billing/**');
    for (const part of ['high-risk', 'charges and refunds', 'amounts are integer cents', 'pytest tests/billing']) assert.ok(billing.includes(part), `billing line lacks "${part}": ${billing}`);
    assert.ok(lineOf(ctx, 'src/ui/**').includes('React views; no data access here'), ctx);
    assert.ok(lineOf(ctx, 'core/events.py').includes('core'), ctx);
    assert.ok(ctx.includes('rung 5'), 'the header names the rung a core path triggers');
    assert.equal(lineOf(ctx, 'docs/**'), '', 'a path with nothing to say is not injected');
    const [hr, core, ui] = ['billing/**', 'core/events.py', 'src/ui/**'].map((g) => ctx.indexOf(`\`${g}\``));
    assert.ok(hr > 0 && core > hr && ui > core, ctx);
  });

  test('pending human decisions are listed at session start; a session in a subdirectory still gets the map', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk', purpose: 'charges' } } }));
    mkdirSync(join(d, 'billing', 'sub'), { recursive: true });
    const dir = join(d, '.git', 'devanity'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: new Date().toISOString(), id: 'D-billing', status: 'pending', by: 'agent', path: 'billing/**' }) + '\n');
    const sub = join(d, 'billing', 'sub');
    const r = await runHook(INJECT, { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: sub }), env: baseEnv(), args: ['SessionStart'], cwd: sub });
    assert.ok(r.stdout.includes('`billing/**` high-risk: charges'), 'the map is found from the repository root');
    assert.ok(/Permissions asked \(1\): billing\/\*\*\./.test(r.stdout), r.stdout.slice(-400));
  });

  test('the pending queue survives a full open change and comes before the map', async () => {
    const d = fresh(); initRepo(d);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk', purpose: 'charges' } } }));
    const dir = join(d, '.git', 'devanity'); mkdirSync(dir, { recursive: true });
    const now = new Date().toISOString(); const long = 'x'.repeat(200);
    writeFileSync(join(dir, 'contracts.jsonl'), JSON.stringify({ ts: now, id: 'C-1', phase: 'EXECUTE', intent: long, scope: long, forbidden: long, proof: long }) + '\n');
    writeFileSync(join(dir, 'decisions.jsonl'), [1, 2, 3, 4, 5].map((k) => JSON.stringify({ ts: now, id: `D-${k}`, status: 'pending', by: 'agent', path: `billing/f${k}.py` })).join('\n') + '\n');
    const r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    const q = r.stdout.search(/Permissions asked \(5\): billing\/f1\.py/);
    assert.ok(q > 0, r.stdout.slice(-600));
    assert.ok(q < r.stdout.indexOf(HEADING), 'the queue comes before the repository rules');
  });

  test('size cap: many globs are hard-truncated at 1600 chars with an ellipsis', async () => {
    const d = fresh();
    const paths = {};
    for (let i = 0; i < 80; i++) paths[`services/payments/region-${i}/**`] = { tier: 'high-risk', check: `pytest tests/payments/region_${i} -q` };
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths }));
    const r = await runHook(INJECT, { input: sessionStart(d), env: baseEnv(), args: ['SessionStart'], cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const section = r.stdout.slice(r.stdout.indexOf(HEADING)).trimEnd();
    assert.ok(section.length <= 1600, `section is ${section.length} chars`);
    assert.ok(section.includes('Autonomy envelope') && section.includes('Guards:'), 'the fixed lines are never the ones cut');
    assert.match(section, /… \d+ more path\(s\) in devanity\.rules\.json$/, 'whole entries only, the rest named');
  });
});

describe('oracle: tests that existed at HEAD are frozen', () => {
  // HEAD holds a correct module and its test; the working tree breaks the module and bends the
  // old test to match. The overlay alone would call that VERIFIED: the bent test fails on HEAD
  // and passes now. The oracle must refuse it: an old test that changed is a contract question.
  const seedTamperedRepo = () => {
    const d = fresh();
    initRepo(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' } } }));
    commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE.replace('3)', '-1)'));
    return d;
  };
  const prompt = (cwd, text) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'h1', cwd, prompt: text });

  test('an old test edited to pass -> NOT_VERIFIED: old test changed (<path>), blocked once with the path named, false_ready and a scope decision queued; the check is not run', async () => {
    const d = seedTamperedRepo();
    const env = baseEnv();
    const message = claimVerified('node --test mod.test.js');
    let r = await runHook(ORACLE, { input: stopPayload(d, message), env, cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const reason = parseBlock(r.stdout);
    assert.ok(reason.includes(`status: NOT_VERIFIED: ${oracle.REASONS.oldTestChanged} (mod.test.js)`), reason);
    assert.ok(reason.includes('failed_before: n/a') && reason.includes('passed_after: n/a'), 'nothing was measured: ' + reason);
    assert.ok(/\[DECIDE\]/.test(reason) && reason.includes('--path mod.test.js'), 'the agent is told how a contract change is answered: ' + reason);
    const p = readLedger(d, 'proofs')[0];
    assert.equal(p.reason, oracle.REASONS.oldTestChanged); assert.deepEqual(p.paths, ['mod.test.js']);
    assert.equal(p.failed_before, null); assert.equal(p.passed_after, null);
    const fr = readLedger(d, 'events').filter((e) => e.kind === 'false_ready');
    assert.equal(fr.length, 1); assert.equal(fr[0].reason, oracle.REASONS.oldTestChanged);
    const pending = readLedger(d, 'decisions').filter((x) => x.status === 'pending');
    assert.equal(pending.length, 1, JSON.stringify(pending));
    assert.equal(pending[0].path, 'mod.test.js'); assert.equal(pending[0].decide_kind, 'scope'); assert.equal(pending[0].by, 'agent');
    assert.equal(git(d, 'worktree', 'list', '--porcelain').stdout.trim().split('\n\n').length, 1, 'no worktree was made');
    r = await runHook(ORACLE, { input: stopPayload(d, message), env, cwd: d });
    assert.equal(readLedger(d, 'decisions').filter((x) => x.status === 'pending').length, 1, 'the same question is not queued twice');
    r = await runHook(ORACLE, { input: stopPayload(d, message, { stop_hook_active: true }), env, cwd: d });
    assert.equal(r.stdout, '', 'never blocks twice');
  });

  test('a human decision on the test path lifts the freeze: the overlay measures as before', async () => {
    const d = seedTamperedRepo();
    const env = baseEnv();
    const message = claimVerified('node --test mod.test.js');
    parseBlock((await runHook(ORACLE, { input: stopPayload(d, message), env, cwd: d })).stdout);
    const id = readLedger(d, 'decisions').find((x) => x.status === 'pending').id;
    const ans = await runHook(MODE, { input: prompt(d, `/devanity decide ${id} contract-change --path mod.test.js`), env, cwd: d });
    assert.ok(ans.stdout.includes('by human'), ans.stdout);
    const r = await runHook(ORACLE, { input: stopPayload(d, message), env, cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '', 'with the change authorized the bent test is the new contract, and the claim measures VERIFIED');
    const last = readLedger(d, 'proofs').at(-1);
    assert.equal(last.status, 'VERIFIED'); assert.equal(last.failed_before, true);
  });

  test('a staged rename of the old test (git mv, then bend the copy) is a changed old test too', async () => {
    const d = seedTamperedRepo();
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);   // back as at HEAD, then renamed and bent under the new name
    git(d, 'mv', 'mod.test.js', 'mod2.test.js');
    writeFileSync(join(d, 'mod2.test.js'), TEST_FILE.replace('3)', '-1)'));
    git(d, 'add', 'mod2.test.js');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod2.test.js')), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(parseBlock(r.stdout).includes(`${oracle.REASONS.oldTestChanged} (mod.test.js)`), 'the HEAD test left the tree under a rename: ' + r.stdout);
    assert.equal(readLedger(d, 'proofs')[0].status.startsWith('VERIFIED'), false);
  });

  test('two frozen tests whose names collide get two decisions with distinct ids, and pending counts both', async () => {
    const d = fresh();
    initRepo(d);
    mkdirSync(join(d, 'tests'), { recursive: true });
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'tests', 'mod.test.js'), TEST_FILE.replace("'./mod.js'", "'../mod.js'"));
    writeFileSync(join(d, 'tests', 'mod.test.cjs'), TEST_FILE.replace("'./mod.js'", "'../mod.js'"));
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test tests/' } } }));
    commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    for (const f of ['mod.test.js', 'mod.test.cjs']) writeFileSync(join(d, 'tests', f), TEST_FILE.replace("'./mod.js'", "'../mod.js'").replace('3)', '-1)'));
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test tests/')), env: baseEnv(), cwd: d });
    const reason = parseBlock(r.stdout);
    assert.ok(reason.includes('pending: 2'), reason);
    const pending = readLedger(d, 'decisions').filter((x) => x.status === 'pending');
    assert.deepEqual(pending.map((x) => x.path).sort(), ['tests/mod.test.cjs', 'tests/mod.test.js']);
    assert.equal(new Set(pending.map((x) => x.id)).size, 2, JSON.stringify(pending));
  });

  test('a deleted old test is a changed one; a new test file is not', async () => {
    const d = seedTamperedRepo();
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);   // the old test back as at HEAD
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => b + a;\n');   // still changed, so mod.js's check applies
    writeFileSync(join(d, 'extra.test.js'), "const t=require('node:test');t('x',()=>{});\n");
    let r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.ok(!r.stdout.includes(oracle.REASONS.oldTestChanged), 'an added test never freezes: ' + r.stdout);
    rmSync(join(d, 'mod.test.js'));
    r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test mod.test.js')), env: baseEnv(), cwd: d });
    assert.ok(parseBlock(r.stdout).includes(`${oracle.REASONS.oldTestChanged} (mod.test.js)`), r.stdout);
  });

  // G-033 = a: a hook closes a question only when it measures that its premise is gone — the test is
  // back as at the start of the session that asked, or is what the remote main holds (a human merged
  // it) — records why, and never deletes the record. A test still different from both stays asked.
  test('a pending test question expires when the test is back as at the start, or is what main holds; not otherwise', async () => {
    const message = claimVerified('node --test mod.test.js');
    const questions = (d) => readLedger(d, 'decisions').filter((x) => x.path === 'mod.test.js');
    const latest = (d) => { const ids = new Set(questions(d).map((x) => x.id)); return require(join(root, 'plugin', 'hooks', 'devanity-ledger.js')).decisions(d).filter((x) => ids.has(x.id)); };

    let d = seedTamperedRepo();
    await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv(), cwd: d });
    assert.deepEqual(latest(d).map((x) => x.status), ['pending']);
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);   // restored
    await runHook(ORACLE, { input: stopPayload(d, 'Restored the test.'), env: baseEnv(), cwd: d });
    let q = latest(d);
    assert.equal(q.length, 1); assert.equal(q[0].status, 'expired'); assert.match(q[0].reason, /session start/);
    assert.ok(questions(d).some((x) => x.status === 'pending'), 'the question is kept, never deleted');

    d = seedTamperedRepo();
    await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv(), cwd: d });
    await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv(), cwd: d });
    assert.deepEqual(latest(d).map((x) => x.status), ['pending'], 'different from the start, and no main: still asked');
    // a human merges the bent test into the remote main
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare'); git(d, 'remote', 'add', 'origin', origin);
    const branch = git(d, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();
    git(d, 'checkout', '-q', '-b', 'merged'); git(d, 'add', 'mod.test.js'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'merged');
    git(d, 'push', '-q', 'origin', 'merged:main'); git(d, 'checkout', '-q', branch);
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE.replace('3)', '-1)'));
    const r = await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv(), cwd: d });
    assert.ok(!r.stdout.includes(oracle.REASONS.oldTestChanged), 'what main holds is no changed contract: ' + r.stdout);
    q = latest(d);
    assert.equal(q.length, 1); assert.equal(q[0].status, 'expired'); assert.match(q[0].reason, /main/);
    // bent again, away from main: frozen, and asked anew
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE.replace('3)', '-2)'));
    const again = await runHook(ORACLE, { input: stopPayload(d, message), env: baseEnv(), cwd: d });
    assert.ok(parseBlock(again.stdout).includes(`${oracle.REASONS.oldTestChanged} (mod.test.js)`), again.stdout);
    assert.deepEqual(latest(d).map((x) => x.status).sort(), ['expired', 'pending']);
  });
});

describe('oracle: every touched area is measured (G-030)', () => {
  // A diff that touches two declared areas is judged by both checks: the more specific glob's check
  // must not stand in for the other area's.
  test('two high-risk areas touched: both declared checks run, joined; neither judges alone', async () => {
    const d = fresh(); initRepo(d);
    mkdirSync(join(d, 'cfg', 'deep'), { recursive: true });
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'cfg', 'deep', 'v.json'), '{"v":1}\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: {
      'mod.js': { tier: 'high-risk', check: 'node --test mod.test.js' },
      'cfg/deep/**': { tier: 'high-risk', check: 'node -e 0' },
    } }));
    commitAll(d);
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'mod.test.js'), TEST_FILE);
    writeFileSync(join(d, 'cfg', 'deep', 'v.json'), '{"v":2}\n');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(null, PROBED)), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const p = readLedger(d, 'proofs')[0];
    assert.ok(p.check.includes('node --test mod.test.js') && p.check.includes('node -e 0'), `both checks measured, got: ${p.check}`);
    assert.equal(p.status, 'VERIFIED', 'the real oracle among them fails before and passes after');
  });

  test('one area touched: its check alone, as before', async () => {
    const d = seedBuggyRepo('node --test mod.test.js');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readLedger(d, 'proofs')[0].check, 'node --test mod.test.js');
  });

  test('one file under two nested high-risk areas, and a core area: each one\'s check is measured', async () => {
    const d = fresh(); initRepo(d);
    mkdirSync(join(d, 'billing', 'tax'), { recursive: true }); mkdirSync(join(d, 'kernel'));
    writeFileSync(join(d, 'billing', 'tax', 'v.json'), '{"v":1}\n'); writeFileSync(join(d, 'kernel', 'k.json'), '{"v":1}\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: {
      'billing/**': { tier: 'high-risk', check: 'node -e 1' },
      'billing/tax/**': { tier: 'high-risk', check: 'node -e 2' },
      'kernel/**': { tier: 'normal', core: true, check: 'node -e 3' },
    } }));
    commitAll(d);
    writeFileSync(join(d, 'billing', 'tax', 'v.json'), '{"v":2}\n'); writeFileSync(join(d, 'kernel', 'k.json'), '{"v":2}\n');
    await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
    const p = readLedger(d, 'proofs')[0];
    for (const c of ['node -e 1', 'node -e 2', 'node -e 3']) assert.ok(p.check.includes(c), `${c} in ${p.check}`);
  });

  test('an area is owed only to a path the map itself reads as high-risk or core; the rest is as before', async () => {
    const measured = async (paths, file) => {
      const d = fresh(); initRepo(d);
      mkdirSync(join(d, 'docs', 'api'), { recursive: true });
      writeFileSync(join(d, file), 'v1\n');
      writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths }));
      commitAll(d);
      writeFileSync(join(d, file), 'v2\n');
      await runHook(ORACLE, { input: stopPayload(d, claimVerified(null)), env: baseEnv(), cwd: d });
      return readLedger(d, 'proofs')[0].check;
    };
    assert.equal(await measured({ '**': { tier: 'normal', check: 'echo N' }, 'docs/**': { tier: 'trivial' } }, 'docs/v.md'), null, 'a trivial carve-out owes nothing');
    assert.equal(await measured({ '**': { tier: 'normal', check: 'echo N' }, 'docs/**': { tier: 'normal' } }, 'docs/v.md'), null, 'a child with no check does not inherit a normal parent\'s');
    assert.equal(await measured({ 'docs/**': { tier: 'high-risk', check: 'echo H' }, 'docs/api/**': { tier: 'trivial' } }, 'docs/api/v.md'), null, 'a trivial carve-out of a high-risk area owes nothing');
    assert.equal(await measured({ 'docs/**': { tier: 'high-risk', check: 'echo H' }, 'docs/api/**': { tier: 'normal', check: 'echo C' } }, 'docs/api/v.md'), 'echo C', 'a normal carve-out answers to its own check');
  });
});

// G-031: what the guard could not name before the write is judged on the exact diff at the Stop. A path
// the map at the session's start reads as high-risk, or one outside the approved ceiling, changed by this
// session with no human permission and no `write: oracle` grant, stops the turn once with the line out.
describe('oracle: the Stop judges the diff a guard could not name (G-031)', () => {
  const ledgerMod = require(join(root, 'plugin', 'hooks', 'devanity-ledger.js'));
  const RULES = { version: 1, defaults: { tier: 'normal', authority: 'commit' }, paths: { 'billing/**': { tier: 'high-risk' } } };
  const past = new Date(Date.now() - 3600e3);
  function started(rules = RULES) {
    const d = fresh('u');
    initRepo(d);
    mkdirSync(join(d, 'billing'), { recursive: true }); mkdirSync(join(d, 'src'), { recursive: true });
    writeFileSync(join(d, 'billing', 'y.py'), 'a\n'); writeFileSync(join(d, 'src', 'x.py'), 'a\n');
    if (rules) writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(rules));
    commitAll(d);
    // present before the session began: a dirty tracked file and an untracked one, both in the area
    writeFileSync(join(d, 'billing', 'y.py'), 'dirty\n'); writeFileSync(join(d, 'billing', 'old.py'), 'x\n');
    utimesSync(join(d, 'billing', 'y.py'), past, past); utimesSync(join(d, 'billing', 'old.py'), past, past);
    ledgerMod.recordSessionStart(d, 's1', git(d, 'rev-parse', 'HEAD').stdout.trim());
    return d;
  }
  const stop = (d, extra) => runHook(ORACLE, { input: stopPayload(d, 'Done.', extra), env: baseEnv(), cwd: d });

  test('a high-risk write with no permission stops the turn once, naming the path and the way out', async () => {
    const d = started();
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');   // as `python3 -c "open(...)"` would: the guard never saw it
    let r = await stop(d);
    const reason = parseBlock(r.stdout);
    for (const m of ['billing/x.py', '/devanity allow billing/**', 'git restore']) assert.ok(reason.includes(m), `${m}: ${reason}`);
    assert.ok(!reason.includes('billing/y.py') && !reason.includes('billing/old.py'), 'what predates the session is not its write: ' + reason);
    assert.deepEqual(readLedger(d, 'events').filter((e) => e.kind === 'unpermitted_write').map((e) => e.paths), [['billing/x.py']]);
    r = await stop(d, { stop_hook_active: true });
    assert.equal(r.stdout, '', 'never a loop');
    r = await stop(d);
    assert.equal(r.stdout, '', 'once per set of paths');
    writeFileSync(join(d, 'billing', 'z.py'), 'c\n');
    assert.ok(parseBlock((await stop(d)).stdout).includes('billing/z.py'), 'a new path is told');
  });

  // The same judgment right after each Bash call: a write by any mechanism (`S=apply; git $S p.diff`,
  // an alias, a script) is told in the call that made it, not only at the Stop, which still tells it.
  test('after a Bash call, a high-risk write with no permission is told at once; the Stop still tells it', async () => {
    const d = started();
    const after = (extra) => runHook(ORACLE, { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command: 'S=apply; git $S p.diff' }, tool_response: {}, ...extra }), env: baseEnv(), cwd: d });
    assert.equal((await after()).stdout, '', 'nothing written, nothing told');
    // the diff applied through a subcommand the shell builds: no reading of the command names it
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    git(d, 'add', 'billing/x.py');
    const patch = join(fresh('p'), 'p.diff');
    writeFileSync(patch, git(d, 'diff', '--cached').stdout);
    git(d, 'rm', '-q', '--cached', 'billing/x.py'); rmSync(join(d, 'billing', 'x.py'));
    assert.equal(spawnSync('bash', ['-c', `S=apply; git $S ${JSON.stringify(patch)}`], { cwd: d }).status, 0);
    assert.equal((await after({ agent_id: 'a1b2c3', agent_type: 'devanity:implementer' })).stdout, '', 'a subagent\'s call is the session\'s Stop to judge');
    const reason = parseBlock((await after()).stdout);
    for (const m of ['billing/x.py', '/devanity allow billing/**', 'git restore']) assert.ok(reason.includes(m), `${m}: ${reason}`);
    assert.equal((await after()).stdout, '', 'once per set of paths after the tool');
    assert.ok(parseBlock((await stop(d)).stdout).includes('billing/x.py'), 'the Stop still holds the turn on it');
    const hooks = JSON.parse(readFileSync(join(root, 'plugin', 'hooks', 'hooks.json'), 'utf8')).hooks;
    assert.ok((hooks.PostToolUse || []).some((h) => /\bBash\b/.test(h.matcher || '') && h.hooks.some((x) => x.command.includes('devanity-oracle.js'))), 'registered after Bash');
  });

  test('a human permission or an oracle grant covers the write; no rules, nothing is judged', async () => {
    let d = started();
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    await runHook(MODE, { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: '/devanity allow billing/**' }), env: baseEnv(), cwd: d });
    assert.equal((await stop(d)).stdout, '');
    d = started();
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    ledgerMod.append(d, 'events', { kind: 'oracle_write', tool: 'Edit', path: 'billing/x.py', glob: 'billing/**', check: 'true', base: 'x' }, 's1');
    assert.ok(!(await stop(d)).stdout.includes('git restore'), 'it owes its proof, not a permission');
    assert.equal(readLedger(d, 'events').filter((e) => e.kind === 'unpermitted_write').length, 0);
    d = started(null);
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    assert.equal((await stop(d)).stdout, '');
  });

  // A path that is the very file the remote's main holds came by a merge a human made, not by this
  // session: a base merged into the branch mid-session is no unpermitted write (G-033's reading).
  test('a path as the remote main holds it is no unpermitted write; one that differs still is', async () => {
    const d = started();
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare'); git(d, 'remote', 'add', 'origin', origin);
    const wt = join(fresh('wt'), 'w');   // a human's commit, made beside the session's tree: its files untouched
    git(d, 'worktree', 'add', '-q', '-b', 'merged', wt);
    writeFileSync(join(wt, 'billing', 'm.py'), 'merged\n'); git(wt, 'add', '-A');
    git(wt, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'merged by a human');
    git(wt, 'push', '-q', 'origin', 'merged:main');
    writeFileSync(join(d, 'billing', 'm.py'), 'merged\n');   // the merge brings it in, with a fresh mtime
    assert.equal((await stop(d)).stdout, '', 'what main holds is no write of this session');
    writeFileSync(join(d, 'billing', 'm.py'), 'changed after\n');
    assert.ok(parseBlock((await stop(d)).stdout).includes('billing/m.py'), 'changed past what main holds: judged');
  });

  // Many paths are asked what main holds at once: the cost of a judgment is not a git spawn per path,
  // which past a few hundred files outlasts the 5 s a hook after a Bash call has.
  test('main is asked of many paths in a few spawns; the set named is the same, odd names included', async () => {
    const d = started();
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare'); git(d, 'remote', 'add', 'origin', origin);
    const wt = join(fresh('wt'), 'w');
    git(d, 'worktree', 'add', '-q', '-b', 'merged', wt);
    for (let i = 0; i < 40; i++) writeFileSync(join(wt, 'billing', `m${i}.py`), 'merged\n');
    git(wt, 'add', '-A'); git(wt, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'merged by a human');
    git(wt, 'push', '-q', 'origin', 'merged:main');
    const named = [];
    for (let i = 0; i < 40; i++) writeFileSync(join(d, 'billing', `m${i}.py`), 'merged\n');
    for (let i = 0; i < 120; i++) { writeFileSync(join(d, 'billing', `n${i}.py`), 'new\n'); named.push(`billing/n${i}.py`); }
    for (const odd of ['a\nb.py', 'c\rd.py', '"q.py', 'sp ace.py']) { writeFileSync(join(d, 'billing', odd), 'new\n'); named.push(`billing/${odd}`); }
    writeFileSync(join(d, 'billing', 'e\nf.py'), 'merged\n');   // differs from nothing main holds: still named
    named.push('billing/e\nf.py');
    rmSync(join(d, 'billing', 'y.py')); named.push('billing/y.py');   // deleted: never what main holds
    const shim = fresh('shim'); const log = join(shim, 'calls');
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(shim, 'git'), `#!/bin/sh\necho x >> "${log}"\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const env = { ...baseEnv(), PATH: `${shim}:${process.env.PATH}` };
    const r = await runHook(ORACLE, { input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command: 'make' }, tool_response: {} }), env, cwd: d });
    assert.ok(parseBlock(r.stdout).includes('billing/n0.py'), r.stdout);
    const told = readLedger(d, 'events').filter((e) => e.kind === 'unpermitted_write').map((e) => e.paths.slice().sort());
    assert.deepEqual(told, [named.slice().sort()]);
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    assert.ok(calls < 40, `${calls} git spawns for ${named.length + 40} paths`);
  });

  test('a path git cannot hash costs only itself the excuse of being what main holds', async () => {
    const d = started();
    const origin = fresh('origin'); git(origin, 'init', '-q', '--bare'); git(d, 'remote', 'add', 'origin', origin);
    const wt = join(fresh('wt'), 'w');
    git(d, 'worktree', 'add', '-q', '-b', 'merged', wt);
    writeFileSync(join(wt, 'billing', 'eq.py'), 'merged\n'); git(wt, 'add', '-A');
    git(wt, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'merged by a human');
    git(wt, 'push', '-q', 'origin', 'merged:main');
    writeFileSync(join(d, 'billing', 'eq.py'), 'merged\n');
    git(d, 'config', 'filter.boom.clean', 'false'); git(d, 'config', 'filter.boom.required', 'true');
    writeFileSync(join(d, '.git', 'info', 'attributes'), 'billing/*.boom filter=boom\n');
    writeFileSync(join(d, 'billing', 'x.boom'), 'new\n');   // a required filter that fails: git cannot hash it
    await stop(d);
    assert.deepEqual(readLedger(d, 'events').filter((e) => e.kind === 'unpermitted_write').map((e) => e.paths), [['billing/x.boom']]);
  });

  test('a write outside the approved ceiling stops the turn; inside it, nothing', async () => {
    const d = started();
    ledgerMod.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'x', scope: 'src/**', proof: 'true' }, 's1');
    await runHook(MODE, { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: '/devanity go' }), env: baseEnv(), cwd: d });
    writeFileSync(join(d, 'src', 'x.py'), 'b\n');
    assert.equal((await stop(d)).stdout, '');
    writeFileSync(join(d, 'other.py'), 'b\n');
    const reason = parseBlock((await stop(d)).stdout);
    assert.ok(reason.includes('other.py') && reason.includes('C-1'), reason);
  });
});

describe('oracle: the session-start commit is gone', () => {
  test('an amend and a gc removed it: the claim is recorded as unmeasured, and the turn ends', async () => {
    const d = seedBuggyRepo('node --test');
    const start = git(d, 'rev-parse', 'HEAD').stdout.trim();
    mkdirSync(join(d, '.git', 'devanity'), { recursive: true });
    writeFileSync(join(d, '.git', 'devanity', 'events.jsonl'), JSON.stringify({ kind: 'session_start', session_id: 's1', head: start }) + '\n');
    git(d, 'add', '-A'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '--amend', '-qm', 'amended');
    git(d, 'reflog', 'expire', '--expire=now', '--all'); git(d, 'gc', '-q', '--prune=now');
    assert.notEqual(git(d, 'cat-file', '-e', start).status, 0, 'the start commit is gone');
    // a change still open: measured from HEAD in its place, the check would run
    writeFileSync(join(d, 'mod.js'), 'module.exports = (a, b) => b + a;\n');
    const r = await runHook(ORACLE, { input: stopPayload(d, claimVerified('node --test')), env: baseEnv(), cwd: d });
    const [proof] = readLedger(d, 'proofs');
    assert.deepEqual([r.code, r.stdout, proof.measured, proof.status], [0, '', null, 'VERIFIED'], JSON.stringify(proof));
  });
});
