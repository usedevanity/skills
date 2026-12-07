// Tests for the situation (FASE-B 3.1): `/devanity` alone, or with a goal, makes the hook compute the
// state the router reads — what is owed (with the exact line to type), the open change and its phase,
// work not reviewed, the map — and name the first rung of the route that holds. The hook never chooses
// the procedure; it states the facts and the rung. node:test, no dependencies.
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
const MODE = join(root, 'plugin', 'hooks', 'devanity-mode.js');
const ledger = require(join(root, 'plugin', 'hooks', 'devanity-ledger.js'));

const MAP = { version: 1, paths: { 'billing/**': { tier: 'high-risk' } } };
let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-situation-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
function repo({ map = MAP } = {}) {
  const d = fresh();
  git(d, 'init', '-q');
  if (map) writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map));
  mkdirSync(join(d, 'billing')); writeFileSync(join(d, 'billing', 'x.py'), 'a\n');
  git(d, 'add', '-A'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c');
  return d;
}
function env() {
  const e = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'NODE_TEST_CONTEXT']) delete e[k];
  e.HOME = temp; e.CLAUDE_CONFIG_DIR = fresh('cfg');
  return e;
}
const say = (d, text, e = env()) => new Promise((done) => {
  const c = spawn(process.execPath, [MODE], { env: e, cwd: d, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = ''; c.stdout.on('data', (x) => { out += x; });
  c.on('close', () => done(out));
  c.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: text }));
});
const provisional = (d, id) => ledger.append(d, 'decisions', { id, kind: 'human', status: 'pending', by: 'agent', provisional: true, question: `Name for ${id}?`, options: 'short → a · long → b', recommendation: 'short, p=0.7', acted: 'src/a.js' }, 's1');
const nextLine = (out) => out.split('\n').find((l) => l.startsWith('next:')) || '';

