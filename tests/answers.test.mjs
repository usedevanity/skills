// Tests for the 1.1.0 answer loop: an option answered by its number, options written with `|`,
// a frozen-test question a human grant already covers, a recap under an id the ledger suffixed,
// a `[DECIDE]` the form did not carry, and the cards a human reads (`pending`, `status`, `help`).
// node:test, no dependencies; every case spawns the hook against a temporary git repository.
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
const ORACLE = join(hooksDir, 'devanity-oracle.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-answers-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const repo = () => { const d = fresh(); spawnSync('git', ['init', '-q'], { cwd: d }); return d; };
function baseEnv() {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return env;
}
function run(script, input, cwd) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script], { env: baseEnv(), cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (code) => { clearTimeout(killer); done({ code, stdout, stderr }); });
    child.stdin.on('error', () => {}); child.stdin.write(input); child.stdin.end();
  });
}
const stop = (cwd, message) => run(ORACLE, JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd, transcript_path: join(cwd, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message }), cwd);
const say = (cwd, text) => run(MODE, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: text }), cwd);
const block = (id, question, options, axis = 'src/** × naming') => [
  `- **[DECIDE][blocking][${id}][rule] ${question}**`,
  `  - axis: ${axis}`,
  '  - rule: one answer settles every later case',
  `  - options: ${options}`,
  '  - recommendation: none',
].join('\n');
const record = (d, id) => ledger.decisions(d).find((x) => x.id === id);

describe('an option answered by its number', () => {
  test('`decide <id> 2` records the second option, by its label', async () => {
    const d = repo();
    await stop(d, block('G-1', 'How is a plan change charged?', 'prorate → by the day · full → the whole cycle'));
    const r = await say(d, '/devanity decide G-1 2');
    assert.match(r.stdout, /RECORDED: G-1 = full/);
    assert.equal(record(d, 'G-1').option, 'full');
  });

  test('options written with ` | ` are separate options', async () => {
    const d = repo();
    await stop(d, block('G-1', 'How many checks?', 'todas | uma'));
    assert.deepEqual(ledger.optionLabels('todas | uma'), ['todas', 'uma']);
    await say(d, '/devanity decide G-1 2');
    assert.equal(record(d, 'G-1').option, 'uma');
  });

  test('several numbers in one message', async () => {
    const d = repo();
    await stop(d, [block('G-1', 'First?', 'a → x · b → y', 'src/** × one'), block('G-2', 'Second?', 'c → x · d → y', 'src/** × two')].join('\n'));
    await say(d, '/devanity decide G-1 1, G-2 2');
    assert.equal(record(d, 'G-1').option, 'a');
    assert.equal(record(d, 'G-2').option, 'd');
  });

  test('a label that is itself a number wins over the position', async () => {
    const d = repo();
    await stop(d, block('G-1', 'How many retries?', '2 → two · 1 → one'));
    await say(d, '/devanity decide G-1 2');
    assert.equal(record(d, 'G-1').option, '2');
  });

  test('a number past the last option answers nothing', async () => {
    const d = repo();
    await stop(d, block('G-1', 'Which?', 'a → x · b → y'));
    const r = await say(d, '/devanity decide G-1 7');
    assert.match(r.stdout, /has 2 options/);
    assert.equal(record(d, 'G-1').status, 'pending');
  });
});

describe('questions that should not be asked twice', () => {
  test('a recap under the id as written, of a question the ledger stored under a suffix, is not queued again', async () => {
    const d = repo();
    await stop(d, block('G-4', 'Where may a check come from?', 'a → x · b → y', 'hooks × origin'));
    await stop(d, block('G-4', 'What does an answer write?', 'c → x · d → y', 'hooks × answers'));
    assert.ok(record(d, 'G-4-2'), 'a second question under a taken id is suffixed');
    await stop(d, block('G-4', 'O que uma resposta escreve?', 'c → x · d → y', 'hooks × answers'));
    assert.equal(record(d, 'G-4-3'), undefined, 'the reworded recap is the same question');
  });

  test('a frozen-test question a human grant covers is no longer owed', async () => {
    const d = repo();
    ledger.append(d, 'decisions', { id: 'T-tests-a-test-js', path: 'tests/a.test.js', kind: 'human', status: 'pending', by: 'agent', decide_kind: 'scope', question: 'A test that existed at the session\'s start changed: tests/a.test.js.', diff: '+ new ⏎ + newer ⏎ - old' }, 's1');
    assert.match((await say(d, '/devanity pending')).stdout, /T-tests-a-test-js/);
    await say(d, '/devanity allow tests/**');
    assert.doesNotMatch((await say(d, '/devanity pending')).stdout, /T-tests-a-test-js/);
  });

  test('a [DECIDE] the form did not carry stops the turn and says the form', async () => {
    const d = repo();
    const r = await stop(d, 'Plan.\n\n```\n[DECIDE][blocking][G-9]\naxis: x\noptions: a | b\n```\n');
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /not queued/);
    assert.match(out.reason, /- \*\*\[DECIDE\]\[blocking\]\[G-9\]\[rule\]/);
  });

  test('a fenced example with a template id is an example, not a question', async () => {
    const d = repo();
    const r = await stop(d, 'The form:\n\n```\n- **[DECIDE][blocking][<id>][rule] question**\n```\n');
    assert.equal(r.stdout, '');
  });
});

