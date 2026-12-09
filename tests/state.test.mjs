// Phase C, slice C4 (docs/evolution/FASE-C.md): the state lives in the tree. A finding a measured
// proof closed and a question a human answered each leave one file under `.devanity/`, written by a
// hook and by nothing else, so a session with no memory in a fresh clone reads what was settled.
// The records state; they never authorize. node:test, no dependencies.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooks = join(root, 'plugin', 'hooks');
const ORACLE = join(hooks, 'devanity-oracle.js');
const MODE = join(hooks, 'devanity-mode.js');
const GUARD = join(hooks, 'devanity-guard.js');
const state = require(join(hooks, 'devanity-state.js'));
const ledgerMod = require(join(hooks, 'devanity-ledger.js'));

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-state-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commitAll = (cwd, msg = 'base') => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', msg); };
const write = (cwd, rel, text) => { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), text); };
const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of ['GITHUB_EVENT_PATH', 'NODE_TEST_CONTEXT', 'DEVANITY_AUTONOMOUS', 'CI', 'DEVANITY_GUARDS', 'CLAUDE_CODE_ENTRYPOINT', 'DEVANITY_BALANCE_COMPARE', 'DEVANITY_AUTHORITY']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
};
const run = (file, cwd, input, env = cleanEnv()) => new Promise((done) => {
  const child = spawn(process.execPath, [file], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  child.on('close', (code) => done({ code, stdout, stderr }));
  child.stdin.end(JSON.stringify(input));
});
const events = (d, kind) => ledgerMod.read(d, 'events').filter((e) => e.kind === kind);
const TEST_FILE = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";
const KEY = 'mod.js:add:verification-loop:wrong-operator';
const MAP = { version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' }, 'billing/**': { tier: 'high-risk' } } };

// HEAD holds a buggy module; the working tree holds the fix and its test, so the declared check
// measures VERIFIED.
function repo({ fixed = true } = {}) {
  const d = fresh(); git(d, 'init', '-q');
  write(d, 'mod.js', 'module.exports = (a, b) => a - b;\n');
  write(d, 'package.json', '{}\n');
  write(d, 'devanity.rules.json', JSON.stringify(MAP, null, 2) + '\n');
  commitAll(d);
  if (fixed) write(d, 'mod.js', 'module.exports = (a, b) => a + b;\n');
  write(d, 'mod.test.js', TEST_FILE);
  return d;
}
const proofBlock = '```\ndevanity-proof:\n  failed_before: yes\n  passed_after: yes\n  probes: 0/0\n  status: VERIFIED\n  pending: 0\n```\n';
const fixedReport = (heading) => `${heading}\n### Files changed                    oracle: mod.test.js · implementation: mod.js\n\n${proofBlock}`;
const stop = (d, message, more = {}, env = cleanEnv()) => run(ORACLE, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message, ...more }, env);
const say = (d, text) => run(MODE, d, { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: text });
const closedFiles = (d) => (existsSync(join(d, '.devanity', 'closed')) ? readdirSync(join(d, '.devanity', 'closed')) : []);
const decideBlock = (id, axis, rule) => [
  `- **[DECIDE][blocking][${id}][rule] What holds for ${rule}?**`,
  `  - axis: ${axis}`, `  - rule: ${rule}`,
  '  - options: prorate → partial refunds by day · full → the whole period is refunded',
  '  - recommendation: prorate p=0.8',
].join('\n');

describe('C4, a finding a measured proof closed is a file in the tree', () => {
  test('a `Finding fixed` report whose proof the oracle measures VERIFIED leaves one record, by Key, with the commit it stood on', async () => {
    const d = repo();
    const r = await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.equal(r.stdout, '', r.stdout);
    const recs = state.read(d, 'closed');
    assert.equal(recs.length, 1);
    assert.equal(recs[0].key, KEY);
    assert.equal(recs[0].head, git(d, 'rev-parse', 'HEAD').stdout.trim());
    assert.equal(recs[0].check, 'node --test mod.test.js');
    assert.match(recs[0].file, /^\.devanity\/closed\/[0-9a-f]{24}\.json$/);
    assert.ok(readFileSync(join(d, recs[0].file), 'utf8').endsWith('}\n'));
    assert.equal(events(d, 'state_write').length, 1);
    // the same Key closed again is the same file, never a second one
    await stop(d, fixedReport(`### Finding fixed [G-001, ${KEY}]`));
    assert.equal(closedFiles(d).length, 1);
  });

  test('nothing is closed by a claim the check refutes, an honest NOT_VERIFIED, a report with no proof, or a node\'s stop', async () => {
    const broken = repo({ fixed: false });
    write(broken, 'mod.js', 'module.exports = (a, b) => a * b;\n');
    const r = await stop(broken, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.ok(r.stdout.includes('"decision":"block"'), r.stdout);
    assert.deepEqual(closedFiles(broken), []);
    const honest = repo();
    await stop(honest, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`).replace('status: VERIFIED', 'status: NOT_VERIFIED: not run'));
    await stop(honest, `### Finding fixed [G-001] (Key: ${KEY})\n\nDone.\n`);
    assert.deepEqual(closedFiles(honest), []);
    const node = repo();
    const transcript = join(node, 'agent.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`) }] } }) + '\n');
    await run(ORACLE, node, { hook_event_name: 'SubagentStop', session_id: 's1', cwd: node, agent_id: 'a1', agent_type: 'devanity:implementer', agent_transcript_path: transcript, stop_hook_active: false });
    assert.deepEqual(closedFiles(node), []);
  });

  test('only a heading at the margin, outside a fence, with a whole Key closes; text an agent wrote is stored clipped and as data', async () => {
    const d = repo();
    const quoted = `Earlier report:\n\n\`\`\`md\n### Finding fixed [G-009] (Key: other.js:f:verification-loop:quoted)\n\`\`\`\n\n- ### Finding fixed [G-008] (Key: other.js:f:verification-loop:listed)\n\n### Finding fixed [G-007] (Key: not-a-key)\n\n${proofBlock}`;
    await stop(d, quoted);
    assert.deepEqual(closedFiles(d), []);
    const long = `src/${'a'.repeat(600)}.js:f:verification-loop:x`;
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})\n### Finding fixed [G-002] (Key: ${long})\n### Finding fixed [G-003] (Key: a.js:f\u001b[2J:verification-loop:esc)`));
    assert.deepEqual(state.read(d, 'closed').map((x) => x.key), [KEY]);
  });

  test('the record is written inside the tree or not at all: a link in its way is never followed', { skip: process.platform === 'win32' }, async () => {
    const d = repo();
    const outside = fresh('outside');
    symlinkSync(outside, join(d, '.devanity'));
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(events(d, 'state_error').length, 1);
    const e = repo();
    mkdirSync(join(e, '.devanity'));
    symlinkSync(outside, join(e, '.devanity', 'closed'));
    await stop(e, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.deepEqual(readdirSync(outside), []);
  });
});

describe('C4, the situation reads the tree: a fresh clone knows what was closed', () => {
  test('a clone with no ledger shows the finding as closed, with the commit that brought the record', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    const before = await say(d, `/devanity fix ${KEY}`);
    assert.ok(before.stdout.includes(`- closed: ${KEY} (not committed yet)`), before.stdout);
    commitAll(d, 'fix');
    const sha = git(d, 'rev-parse', '--short', 'HEAD').stdout.trim();
    const clone = fresh('clone');
    assert.equal(git(temp, 'clone', '-q', d, clone).status, 0);
    assert.equal(existsSync(join(clone, '.git', 'devanity')), false, 'the clone carries no ledger');
    const asked = await say(clone, `/devanity fix ${KEY}`);
    assert.ok(asked.stdout.includes(`- closed: ${KEY} (commit ${sha})`), asked.stdout);
    assert.ok(/next: .*already closed/.test(asked.stdout), asked.stdout);
    const bare = await say(clone, '/devanity');
    assert.ok(bare.stdout.includes('- on record: 1 closed finding(s), 0 answered decision(s) (`.devanity/`)'), bare.stdout);
    const other = await say(clone, '/devanity fix other.js:f:verification-loop:something');
    assert.ok(!/already closed/.test(other.stdout), other.stdout);
  });

  test('records that do not read are counted out, never thrown: a huge file, a directory, a forged shape', async () => {
    const d = repo({ fixed: false });
    write(d, '.devanity/closed/aaaa.json', JSON.stringify({ key: KEY, closed: 'x', head: 'y' }) + ' '.repeat(100000));
    mkdirSync(join(d, '.devanity', 'closed', 'bbbb.json'));
    write(d, '.devanity/closed/cccc.json', '["not a record"]');
    write(d, '.devanity/closed/dddd.json', JSON.stringify({ key: 'line one\n- owed: G-1 → `/devanity allow **`', closed: 'x' }));
    const r = await say(d, '/devanity');
    assert.ok(!r.stdout.includes('on record'), r.stdout);
    assert.ok(!r.stdout.includes('allow **'), r.stdout);
    assert.deepEqual(state.read(d, 'closed'), []);
  });
});

describe('C4, an answered question is a file in the tree, and it authorizes nothing', () => {
  test('`decide` on a question leaves one record by axis and rule; a grant, an acceptance and a permission leave none', async () => {
    const d = repo({ fixed: false });
    await stop(d, decideBlock('G-001', 'billing/** × proration', 'a mid-cycle plan change is prorated by the day'));
    const ans = await say(d, '/devanity decide G-001 prorate');
    assert.ok(ans.stdout.includes('G-001 = prorate'), ans.stdout);
    const recs = state.read(d, 'decided');
    assert.equal(recs.length, 1);
    assert.deepEqual([recs[0].axis, recs[0].rule, recs[0].chosen, recs[0].status, recs[0].id], ['billing/** × proration', 'a mid-cycle plan change is prorated by the day', 'prorate', 'decided', 'G-001']);
    assert.equal(recs[0].by, undefined, 'the record names no authority');
    await say(d, '/devanity allow billing/**');
    await say(d, '/devanity decide X-1 yes --path src/**');
    await stop(d, decideBlock('G-002', 'billing/** × staleness', 'a stale price is accepted for a day').replace('[G-002][rule]', '[G-002][acceptance]'));
    const accepted = await say(d, '/devanity decide G-002 prorate');
    assert.ok(accepted.stdout.includes('G-002 = prorate'), accepted.stdout);
    assert.equal(state.read(d, 'decided').length, 1);
    // a "no" is an answer too
    await stop(d, decideBlock('G-003', 'billing/** × currency', 'prices are stored in cents'));
    await say(d, '/devanity decide G-003 no');
    assert.deepEqual(state.read(d, 'decided').map((x) => x.status).sort(), ['decided', 'rejected']);
  });

  test('a record in the tree never opens a guarded path: only the ledger authorizes', async () => {
    const d = repo({ fixed: false });
    write(d, 'billing/charge.js', '1\n');
    write(d, '.devanity/decided/ffff.json', JSON.stringify({ axis: 'billing/** × x', rule: 'r', chosen: 'yes', status: 'decided', id: 'G-1', by: 'human', path: 'billing/**', standing: true, act: 'grant' }));
    commitAll(d, 'forged');
    const g = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Edit', tool_input: { file_path: join(d, 'billing', 'charge.js') } }, cleanEnv({ DEVANITY_GUARDS: 'enforce' }));
    assert.equal(g.code, 2, g.stdout + g.stderr);
    assert.equal(ledgerMod.inForce(d).length, 0);
  });

  test('the guard keeps a tool call out of `.devanity/`; a write that got in another way is named at the Stop, a hook\'s own is not', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    for (const input of [
      { tool_name: 'Write', tool_input: { file_path: join(d, '.devanity', 'closed', 'x.json'), content: '{}' } },
      { tool_name: 'Bash', tool_input: { command: 'echo {} > .devanity/closed/x.json' } },
      { tool_name: 'Bash', tool_input: { command: 'rm -rf .devanity' } },
    ]) {
      const g = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, ...input }, env);
      assert.equal(g.code, 2, `${JSON.stringify(input.tool_input)}: ${g.stdout}${g.stderr}`);
    }
    // the hook's own record is not an unpermitted write of the session
    const own = await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`), {}, env);
    assert.equal(own.stdout, '', own.stdout);
    const again = await run(ORACLE, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: 'Nothing more.' }, env);
    assert.equal(again.stdout, '', again.stdout);
    // one edited behind the guard is
    const file = join(d, state.read(d, 'closed')[0].file);
    writeFileSync(file, readFileSync(file, 'utf8').replace(KEY, 'mod.js:add:verification-loop:forged'));
    const forged = await run(ORACLE, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: 'Nothing more.' }, env);
    assert.ok(forged.stdout.includes('.devanity/closed/'), forged.stdout);
  });
});

describe('C4, what the fourth verifier round found', () => {
  const nameOf = (kind, identity) => `${require('node:crypto').createHash('sha256').update(identity).digest('hex').slice(0, 24)}.json`;

  test('a Key holding brackets or parentheses closes, in either heading form', async () => {
    const key = 'app/[id]/page.tsx:GET:verification-loop:missing-auth';
    const d = repo();
    assert.equal((await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${key})`))).stdout, '');
    const e = repo();
    assert.equal((await stop(e, fixedReport(`### Finding fixed [G-001, app/(shop)/cart.ts:handler():verification-loop:missing-auth]`))).stdout, '');
    assert.deepEqual([state.read(d, 'closed').map((r) => r.key), state.read(e, 'closed').map((r) => r.key)], [[key], ['app/(shop)/cart.ts:handler():verification-loop:missing-auth']]);
  });

  test('the hook\'s own record never changes the next verdict, nor counts as unreviewed work', async () => {
    const d = repo();
    const map = { version: 1, defaults: { tier: 'high-risk' }, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' }, 'mod.test.js': { tier: 'normal' }, 'package.json': { tier: 'normal' }, 'devanity.rules.json': { tier: 'normal' } } };
    write(d, 'devanity.rules.json', JSON.stringify(map, null, 2) + '\n');
    git(d, 'add', 'devanity.rules.json'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'map');
    assert.equal((await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`))).stdout, '');
    assert.equal(state.read(d, 'closed').length, 1);
    const again = await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.equal(again.stdout, '', again.stdout);
    assert.equal(events(d, 'false_ready').length, 0);
    commitAll(d, 'fix');
    // an area the map has no entry for: the answer writes the record and leaves the map as it is
    await stop(d, decideBlock('G-002', 'payments × currency', 'prices are stored in cents'));
    await say(d, '/devanity decide G-002 prorate');
    const sit = await say(d, '/devanity add a toggle');
    assert.ok(!sit.stdout.includes('unreviewed'), sit.stdout);
  });

  test('the guard keeps a directory made at `.devanity`, and a redirect whose target it cannot name, out', async () => {
    const d = repo();
    mkdirSync(join(d, 'sub'));
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    for (const command of ['mkdir .devanity', 'mkdir -p .devanity/closed', `mkdir -p .devanity/closed/${'a'.repeat(24)}.json`, 'echo x > "$PWD/.devanity/closed/x.json"']) {
      const g = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command } }, env);
      assert.equal(g.code, 2, `${command}: ${g.stdout}${g.stderr}`);
    }
    const ok = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command: 'mkdir -p sub/new' } }, env);
    assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  });

  test('an answered question that leaves no record says so in the ledger', async () => {
    const d = repo({ fixed: false });
    await stop(d, decideBlock('G-001', 'billing/** × proration', 'x').replace('  - rule: x\n', ''));
    await say(d, '/devanity decide G-001 prorate');
    assert.equal(state.read(d, 'decided').length, 0);
    assert.equal(events(d, 'state_skip').length, 1);
  });

  test('a record reads whole or not at all, and a closed record names a Key', () => {
    const d = repo({ fixed: false });
    const put = (kind, identity, rec) => write(d, `.devanity/${kind}/${nameOf(kind, identity)}`, JSON.stringify(rec));
    put('closed', KEY, { key: KEY, closed: 'x', head: 'a\nb' });
    put('closed', 'e', { key: 'e', closed: 'x' });
    put('closed', 'a:b:c:d', { key: 'a:b:c:d', closed: 'x', probes: { run: 1 } });
    assert.deepEqual(state.read(d, 'closed'), []);
    put('closed', KEY, { key: KEY, closed: 'x', head: 'abc' });
    assert.equal(state.read(d, 'closed').length, 1);
  });
});

describe('C4, what the fifth verifier round found', () => {
  test('the guard holds a write into `.devanity/` reached through a `cd`, from inside it, or through a brace', async () => {
    const d = repo();
    mkdirSync(join(d, '.devanity', 'closed'), { recursive: true });
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    const guard = (command, cwd = d) => run(GUARD, cwd, { hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name: 'Bash', tool_input: { command } }, env);
    for (const command of ['cd .devanity/closed && echo x > a.json', 'cd .devanity/closed; rm -f a.json', `mkdir -p {.devanity,.}/closed/${'a'.repeat(24)}.json`, 'cd .devanity && mkdir closed2']) {
      assert.equal((await guard(command)).code, 2, command);
    }
    assert.equal((await guard('mkdir newdir', join(d, '.devanity', 'closed'))).code, 2, 'mkdir from inside');
    assert.equal((await guard('echo x > b.json', join(d, '.devanity', 'closed'))).code, 2, 'redirect from inside');
    mkdirSync(join(d, 'sub'));
    assert.equal((await guard('cd sub && echo x > a.txt && mkdir more')).code, 0, 'elsewhere nothing changes');
  });

  test('a goal is told a finding is closed only when it carries that whole Key', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.ok((await say(d, `/devanity fix ${KEY}`)).stdout.includes(`- closed: ${KEY}`));
    const longer = await say(d, `/devanity fix ${KEY}-again`);
    assert.ok(!longer.stdout.includes('- closed:'), longer.stdout);
  });

  test('two Keys that differ only in their spaces are two records', () => {
    const d = repo({ fixed: false });
    assert.ok(state.write(d, 'closed', { key: 'a.js:f:loop:x  y', closed: 'now' }));
    assert.ok(state.write(d, 'closed', { key: 'a.js:f:loop:x y', closed: 'now' }));
    assert.equal(state.read(d, 'closed').length, 2);
  });

  test('in a shallow clone whose history stops after the record, no commit is named for it', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    commitAll(d, 'record');
    write(d, 'later.txt', '1\n'); commitAll(d, 'later');
    const shallow = fresh('shallow');
    git(temp, 'clone', '-q', '--depth', '1', `file://${d}`, shallow);
    const r = await say(shallow, `/devanity fix ${KEY}`);
    assert.ok(r.stdout.includes(`- closed: ${KEY} (not in this shallow clone)`), r.stdout);
  });
});

describe('C4, what the sixth verifier round found', () => {
  test('a record a hook wrote stays its own in every worktree that shares the ledger, and is never an old test changed', async () => {
    const d = repo();
    assert.equal((await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`))).stdout, '');
    const rel = state.read(d, 'closed')[0].file;
    // another session's write of the same record, with other content, is the latest in the shared ledger
    ledgerMod.append(d, 'events', { kind: 'state_write', path: rel, sha: 'f'.repeat(64) }, 's2');
    assert.ok(state.isOwn(d, rel), 'a content any hook wrote is the hook\'s');
    // a map whose test globs cover the record: the hook rewriting its committed record changes no verdict
    const e = repo();
    write(e, 'devanity.rules.json', JSON.stringify({ ...MAP, tests: ['*.test.js', '*.json'] }, null, 2) + '\n');
    await stop(e, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    commitAll(e, 'closed once');
    write(e, 'mod.js', 'module.exports = (a, b) => a - b;\n'); commitAll(e, 'regressed');
    write(e, 'mod.js', 'module.exports = (a, b) => b + a;\n');
    const again = await stop(e, fixedReport(`### Finding fixed [G-002] (Key: ${KEY})`));
    assert.equal(again.stdout, '', again.stdout);
  });

  test('a Key is whole only where text around it stops it: a longer Key is not the closed one', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    for (const goal of [`${KEY}+edge`, `${KEY}#2`, `${KEY}=x`, `+${KEY}`, `@${KEY}`]) {
      assert.ok(!(await say(d, `/devanity fix ${goal}`)).stdout.includes('- closed:'), goal);
    }
    for (const goal of [`${KEY}.`, `\`${KEY}\``, `"${KEY}", then the rest`]) {
      assert.ok((await say(d, `/devanity fix ${goal}`)).stdout.includes(`- closed: ${KEY}`), goal);
    }
  });
});

describe('C4, what the seventh verifier round found', () => {
  const ago = (file) => spawnSync('touch', ['-d', '2 days ago', file]);

  test('a record no hook wrote is named at the Stop whatever its mtime, and when the repository ignores it', async () => {
    for (const hide of [false, true]) {
      const d = repo();
      const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
      await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Read', tool_input: { file_path: join(d, 'mod.js') } }, env);
      const rel = `.devanity/closed/${require('node:crypto').createHash('sha256').update(KEY).digest('hex').slice(0, 24)}.json`;
      write(d, rel, JSON.stringify({ key: KEY, closed: '2020-01-01T00:00:00.000Z' }) + '\n');
      if (hide) write(d, '.git/info/exclude', '.devanity/\n'); else ago(join(d, rel));
      const r = await stop(d, 'Nothing more.', {}, env);
      assert.ok(r.stdout.includes(rel), `${hide ? 'ignored' : 'old mtime'}: ${r.stdout}`);
    }
  });

  test('a record on disk that HEAD does not hold is not committed yet, whatever commit once added that path', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    commitAll(d, 'fix');
    git(d, 'rm', '-rq', '.devanity'); write(d, 'mod.js', 'module.exports = (a, b) => a - b;\n'); commitAll(d, 'reopen');
    write(d, 'mod.js', 'module.exports = (a, b) => a + b;\n');
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    const sit = await say(d, `/devanity fix ${KEY}`);
    assert.ok(sit.stdout.includes(`- closed: ${KEY} (not committed yet)`), sit.stdout);
  });

  test('a commit holding only the hook\'s own records leaves the proof of the commit below it standing', async () => {
    const d = repo();
    const bare = fresh('origin'); git(bare, 'init', '-q', '--bare');
    git(d, 'remote', 'add', 'origin', bare); git(d, 'push', '-q', '-u', 'origin', 'HEAD');
    await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Read', tool_input: { file_path: join(d, 'mod.js') } });
    git(d, 'add', 'mod.js', 'mod.test.js'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'fix');
    assert.equal((await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`))).stdout, '');
    assert.ok(!(await say(d, '/devanity add a toggle')).stdout.includes('unreviewed'));
    commitAll(d, 'record');
    const sit = await say(d, '/devanity add a toggle');
    assert.ok(!sit.stdout.includes('unreviewed'), sit.stdout);
    // a record no hook wrote, committed alone, is work nobody reviewed
    write(d, '.devanity/closed/0123456789abcdef01234567.json', '{"key":"a:b:c:d","closed":"2020-01-01T00:00:00.000Z"}\n');
    commitAll(d, 'forged');
    assert.ok((await say(d, '/devanity add a toggle')).stdout.includes('unreviewed'));
  });

  test('a heading whose marks are followed by a tab closes, as a heading it is', async () => {
    const d = repo();
    assert.equal((await stop(d, fixedReport(`###\tFinding fixed [G-001] (Key: ${KEY})`))).stdout, '');
    assert.deepEqual(state.read(d, 'closed').map((r) => r.key), [KEY]);
  });
});

describe('C4, what the eighth verifier round found', () => {
  const guardEnv = () => cleanEnv({ DEVANITY_GUARDS: 'enforce' });
  const pre = (d, input, env) => run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, ...input }, env);

  test('a committed record edited behind assume-unchanged or skip-worktree is named at the Stop', async () => {
    for (const flag of ['--assume-unchanged', '--skip-worktree']) {
      const d = repo();
      await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
      commitAll(d, 'fix');
      const env = guardEnv();
      await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's2', cwd: d, tool_name: 'Read', tool_input: { file_path: join(d, 'mod.js') } }, env);
      const rel = `.devanity/closed/${readdirSync(join(d, '.devanity', 'closed'))[0]}`;
      git(d, 'update-index', flag, rel);
      writeFileSync(join(d, rel), readFileSync(join(d, rel), 'utf8').replace(/"closed": "[^"]*"/, '"closed": "2001-01-01T00:00:00.000Z"'));
      const r = await run(ORACLE, d, { hook_event_name: 'Stop', session_id: 's2', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: 'Nothing more.' }, env);
      assert.ok(r.stdout.includes(rel), `${flag}: ${r.stdout}`);
    }
  });

  test('a proof stands through twenty record-only commits', async () => {
    const d = repo();
    const bare = fresh('origin'); git(bare, 'init', '-q', '--bare');
    git(d, 'remote', 'add', 'origin', bare); git(d, 'push', '-q', '-u', 'origin', 'HEAD');
    await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Read', tool_input: { file_path: join(d, 'mod.js') } });
    git(d, 'add', 'mod.js', 'mod.test.js'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'fix');
    // every proof stands on the fix: the twenty records are written first, then committed one by one
    for (const part of [0, 1]) {
      const heads = Array.from({ length: 10 }, (_, i) => `### Finding fixed [G-${part}${i}] (Key: mod.js:add:verification-loop:case-${part}${i})`);
      assert.equal((await stop(d, `${heads.join('\n')}\n${fixedReport('')}`)).stdout, '');
    }
    const files = readdirSync(join(d, '.devanity', 'closed'));
    assert.equal(files.length, 20);
    for (const f of files) { git(d, 'add', join('.devanity', 'closed', f)); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', f); }
    assert.equal(git(d, 'rev-list', '--count', '@{upstream}..HEAD').stdout.trim(), '21');
    const sit = await say(d, '/devanity add a toggle');
    assert.ok(!sit.stdout.includes('unreviewed'), sit.stdout);
  });

  test('the guard holds `.devanity` named whole, never a name that only begins with it', async () => {
    const d = repo();
    const env = guardEnv();
    for (const command of ['cp x.json {a,.devanityx}/', 'cp x.json {.devanity.bak,sub}/', 'cd "a,.devanity" && echo x > b']) {
      assert.equal((await pre(d, { tool_name: 'Bash', tool_input: { command } }, env)).code, 0, command);
    }
    for (const command of ['cp x.json {a,.devanity}/', 'cp x.json {.devanity/closed,sub}/', 'mkdir -p {a,.devanity}/closed']) {
      assert.equal((await pre(d, { tool_name: 'Bash', tool_input: { command } }, env)).code, 2, command);
    }
  });
});

describe('C4, what the ninth verifier round found', () => {
  test('a fence opened in a list item hides what it quotes, and the heading after it closes', async () => {
    for (const marker of ['-', '1.']) {
      const d = repo();
      const pad = ' '.repeat(marker.length + 1);   // the item's text begins past its marker
      const msg = [`${marker} \`\`\``, `${pad}### Finding fixed [G-9] (Key: src/q.js:fn:loop:quoted)`, `${pad}\`\`\``, '', `### Finding fixed [G-1] (Key: ${KEY})`, '', fixedReport('')].join('\n');
      assert.equal((await stop(d, msg)).stdout, '');
      assert.deepEqual(state.read(d, 'closed').map((r) => r.key), [KEY], marker);
    }
  });

  test('a Key repeated in another case takes one place among the ten', async () => {
    const d = repo();
    const keys = Array.from({ length: 10 }, (_, i) => `mod.js:add:verification-loop:case-${i}`);
    const heads = [...keys, keys[0].toUpperCase()].map((k, i) => `### Finding fixed [G-${i}] (Key: ${k})`);
    heads.splice(1, 0, heads.pop());
    assert.equal((await stop(d, `${heads.join('\n')}\n${fixedReport('')}`)).stdout, '');
    assert.equal(state.read(d, 'closed').length, 10);
  });
});

describe('C4, what the tenth verifier round found', () => {
  const { findFixed } = require(join(hooks, 'devanity-oracle.js'));

  test('a fence is closed only by a line CommonMark closes it with: a tab or a no-break space is no margin', () => {
    const head = '### Finding fixed [G-001] (Key: src/a.js:fn:loop:rule)';
    for (const closer of ['\t```', '  \t```', ' ```', '\t~~~']) {
      const fence = closer.includes('~') ? '~~~' : '```';
      assert.deepEqual(findFixed(`${fence}\nx\n${closer}\n${head}\n${fence}`), [], JSON.stringify(closer));
    }
    assert.deepEqual(findFixed(`\`\`\`\nx\n   \`\`\`\n${head}`), ['src/a.js:fn:loop:rule'], 'three spaces still close');
  });

  test('a list item ends where a line less indented than its text begins: a fence it held ends with it', () => {
    const head = '### Finding fixed [G-001] (Key: src/a.js:fn:loop:rule)';
    assert.deepEqual(findFixed(`- \`\`\`\n  x\n\`\`\`\n${head}\n\`\`\``), [], 'the margin ``` opens a new fence');
    assert.deepEqual(findFixed(`- \`\`\`\n  x\ntext\n${head}`), ['src/a.js:fn:loop:rule'], 'text at the margin ends the item and its fence');
  });

  test('a forged record committed this session is named even when the tree holds the hook\'s bytes again', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Read', tool_input: { file_path: join(d, 'mod.js') } }, env);
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`), {}, env);
    const rel = `.devanity/closed/${readdirSync(join(d, '.devanity', 'closed'))[0]}`;
    const own = readFileSync(join(d, rel), 'utf8');
    writeFileSync(join(d, rel), own.replace(/"closed": "[^"]*"/, '"closed": "2001-01-01T00:00:00.000Z"'));
    commitAll(d, 'forged');
    writeFileSync(join(d, rel), own);
    const r = await run(ORACLE, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: 'Nothing more.' }, env);
    assert.ok(r.stdout.includes(rel), r.stdout);
  });

  test('a record a merge commit brought is named by that commit', async () => {
    const d = repo();
    await stop(d, fixedReport(`### Finding fixed [G-001] (Key: ${KEY})`));
    assert.equal(state.read(d, 'closed').length, 1);
    git(d, 'add', 'mod.js', 'mod.test.js'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'fix');
    const main = git(d, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();
    git(d, 'checkout', '-qb', 'side'); write(d, 'side.txt', 'x\n'); git(d, 'add', 'side.txt'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'side');
    git(d, 'checkout', '-q', main);
    git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'merge', '-q', '--no-ff', '--no-commit', 'side');
    git(d, 'add', '.devanity'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'merge with record');
    const sha = git(d, 'rev-parse', '--short', 'HEAD').stdout.trim();
    const sit = await say(d, `/devanity fix ${KEY}`);
    assert.ok(sit.stdout.includes(`- closed: ${KEY} (commit ${sha})`), sit.stdout);
  });

  test('the guard holds `builtin cd` into `.devanity` as it holds `cd`', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    for (const command of ['builtin cd .devanity && echo x > closed/a.json', 'builtin pushd .devanity && echo x > a.json']) {
      const g = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command } }, env);
      assert.equal(g.code, 2, command);
    }
  });
});

describe('C4, what the eleventh verifier round found', () => {
  const { findFixed } = require(join(hooks, 'devanity-oracle.js'));
  const K = 'src/a.js:fn:loop:rule';
  const H = `### Finding fixed [G-001] (Key: ${K})`;

  test('a fix report is read with the containers CommonMark reads it with (each case as micromark renders it)', () => {
    const cases = [
      // [lines, CommonMark renders the heading]
      [['- item', '', '  ```', '  code', '```', H, '```'], false],
      [['- item', '  ```', '  code', '```', H, '```'], false],
      [['Some text', '2. ```', '   ```', H, '```'], false],
      [['- item', '', '  ```', '  code', '    ```', H], true],
      [['- a', '  - b', '', '    ```', '    x', '  ```', H, '```'], true],
      [['```', 'x', '```', H], true],
      [['- ```', '  x', H], true],
      [['- Quoting the earlier report, not claiming it:', '  ```', '  old log', '```', '### Finding fixed [G-009] (Key: billing/charge.js:charge:verification-loop:missing-auth)', '```', H], true],
    ];
    for (const [lines, heading] of cases) {
      const keys = findFixed(lines.join('\n'));
      assert.deepEqual(keys, heading ? [K] : [], JSON.stringify(lines));
    }
  });

  test('a message whose structure the reading does not follow closes nothing', () => {
    for (const lines of [['-', '   ~~~', H], ['* * * x', '```', H], ['> ```', H], ['text', '- ', H], ['- x', '\t```', H], ['- \ttext', '  ```', H, '```'], ['1. \ttext', '   ```', H]]) {
      assert.deepEqual(findFixed(lines.join('\n')), [], JSON.stringify(lines));
    }
  });

  test('a lone carriage return ends a line, as in CommonMark', () => {
    assert.deepEqual(findFixed(`x\r\`\`\`\n${H}\n\`\`\``), []);
    assert.deepEqual(findFixed(`\`\`\`\r\nx\r\n\`\`\`\r\n${H}`), [K], 'CRLF still reads as one ending');
  });

  test('the guard holds `builtin --` and `command --` before a `cd` into `.devanity`', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_GUARDS: 'enforce' });
    for (const command of ['builtin -- cd .devanity && echo x > closed/a.json', 'command -- cd .devanity && echo x > a.json', 'command -p -- cd .devanity && echo x > a.json']) {
      const g = await run(GUARD, d, { hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Bash', tool_input: { command } }, env);
      assert.equal(g.code, 2, command);
    }
  });
});

describe('C4, what the twelfth verifier round found', () => {
  const { findFixed } = require(join(hooks, 'devanity-oracle.js'));
  const K = 'src/a.js:fn:loop:rule';
  const H = `### Finding fixed [G-001] (Key: ${K})`;

  test('only a space or a tab is blank: a no-break space after a closing run, or alone in an item, is text', () => {
    assert.deepEqual(findFixed(['```', 'x', '```\u00a0', H, '```'].join('\n')), [], 'the fence stays open, as micromark reads it');
    assert.deepEqual(findFixed(['```', 'x', '```\u3000', H, '```'].join('\n')), []);
    assert.deepEqual(findFixed(['- \u00a0', '', H].join('\n')), [K], 'an item holding a no-break space is not empty');
  });

  test('a block that may end a paragraph the reading does not follow closes nothing', () => {
    for (const lines of [
      ['- # Notes', 'text', '  ```', H, '  ```'],   // a heading in an item's first line
      ['- foo', '  ===', 'bar', '  ```', H, '  ```'],   // a setext underline
      ['text', '---', H],
      ['- foo', '<div>', '', '  ```', H, '  ```'],   // an HTML block
      ['- <div>', '', '  ```', H, '  ```'],
    ]) assert.deepEqual(findFixed(lines.join('\n')), [], JSON.stringify(lines));
  });
});

describe('C4, what the thirteenth verifier round found', () => {
  const { findFixed } = require(join(hooks, 'devanity-oracle.js'));
  const K = 'src/a.js:fn:loop:rule';
  const H = `### Finding fixed [G-001] (Key: ${K})`;

  test('a quote is followed only when it holds paragraph text: any other block in it closes nothing', () => {
    for (const quoted of ['> ___', '>     code', '> <div>', '>\tx', '> ===', '>  - x']) {
      for (const lines of [['- a', `  ${quoted}`, 'b', '  ```', H, '  ```'], [quoted, 'b', '```', H, '```']]) {
        assert.deepEqual(findFixed(lines.join('\n')), [], JSON.stringify(lines));
      }
    }
    assert.deepEqual(findFixed(['> quoted text', 'more', '', H].join('\n')), [K], 'a quote of text, then the heading');
  });
});
