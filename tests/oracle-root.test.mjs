// The declared check means one thing: the command as the map's own directory reads it, which is how
// the reference CI job runs it (plugin/scripts/devanity-rules-ci.mjs, `cwd: root`). The host's `cwd`
// follows every `cd` of the session's shell, so the oracle never runs the check from it.
// node:test, no dependencies; every case spawns the hook against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORACLE = join(root, 'plugin', 'hooks', 'devanity-oracle.js');
const CHECK = 'node --test pkg/mod.test.js';
const TEST_FILE = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-oracle-root-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

// HEAD holds pkg/mod.js as given and the map; the session's shell then sits in pkg/.
function repo(modAtHead) {
  const d = join(temp, `r${++n}`);
  mkdirSync(join(d, 'pkg'), { recursive: true });
  git(d, 'init', '-q');
  writeFileSync(join(d, 'pkg', 'mod.js'), modAtHead);
  writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify({ version: 1, paths: { 'pkg/**': { tier: 'normal', check: CHECK } } }));
  git(d, 'add', '-A');
  git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'base');
  return d;
}

function stopIn(d, sub) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(temp, `cfg${n}`) };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'DEVANITY_GUARDS', 'DEVANITY_ORACLE_TIMEOUT_MS', 'NODE_TEST_CONTEXT']) delete env[k];
  const message = ['Done.', '', '```', 'devanity-proof:', `  check: ${CHECK}`, '  failed_before: yes', '  passed_after: yes', '  status: VERIFIED', '  pending: 0', '```', ''].join('\n');
  const cwd = join(d, sub);
  const input = JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message });
  return new Promise((done) => {
    const child = spawn(process.execPath, [ORACLE], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (c) => { stdout += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('close', (code) => { clearTimeout(killer); done({ code, stdout }); });
    child.stdin.end(input);
  });
}
const lastProof = (d) => JSON.parse(readFileSync(join(d, '.git', 'devanity', 'proofs.jsonl'), 'utf8').trim().split('\n').at(-1));

describe('oracle: the declared check runs from the repository root, whatever directory the session is in', () => {
  test('a fix claimed from a subdirectory is VERIFIED: the check is not resolved against the session cwd', async () => {
    const d = repo('module.exports = (a, b) => a - b;\n');
    writeFileSync(join(d, 'pkg', 'mod.js'), 'module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'pkg', 'mod.test.js'), TEST_FILE);
    const r = await stopIn(d, 'pkg');
    assert.equal(r.code, 0);
    assert.equal(r.stdout.trim(), '', `the turn was stopped:\n${r.stdout}`);
    const p = lastProof(d);
    assert.equal(p.status, 'VERIFIED');
    assert.equal(p.failed_before, true);
    assert.equal(p.passed_after, true);
  });

  test('the baseline runs from its root too: a check green at the start reads as no oracle, never as a failure', async () => {
    const d = repo('module.exports = (a, b) => a + b;\n');
    writeFileSync(join(d, 'pkg', 'mod.test.js'), TEST_FILE);   // a new test over code that was already right
    const r = await stopIn(d, 'pkg');
    assert.equal(r.code, 0);
    const p = lastProof(d);
    assert.equal(p.failed_before, false, 'the baseline ran the check somewhere it could not resolve');
    assert.equal(p.passed_after, true);
    assert.equal(p.status, 'NOT_VERIFIED: check passed before the fix (no oracle)');
  });
});
