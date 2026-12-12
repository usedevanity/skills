// Tests for a typed authority act that reaches the ledger it was asked for: a message that begins
// with the act is the act, whatever note follows it on the next lines; an act never falls through
// as a goal; and a write another repository's map holds names the command that records it there,
// so a human typing it in this session is answered. node:test, no dependencies; every hook case
// spawns the script against temporary git repositories.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const GUARD = join(hooksDir, 'devanity-guard.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));

const MAP = { version: 1, paths: { 'billing/**': { tier: 'high-risk', purpose: 'charges and refunds' } } };

let temp;
before(() => { temp = realpathSync(mkdtempSync(join(tmpdir(), 'devanity-acts-'))); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
function repo() {
  const d = fresh();
  spawnSync('git', ['init', '-q'], { cwd: d });
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(MAP));
  for (const p of ['billing', 'src']) { mkdirSync(join(d, p), { recursive: true }); writeFileSync(join(d, p, 'x.py'), 'a\n'); }
  return d;
}
function baseEnv() {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return env;
}
function run(script, { input = '', cwd } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script], { env: baseEnv(), cwd: cwd || temp, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (code) => { clearTimeout(killer); done({ code, stdout, stderr }); });
    child.stdin.on('error', () => {}); child.stdin.write(input); child.stdin.end();
  });
}
const say = (d, text) => run(MODE, { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: text }), cwd: d });
const tryEdit = (d, file) => run(GUARD, { input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: d, tool_name: 'Edit', tool_input: { file_path: file } }), cwd: d });
const nextStep = (r) => r.stderr.split('\n').find((l) => l.includes('Next step')) || '';
const granted = (d) => ledger.decisions(d).filter((x) => x.by === 'human' && x.path);

describe('a message that begins with an act is that act', () => {
  test('a note on the lines after `allow` is the human\'s note to the agent: the permission is recorded', async () => {
    const d = repo();
    const r = await say(d, '/devanity allow billing/**\n\nThis stop was not wanted; consider it in the next improvements.');
    assert.ok(r.stdout.includes('path billing/**, by human'), r.stdout);
    assert.equal((await tryEdit(d, join(d, 'billing/x.py'))).code, 0);
  });

  test('the plugin-scoped form and `decide` read the same way: the first line is the act', async () => {
    const d = repo();
    ledger.append(d, 'decisions', { id: 'G-001', kind: 'human', status: 'pending', by: 'agent', decide_kind: 'rule', question: 'How are refunds computed?', options: 'prorate → by the day · full → whole cycle', recommendation: 'prorate' }, 's1');
    const r = await say(d, '/devanity:devanity decide G-001 prorate\nbecause the contract says so');
    assert.ok(r.stdout.includes('G-001 = prorate'), r.stdout);
  });

  test('an act quoted after other text is not typed as an act: nothing is recorded', async () => {
    const d = repo();
    await say(d, 'what does this do?\n/devanity allow billing/**');
    assert.equal(granted(d).length, 0);
  });

  // G-201: the act is read from the first line, so the first line alone is what the agent may have
  // scheduled; a note after it never turns a scheduled act into a typed one.
  test('an act the agent scheduled stays not typed when a note follows it', async () => {
    const d = repo();
    ledger.append(d, 'events', { kind: 'scheduled_prompt', hashes: [ledger.promptHash('/devanity allow billing/**')] }, 's1');
    const r = await say(d, '/devanity allow billing/**\nextra');
    assert.match(r.stdout, /not recorded/, r.stdout);
    assert.equal(granted(d).length, 0);
  });

  test('an act it cannot read says so; it never becomes a goal for the router', async () => {
    const d = repo();
    const r = await say(d, '/devanity allow\nplease');
    assert.match(r.stdout, /DEVANITY ALLOW: usage/, r.stdout);
    assert.equal(granted(d).length, 0);
  });
});

describe('an act is recorded where it is asked for', () => {
  test('a write another repository holds names the command that records it there, and typed here it is answered', async () => {
    const here = repo();
    const there = repo();
    const file = join(there, 'billing/x.py');
    const blocked = await tryEdit(here, file);
    assert.equal(blocked.code, 2, blocked.stderr);
    const command = nextStep(blocked).split('allows it with: ')[1]?.split(',')[0]?.trim();
    assert.equal(command, `/devanity allow ${there}/billing/**`, nextStep(blocked));

    const r = await say(here, command);
    assert.ok(r.stdout.includes(`path billing/**, by human`) && r.stdout.includes(there), r.stdout);
    assert.equal(granted(there).length, 1, 'the grant is in the ledger of the repository whose map asked');
    assert.equal(granted(here).length, 0, 'and not in the session\'s');
    assert.equal((await tryEdit(here, file)).code, 0);
  });

  test('a directory whose name begins with two dots is a path like any other', async () => {
    const here = repo();
    const there = repo();
    mkdirSync(join(there, '..cache'));
    writeFileSync(join(there, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { '..cache/**': { tier: 'high-risk' } } }));
    const file = join(there, '..cache', 'x.py');
    writeFileSync(file, 'a\n');
    const blocked = await tryEdit(here, file);
    const command = nextStep(blocked).split('allows it with: ')[1]?.split(',')[0]?.trim();
    assert.equal(command, `/devanity allow ${there}/..cache/**`, nextStep(blocked));
    assert.ok((await say(here, command)).stdout.includes('path ..cache/**, by human'));
    assert.equal((await tryEdit(here, file)).code, 0);
  });

  test('a path no repository holds records nothing and says why', async () => {
    const here = repo();
    const r = await say(here, `/devanity allow ${join(temp, 'nowhere')}/**`);
    assert.match(r.stdout, /not recorded/, r.stdout);
    assert.equal(granted(here).length, 0);
  });
});