describe('what a human reads', () => {
  test('`pending` numbers the options, marks the recommended one and counts a test diff', async () => {
    const d = repo();
    await stop(d, ['- **[DECIDE][blocking][G-1][rule] How is a plan change charged?**', '  - axis: billing × proration', '  - options: prorate → by the day · full → the whole cycle', '  - recommendation: prorate, p=0.8'].join('\n'));
    ledger.append(d, 'decisions', { id: 'T-tests-a-test-js', path: 'tests/a.test.js', kind: 'human', status: 'pending', by: 'agent', decide_kind: 'scope', question: 'A test changed: tests/a.test.js.', diff: '+ new ⏎ + newer ⏎ - old' }, 's1');
    const out = (await say(d, '/devanity pending')).stdout;
    assert.match(out, /1\. prorate → by the day\s+\(recommended\)/);
    assert.match(out, /2\. full → the whole cycle/);
    assert.match(out, /\/devanity decide G-1 1/);
    assert.match(out, /\+2 \/ −1/);
    assert.match(out, /removed: old/);
  });

  test('`help` is answered by the hook: the lines a human types', async () => {
    const d = repo();
    const out = (await say(d, '/devanity help')).stdout;
    for (const line of ['/devanity go', '/devanity decide <id> <n>', '/devanity allow <glob>', '/devanity pending', '/devanity status', '/devanity off']) assert.ok(out.includes(line), line);
  });

  test('`status` carries the receipt: what devanity did in this repository', async () => {
    const d = repo();
    ledger.append(d, 'events', { kind: 'false_ready', reason: 'check passed before the fix (no oracle)' }, 's1');
    ledger.append(d, 'events', { kind: 'blocked', path: 'billing/x.js' }, 's1');
    const out = (await say(d, '/devanity status')).stdout;
    assert.match(out, /receipt .*1 "ready" the check did not back.*1 write held/);
  });

  test('a caught false "ready" is shown to the human, not only to the model', async () => {
    const d = repo();
    writeFileSync(join(d, 'mod.js'), 'module.exports = 1;\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node -e 0' } } }));
    spawnSync('git', ['add', '-A'], { cwd: d }); spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'base'], { cwd: d });
    writeFileSync(join(d, 'mod.js'), 'module.exports = 2;\n');
    const r = await stop(d, 'Done.\n\n```\ndevanity-proof:\n  failed_before: yes\n  passed_after: yes\n  status: VERIFIED\n  pending: 0\n```\n');
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.systemMessage, /devanity caught a "ready"/);
  });
});

describe('the band reads one JSON view of what is owed', () => {
  const band = (cwd) => JSON.parse(spawnSync(process.execPath, [MODE, '--band'], { cwd, env: baseEnv(), encoding: 'utf8' }).stdout);

  test('nothing owed, nothing open: an empty view', () => {
    const v = band(repo());
    assert.deepEqual([v.change, v.owed, v.areas, v.go], [null, [], [], false]);
  });

  test('a question carries its numbered options and the line each one types', async () => {
    const d = repo();
    await stop(d, ['- **[DECIDE][blocking][G-1][rule] How is a plan change charged?**', '  - axis: billing × proration', '  - options: prorate → by the day · full → the whole cycle', '  - recommendation: full, p=0.8'].join('\n'));
    const v = band(d);
    assert.equal(v.owed[0].id, 'G-1');
    assert.deepEqual(v.owed[0].options, [
      { n: 1, label: 'prorate', recommended: false, line: '/devanity decide G-1 1' },
      { n: 2, label: 'full', recommended: true, line: '/devanity decide G-1 2' },
    ]);
  });

  test('an open change waiting for its launch offers `go`; outside git the view is empty, never an error', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'src/**': { tier: 'high-risk' } } }));
    await stop(d, 'Plan.\n\ndevanity-contract:\n  id: C-1\n  phase: EXECUTE\n  intent: x\n  scope: src/**\n  proof: node -e 0\n');
    const v = band(d);
    assert.equal(v.change.id, 'C-1'); assert.equal(v.go, true);
    assert.deepEqual(band(fresh('nogit')).owed, []);
  });
});
