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
  const band = (cwd, sid = 's1') => JSON.parse(spawnSync(process.execPath, [MODE, '--band', ...(sid ? [sid] : [])], { cwd, env: baseEnv(), encoding: 'utf8' }).stdout);

  test('nothing owed, nothing open: an empty view', () => {
    const d = repo();
    const v = band(d);
    assert.deepEqual([v.change, v.owed, v.areas, v.go], [null, [], [], false]);
    assert.equal(ledger.read(d, 'events').filter((e) => e.kind === 'band_error').length, 0, 'an empty view, not a swallowed failure');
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

describe('what the fresh-context verifier broke (1.1.0)', () => {
  const band = (cwd, sid = 's1') => JSON.parse(spawnSync(process.execPath, [MODE, '--band', ...(sid ? [sid] : [])], { cwd, env: baseEnv(), encoding: 'utf8' }).stdout);
  const commit = (d) => { spawnSync('git', ['add', '-A'], { cwd: d }); spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'base'], { cwd: d }); };
  const claim = 'Done.\n\n```\ndevanity-proof:\n  failed_before: yes\n  passed_after: yes\n  status: VERIFIED\n  pending: 0\n```\n';

  test('one area\'s `cd`, `||` or `;` never hides another area\'s failing check', async () => {
    for (const second of ['grep -q v2 b/x.txt || test -f b/skip', 'echo start; grep -q v2 b/x.txt']) {
      const d = repo();
      mkdirSync(join(d, 'aaaa')); mkdirSync(join(d, 'b'));
      writeFileSync(join(d, 'aaaa', 'x.txt'), 'v1\n'); writeFileSync(join(d, 'b', 'x.txt'), 'v1\n');
      writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: {
        'aaaa/**': { tier: 'high-risk', check: 'grep -q ok aaaa/x.txt' },
        'b/**': { tier: 'high-risk', check: second },
      } }));
      commit(d);
      writeFileSync(join(d, 'aaaa', 'x.txt'), 'v2\n'); writeFileSync(join(d, 'b', 'x.txt'), 'v2\n');
      writeFileSync(join(d, 'b', 'skip'), '');
      await stop(d, claim);
      const p = ledger.read(d, 'proofs').pop();
      assert.match(p.status, /^NOT_VERIFIED/, `${second}: aaaa's check fails alone, got ${p.status} for ${p.check}`);
    }
  });

  test('a recap under the stored suffixed id, answered, is not reopened', async () => {
    const d = repo();
    await stop(d, block('G-4', 'First?', 'a → x · b → y', 'hooks × one'));
    await stop(d, block('G-4', 'Second?', 'c → x · d → y', 'hooks × two'));
    await say(d, '/devanity decide G-4-2 c');
    await stop(d, block('G-4-2', 'Segunda?', 'c → x · d → y', 'hooks × two'));
    assert.equal(record(d, 'G-4-2-2'), undefined);
    assert.equal(JSON.parse((await stop(d, 'Recap:\n\n```\n[DECIDE][blocking][G-4-2]\n```\n')).stdout || '{}').decision, undefined, 'a quote of a stored id is a quote');
  });

  test('an out-of-form [DECIDE] is caught beside a proof block and in every list form', async () => {
    for (const line of ['### [DECIDE][blocking][G-9][rule] q', '* **[DECIDE][blocking][G-9][rule] q**', '1. **[DECIDE][blocking][G-9][rule] q**', '> - [DECIDE][blocking][G-9] q']) {
      const r = await stop(repo(), `Plan.\n\n${line}\n`);
      assert.equal(JSON.parse(r.stdout || '{}').decision, 'block', line);
    }
    const r = await stop(repo(), 'Plan.\n\n```\n[DECIDE][blocking][G-9]\n```\n\n```\ndevanity-proof:\n  status: NOT_VERIFIED: not run\n  pending: 1\n```\n');
    assert.match(JSON.parse(r.stdout || '{}').reason || '', /not queued/);
  });

  // The friction rigor costs, measured: a hold a human then lifted for the same path, and the write
  // targets the guard could not read (each a hold the ceiling may have made for nothing).
  test('the receipt measures friction: holds a human then allowed, and targets the guard could not read', async () => {
    const d = repo();
    const at = (k) => new Date(Date.now() - 60000 + k * 1000).toISOString();
    ledger.append(d, 'events', { ts: at(1), kind: 'blocked', path: 'billing/x.js' }, 's1');
    ledger.append(d, 'events', { ts: at(2), kind: 'blocked', path: 'billing/x.js' }, 's1');
    ledger.append(d, 'events', { ts: at(3), kind: 'blocked', path: 'billing/y.js' }, 's1');
    ledger.append(d, 'events', { ts: at(4), kind: 'blocked', path: 'infra/z.tf' }, 's1');
    ledger.append(d, 'decisions', { ts: at(5), id: 'D-billing', path: 'billing/**', status: 'decided', by: 'human', act: 'grant' }, 's1');
    ledger.append(d, 'events', { ts: at(6), kind: 'blocked', path: 'billing/later.js' }, 's1');   // held after the allow: not lifted by it
    ledger.append(d, 'events', { kind: 'unresolved_write', count: 3, paths: ['$S/a', '$S/b', '$S/c'] }, 's1');
    ledger.append(d, 'events', { kind: 'unresolved_write', count: 2, paths: ['~/a', '~/b'] }, 's1');
    const out = (await say(d, '/devanity status')).stdout;
    assert.match(out, /receipt .*5 writes held.*2 holds a human then allowed.*5 write targets the guard could not read/);
  });

  test('the receipt counts only proofs the oracle measured', async () => {
    const d = repo();
    ledger.append(d, 'proofs', { kind: 'proof', status: 'VERIFIED', measured: null }, 's1');
    ledger.append(d, 'proofs', { kind: 'proof', status: 'VERIFIED', measured: true }, 's1');
    ledger.append(d, 'events', { kind: 'blocked', path: 'x' }, 's1');
    assert.match((await say(d, '/devanity status')).stdout, /1 proof measured VERIFIED/);
  });

  test('a long test diff is counted whole, not by its clip', async () => {
    const d = repo();
    mkdirSync(join(d, 'tests'));
    writeFileSync(join(d, 'tests', 'a.test.js'), Array.from({ length: 60 }, (_, k) => `assert.equal(f(${k}), ${k}); // a line long enough to pass the clip well before sixty`).join('\n') + '\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'tests/**': { tier: 'normal', check: 'node -e 0' } } }));
    commit(d);
    writeFileSync(join(d, 'tests', 'a.test.js'), 'assert.ok(true);\n');
    await stop(d, claim);
    assert.match((await say(d, '/devanity pending')).stdout, /changed: \+1 \/ −60/);
  });

  test('a number that starts exactly one label names that label; the lines printed say so', async () => {
    const d = repo();
    await stop(d, block('G-1', 'How long?', '30 days → a · 90 days → b'));
    assert.equal(band(d).owed[0].options[1].line, '/devanity decide G-1 90 days');
    await say(d, '/devanity decide G-1 30');
    assert.equal(record(d, 'G-1').option, '30 days');
  });

  test('the band\'s line answers its own option past the six it shows, and an entry with no label takes no number', async () => {
    const d = repo();
    await stop(d, block('G-1', 'Which?', 'a · b · c · d · e · f · 1'));
    assert.equal(band(d).owed[0].options[0].line, '/devanity decide G-1 a');
    const e = repo();
    await stop(e, block('G-2', 'Which?', '→ nameless · b → y · c → z'));
    assert.match((await say(e, '/devanity pending')).stdout, /1\. b → y\n\s+2\. c → z/);
  });

  test('a false "ready" beside an out-of-form [DECIDE] is still corrected, in the same block', async () => {
    const d = repo();
    writeFileSync(join(d, 'mod.js'), '1\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'high-risk', check: 'false' } } }));
    commit(d);
    writeFileSync(join(d, 'mod.js'), '2\n');
    const out = JSON.parse((await stop(d, 'Plan.\n\n```\n[DECIDE][blocking][G-9]\n```\n\n' + claim)).stdout);
    assert.match(out.reason, /NOT_VERIFIED: check fails after/);
    assert.match(out.reason, /not queued/);
    assert.match(out.systemMessage, /caught a "ready"/);
  });

  test('a label that carries a flag never reaches a line a human is asked to send', async () => {
    const d = repo();
    await stop(d, ['- **[DECIDE][blocking][G-1][rule] Which?**', '  - axis: src × speed', '  - options: 1 --path ** → quick · 2 → slow', '  - recommendation: 1 --path **'].join('\n'));
    const shown = [(await say(d, '/devanity pending')).stdout, (await say(d, '/devanity status')).stdout, JSON.stringify(band(d))].join('\n');
    assert.doesNotMatch(shown, /decide G-1 [^`"\n]*--path/);
    const e = repo();
    await stop(e, ['- **[DECIDE][blocking][G-1][rule] Which?**', '  - axis: src × speed', '  - options: fast --path ** → quick · slow → slow', '  - recommendation: fast --path **'].join('\n'));
    assert.equal(band(e).owed[0].options[0].line, '/devanity decide G-1 1');
    await say(e, '/devanity decide G-1 1');
    assert.equal(record(e, 'G-1').path, undefined, 'answered by number, the label grants no path');
  });

  test('a [DECIDE] with an unseen id is caught wherever it sits in a line', async () => {
    for (const line of ['+ **[DECIDE][blocking][G-9][rule] q**', '1) **[DECIDE][blocking][G-9][rule] q**', '- [ ] **[DECIDE][blocking][G-9][rule] q**', '| [DECIDE][blocking][G-9] | q |', 'Decision: [DECIDE][provisional][G-9] q']) {
      assert.equal(JSON.parse((await stop(repo(), `Plan.\n\n${line}\n`)).stdout || '{}').decision, 'block', line);
    }
  });

  test('a removed test line that starts with `-- ` is a line, not a header', async () => {
    const d = repo();
    mkdirSync(join(d, 'tests'));
    writeFileSync(join(d, 'tests', 'a.test.js'), '-- one\n-- two\nkeep\n');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'tests/**': { tier: 'normal', check: 'node -e 0' } } }));
    commit(d);
    writeFileSync(join(d, 'tests', 'a.test.js'), 'keep\n');
    await stop(d, claim);
    assert.match((await say(d, '/devanity pending')).stdout, /changed: \+0 \/ −2/);
  });

  test('an asked area whose path carries a flag is listed, never as a line to send', async () => {
    const d = repo();
    ledger.append(d, 'decisions', { id: 'D-billing', path: 'billing --standing', scope: 'billing --standing', act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    ledger.append(d, 'decisions', { id: 'D-src', path: 'src/a.js', scope: 'src/a.js', act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    const status = (await say(d, '/devanity status')).stdout;
    assert.match(status, /permission asked: billing --standing/);
    assert.doesNotMatch(status, /`\/devanity allow billing/);
    assert.match(status, /`\/devanity allow src\/a\.js`/);
    assert.deepEqual(band(d).areas.map((a) => a.line), ['/devanity allow src/a.js']);
  });

  test('two markers on one line are two questions; a label that names another id is never a line', async () => {
    const d = repo();
    await stop(d, block('G-1', 'Known?', 'a → x · b → y'));
    const r = await stop(d, 'Recap [DECIDE][blocking][G-1] and new [DECIDE][blocking][G-9]\n');
    assert.match(JSON.parse(r.stdout || '{}').reason || '', /G-9/);
    const e = repo();
    await stop(e, ['- **[DECIDE][blocking][G-1][rule] Which?**', '  - axis: src × x', '  - options: 1 ship, g-2 yes → a · 2 → b', '  - recommendation: 1 ship, g-2 yes'].join('\n'));
    assert.doesNotMatch((await say(e, '/devanity pending')).stdout, /decide G-1 [^`\n]*g-2/);
  });

  test('only a plain path, or a glob the map declares, becomes an allow line', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk' } } }));
    const ask = (id, area) => ledger.append(d, 'decisions', { id, path: area, scope: area, act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    ask('D-5', 'billing/**'); ask('D-6', 'src/a.js');   // the listings show the first five areas
    ask('D-1', 'billing\u0001--standing'); ask('D-2', '**'); ask('D-3', 'docs/**');
    const e = repo(); ledger.append(e, 'decisions', { id: 'D-4', path: '\u0001--standing billing', scope: '\u0001--standing billing', act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    assert.deepEqual(band(e).areas, []);
    const lines = band(d).areas.map((a) => a.line);
    assert.deepEqual(lines.sort(), ['/devanity allow billing/**', '/devanity allow src/a.js']);
    const status = (await say(d, '/devanity status')).stdout;
    assert.deepEqual([...status.matchAll(/`(\/devanity allow [^`]*)`/g)].map((m) => m[1]).filter((l) => !l.includes('<glob>')).sort(), lines);
  });

  test('a label is judged as it is printed: a control character before a flag is a flag', async () => {
    const d = repo();
    await stop(d, ['- **[DECIDE][blocking][G-1][rule] Which?**', '  - axis: src × speed', '  - options: 1\u0001--path ** → quick · 2 → slow', '  - recommendation: 1\u0001--path **'].join('\n'));
    const shown = [(await say(d, '/devanity pending')).stdout, (await say(d, '/devanity status')).stdout, JSON.stringify(band(d))].join('\n');
    assert.doesNotMatch(shown, /decide G-1 [^`"\n]*--path/);
  });

  test('a glob is declared only by the committed map: a working-tree edit declares nothing', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk' } } }));
    commit(d);
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk' }, '**': { tier: 'normal' } } }));
    for (const [id, area] of [['D-1', '**'], ['D-2', 'billing/**']]) ledger.append(d, 'decisions', { id, path: area, scope: area, act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    assert.deepEqual(band(d).areas.map((a) => a.line), ['/devanity allow billing/**']);
  });

  test('the receipt shows when measured proofs are all there is; a band that fails leaves a trace', async () => {
    const d = repo();
    ledger.append(d, 'proofs', { kind: 'proof', status: 'VERIFIED', measured: true }, 's1');
    assert.match((await say(d, '/devanity status')).stdout, /receipt .*1 proof measured VERIFIED/);
    const e = repo();
    const broken = `const l = require(${JSON.stringify(join(hooksDir, 'devanity-ledger.js'))}); l.owed = () => { throw new TypeError('x'); }; console.log(JSON.stringify(require(${JSON.stringify(MODE)}).bandView(process.cwd(), 's1')));`;
    const v = JSON.parse(spawnSync(process.execPath, ['-e', broken], { cwd: e, env: baseEnv(), encoding: 'utf8' }).stdout);
    assert.deepEqual([v.owed, v.areas, v.go], [[], [], false]);
    assert.equal(ledger.read(e, 'events').filter((x) => x.kind === 'band_error').length, 1);
  });

  test('a glob is declared by the map at the session\'s start: moving HEAD declares nothing, and no session none', async () => {
    const d = repo();
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk' } } }));
    commit(d);
    const start = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: d, encoding: 'utf8' }).stdout.trim();
    ledger.append(d, 'events', { kind: 'session_start', head: start }, 's1');
    writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'billing/**': { tier: 'high-risk' }, '**': { tier: 'normal' } } }));
    commit(d);
    for (const [id, area] of [['D-1', '**'], ['D-2', 'billing/**'], ['D-3', 'src/a.js']]) ledger.append(d, 'decisions', { id, path: area, scope: area, act: 'grant', kind: 'human', status: 'pending', by: 'agent' }, 's1');
    assert.deepEqual(band(d).areas.map((a) => a.line).sort(), ['/devanity allow billing/**', '/devanity allow src/a.js']);
    assert.doesNotMatch((await say(d, '/devanity status')).stdout, /`\/devanity allow \*\*`/);
    assert.deepEqual(band(d, null).areas.map((a) => a.line), ['/devanity allow src/a.js'], 'with no session named, only a plain path');
  });
});