describe('situation: `/devanity` alone states what the router needs, computed by the hook (S1)', () => {
  test('owed answers come first, with the exact line to type; the open change and its phase are there too', async () => {
    const d = repo();
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/**' }, 's1');
    provisional(d, 'G-1'); provisional(d, 'G-2');
    const out = await say(d, '/devanity');
    assert.match(out, /^DEVANITY STATE: on/);
    assert.match(out, /DEVANITY SITUATION/);
    assert.match(nextLine(out), /owed/);
    assert.ok(nextLine(out).includes('/devanity accept'), out);
    assert.ok(out.includes('/devanity decide G-1 short') && out.includes('/devanity decide G-2 short'), out);
    assert.match(out, /open change: C-1 in EXECUTE/);
    assert.ok(out.indexOf('G-1') < out.indexOf('open change'), 'what is owed is listed before the rest');
  });

  test('several owed answers come as one line to type, never one message each; a risk is still signed alone', async () => {
    const d = repo();
    for (const id of ['G-1', 'G-2']) ledger.append(d, 'decisions', { id, kind: 'human', status: 'pending', by: 'agent', question: `Pick for ${id}?`, options: 'short → a · long → b', recommendation: 'short, p=0.7' }, 's1');
    ledger.append(d, 'decisions', { id: 'G-3', kind: 'human', status: 'pending', by: 'agent', decide_kind: 'acceptance', question: 'Accept the risk?', options: 'accept → x · decline → y', recommendation: 'accept, p=0.6' }, 's1');
    const out = await say(d, '/devanity');
    assert.ok(out.includes('`/devanity decide G-1 short, G-2 short`'), out);
    assert.ok(nextLine(out).includes('/devanity decide G-1 short, G-2 short'), nextLine(out));
    assert.ok(!out.includes('G-2 short, G-3'), 'an acceptance is not in the batch');
    const long = `G-${'a'.repeat(41)}`;
    ledger.append(d, 'decisions', { id: long, kind: 'human', status: 'pending', by: 'agent', question: 'Long id?', options: 'short → a · long → b', recommendation: 'short, p=0.7' }, 's1');
    ledger.append(d, 'decisions', { id: 'G-4', kind: 'human', status: 'pending', by: 'agent', question: 'No label?', recommendation: 'whatever fits' }, 's1');
    const more = await say(d, '/devanity');
    assert.ok(more.includes(`${long} short`), 'an id is never clipped in the line to type');
    const batchLine = more.split('\n').find((l) => l.startsWith('- all at once')) || '';
    assert.ok(!batchLine.includes('<option>'), `the line to type carries no placeholder:\n${batchLine}`);
    assert.ok(batchLine.includes('G-4'), 'a question with no label to offer is named beside it, not dropped in silence');
    const typed = await say(d, '/devanity decide G-4 <option>');
    assert.match(typed, /<option>/);
    assert.ok(!ledger.decisions(d).some((x) => x.id === 'G-4' && x.by === 'human'), `a placeholder typed as it stands records nothing:\n${typed}`);
    ledger.append(d, 'decisions', { id: 'G-5', kind: 'human', status: 'pending', by: 'agent', question: 'Angle option?', options: '<none> → keep it · usd → b', recommendation: '<none>, p=0.6' }, 's1');
    const angled = await say(d, '/devanity decide G-5 <none>');
    assert.ok(ledger.decisions(d).some((x) => x.id === 'G-5' && x.by === 'human'), `an option that is itself <…>-shaped is an answer:\n${angled}`);
    ledger.append(d, 'decisions', { id: 'G-7', kind: 'human', status: 'pending', by: 'agent', question: 'Retry policy?', options: '<option> unbounded → retry forever · bounded → cap at 3' }, 's1');
    await say(d, '/devanity decide G-7 <option>');
    assert.ok(!ledger.decisions(d).some((x) => x.id === 'G-7' && x.by === 'human'), 'a placeholder that only starts a label is no answer');
    for (const [id, options] of [['G-8', '<None> → keep it · usd → b'], ['G-9', '<none>→keep it·usd→b']]) {
      ledger.append(d, 'decisions', { id, kind: 'human', status: 'pending', by: 'agent', question: 'Labels?', options, recommendation: '<None>, p=0.6' }, 's1');
      await say(d, `/devanity decide ${id} <none>`);
      assert.ok(ledger.decisions(d).some((x) => x.id === id && x.by === 'human'), `the label the line offers is an answer: ${options}`);
    }
    ledger.append(d, 'decisions', { id: 'G-10', kind: 'human', status: 'pending', by: 'agent', question: 'Comma label?', options: '<a, b> → both · usd → x', recommendation: '<a, b>, p=0.6' }, 's1');
    await say(d, '/devanity decide G-10 <a, b>');
    assert.ok(ledger.decisions(d).some((x) => x.id === 'G-10' && x.by === 'human'), 'a <…> label holding a comma is an answer');
    ledger.append(d, 'decisions', { id: 'G-11', kind: 'human', status: 'pending', by: 'agent', question: 'Spaced comma?', options: '<a , b> → both · usd → x', recommendation: '<a , b>, p=0.6' }, 's1');
    await say(d, '/devanity decide G-11 <a , b>');
    assert.ok(ledger.decisions(d).some((x) => x.id === 'G-11' && x.by === 'human'), 'a <…> label with a spaced comma is an answer');
    for (const typed of ['<option>,', '<option>.', '<option>.,', '<option>)', '`<option>`', '"<option>"', '<option>…']) {
      ledger.append(d, 'decisions', { id: 'G-12', kind: 'human', status: 'pending', by: 'agent', question: 'Retries?', rule: 'retries are bounded at 3' }, 's1');
      await say(d, `/devanity decide G-12 ${typed}`);
      assert.ok(!ledger.decisions(d).some((x) => x.id === 'G-12' && x.by === 'human'), `a placeholder with trailing punctuation answers nothing: ${typed}`);
    }
    const t = `T-${'x'.repeat(240)}`;
    ledger.append(d, 'decisions', { id: t, kind: 'human', status: 'pending', by: 'agent', question: 'Frozen test changed?', options: 'yes → a · no → b', recommendation: 'yes, p=0.7' }, 's1');
    assert.ok((await say(d, '/devanity')).includes(`${t} yes`), 'a long id is whole in the line');
  });

  test('one owed question with a long id: its own line is typable as printed', async () => {
    const d = repo();
    const t = `T-${'y'.repeat(80)}`;
    ledger.append(d, 'decisions', { id: t, kind: 'human', status: 'pending', by: 'agent', question: 'Frozen test changed?', options: 'yes → a · no → b', recommendation: 'yes, p=0.7' }, 's1');
    assert.ok((await say(d, '/devanity')).includes(`\`/devanity decide ${t} yes\``), 'the id inside the command is never clipped');
  });

  test('a goal that fixes findings a review named goes on with the tree dirty: that diff is what the review judged', async () => {
    const d = repo();
    writeFileSync(join(d, 'dirty.txt'), 'x\n');
    const out = await say(d, '/devanity fix G-001 and G-003');
    assert.match(nextLine(out), /fix G-001 and G-003/);
    assert.doesNotMatch(nextLine(out), /review the unreviewed work/);
    for (const goal of ['FIX G-001', 'fixes G-002', 'IMPROVE G-004']) assert.doesNotMatch(nextLine(await say(d, `/devanity ${goal}`)), /review the unreviewed work/, goal);
    for (const goal of ['fix the flaky g-3 runner', 'fix the IE-11 layout bug', 'improve startup on node v-18', 'fix PR-12 comments']) assert.match(nextLine(await say(d, `/devanity ${goal}`)), /review the unreviewed work/, goal);
    const other = await say(d, '/devanity add retries');
    assert.match(nextLine(other), /review the unreviewed work/);
  });

  test('a permission asked names its `allow`; a change waiting for its approval names `go`', async () => {
    const d = repo();
    ledger.append(d, 'decisions', { id: 'D-billing', path: 'billing/x.py', scope: 'billing/**', kind: 'human', act: 'grant', status: 'pending', by: 'agent' }, 's1');
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', scope: 'billing/**' }, 's1');
    const out = await say(d, '/devanity');
    assert.ok(out.includes('/devanity allow billing/**'), out);
    assert.ok(out.includes('/devanity go'), out);
    assert.match(nextLine(out), /owed/);
  });

  test('then the rungs in order: an open change resumes at its phase; else unreviewed work goes to review; else the goal', async () => {
    const d = repo();
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'VERIFY', scope: 'src/**' }, 's1');
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    assert.match(nextLine(await say(d, '/devanity')), /resume C-1 at VERIFY/);
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, 's1');
    const dirty = await say(d, '/devanity');
    assert.match(dirty, /unreviewed: 1 changed file/);
    assert.match(nextLine(dirty), /review/);
    const e = repo();
    const idle = await say(e, '/devanity');
    assert.match(nextLine(idle), /goal/);
    assert.ok(!idle.includes('init'), 'a repository with a map is not offered init');
  });

  test('with a goal, the goal is the rung once nothing is owed; a mode word is the skill\'s, not the situation\'s', async () => {
    const d = repo();
    const out = await say(d, '/devanity add retries to the uploader');
    assert.match(out, /DEVANITY SITUATION/);
    assert.match(nextLine(out), /goal: add retries to the uploader/);
    assert.equal(await say(d, '/devanity review'), '');
    assert.equal(await say(d, '/devanity plan the retries'), '');
    provisional(d, 'G-1');
    assert.match(nextLine(await say(d, '/devanity add retries')), /owed/);
  });

  test('no map: one line offers init; off: the state line only; not a git repository: the state and that nothing is tracked', async () => {
    const d = repo({ map: null });
    assert.ok((await say(d, '/devanity')).includes('/devanity init'));
    const e = env();
    await say(d, '/devanity off', e);
    assert.equal((await say(d, '/devanity', e)).trim().split('\n').length, 1);
    const plain = fresh();
    const out = await say(plain, '/devanity');
    assert.match(out, /^DEVANITY STATE: on/);
    assert.match(out, /no ledger here/);
  });
});

describe('situation: what the sixth verifier round broke', () => {
  test('unreviewed work is rung 3 and holds before a typed goal (rung 4)', async () => {
    const d = repo();
    writeFileSync(join(d, 'billing', 'x.py'), 'b\n');
    const out = await say(d, '/devanity add retries');
    assert.match(nextLine(out), /review/, out);
    assert.doesNotMatch(nextLine(out), /goal: add retries/);
  });
});

describe('situation: what the branch review found (G-003, G-006)', () => {
  test('commits ahead of the base with no proof are unreviewed work too; a proof at HEAD settles them', async () => {
    const d = repo();
    const base = git(d, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim();
    git(d, 'checkout', '-q', '-b', 'feat');
    git(d, 'branch', '-q', `--set-upstream-to=${base}`);
    writeFileSync(join(d, 'billing', 'x.py'), 'c\n');
    git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'ahead');
    const out = await say(d, '/devanity add retries');
    assert.match(out, /unreviewed: 1 commit\(s\) ahead of/);
    assert.match(nextLine(out), /review/);
    ledger.append(d, 'proofs', { kind: 'proof', head: git(d, 'rev-parse', 'HEAD').stdout.trim(), status: 'VERIFIED', measured: true }, 's1');
    assert.match(nextLine(await say(d, '/devanity add retries')), /goal: add retries/);
  });

  test('a mode only the route reaches is a goal for the situation: `/devanity improve G-001` gets the block', async () => {
    const d = repo();
    assert.match(await say(d, '/devanity improve G-001'), /DEVANITY SITUATION/);
    assert.match(await say(d, '/devanity lead'), /DEVANITY SITUATION/);
    assert.equal(await say(d, '/devanity debt'), '');
  });
});
