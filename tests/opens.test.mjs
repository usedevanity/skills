// What Balance's comparison says a change opens, and whether the change declared what Balance reads
// it by (usedevanity/balance#74). The sensor counts a surface by the word a delta carries in
// `opens`, never by an indicator's id, and reads `judgement.changed`: a change that declares its
// own profile or boundaries is a person's to make (0002, D8), so a claim over it is held once.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORACLE = join(root, 'plugin', 'hooks', 'devanity-oracle.js');
const sensor = require(join(root, 'plugin', 'hooks', 'devanity-sensor.js'));
const FIXTURE = readFileSync(join(root, 'tests', 'fixtures', 'balance-comparison.json'), 'utf8');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-opens-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const write = (cwd, rel, text) => { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), text); };
function compare(body) {
  const file = join(fresh('cli'), 'compareCli.mjs');
  writeFileSync(file, `process.stdout.write(${JSON.stringify(body)});\n`);
  return file;
}
const delta = (indicator, added, opens) => ({ indicator, version: 1, scope: { kind: 'repository' }, moved: true, added, removed: [], ...(opens === undefined ? {} : { opens }), omitted: { added: 0, removed: 0 } });
const comparison = (deltas, changed = false) => JSON.stringify({ deltas, judgement: { changed, verdicts: [] } });
const read = (body) => sensor.surface(fresh(), 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(body) }, 5000);
const KOA = { label: 'dependency', path: 'package.json', name: 'koa' };

describe('the sensor counts a surface by what a delta says it opens', () => {
  test('any indicator that says it opens one is counted, a place alone as a directory', () => {
    const r = read(comparison([delta('x.ports.opened', [{ label: 'port', path: 'src/server', name: '8080' }], 'open port'), delta('x.dirs.loose', [{ label: 'loose', path: 'src/b' }], 'loose directory')]));
    assert.equal(r.sensor, 'balance');
    assert.deepEqual(r.added, [
      { kind: 'open port', name: '8080', path: 'src/server' },
      { kind: 'loose directory', name: null, path: 'src/b', directory: true },
    ]);
  });

  test('where a comparison says what deltas open, an id says nothing', () => {
    const r = read(comparison([delta('software.surface.dependencies', [KOA]), delta('x.other', [], 'thing')]));
    assert.deepEqual(r.added, []);
  });

  test('a comparison that says nothing of it is read by the ids, as before', () => {
    const r = read(comparison([delta('software.surface.dependencies', [KOA])]));
    assert.deepEqual(r.added, [{ kind: 'dependency', name: 'koa', path: 'package.json' }]);
  });

  test('a word that is not a few lowercase words, or an item that does not read, leaves no answer', () => {
    for (const opens of ['Port', 'a/b', '', 7]) {
      assert.equal(read(comparison([delta('x.y', [KOA], opens)])).sensor, 'unavailable', String(opens));
    }
    assert.equal(read(comparison([delta('x.y', [{ label: 'x', path: '/etc' }], 'thing')])).sensor, 'unavailable');
  });

  test('the comparison Balance answers, held on both sides, names its surfaces', () => {
    const r = read(FIXTURE);
    assert.deepEqual(r.added, [
      { kind: 'dependency', name: 'koa', path: 'package.json' },
      { kind: 'directory outside every boundary', name: null, path: 'src/b', directory: true },
    ]);
    assert.equal(r.redeclared, false);
  });

  test('whether the head declared what Balance reads it by', () => {
    assert.equal(read(comparison([], true)).redeclared, true);
    assert.equal(read(comparison([], false)).redeclared, false);
    assert.equal(read(JSON.stringify({ deltas: [] })).redeclared, false);
  });
});

describe('Stop oracle: a change that declares what Balance reads it by', () => {
  const cleanEnv = (extra = {}) => {
    const env = { ...process.env };
    for (const k of ['GITHUB_EVENT_PATH', 'NODE_TEST_CONTEXT', 'DEVANITY_AUTONOMOUS', 'CI', 'DEVANITY_GUARDS', 'CLAUDE_CODE_ENTRYPOINT', 'DEVANITY_BALANCE_COMPARE']) delete env[k];
    env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
    return { ...env, ...extra };
  };
  const run = (env, cwd, input) => new Promise((done) => {
    const child = spawn(process.execPath, [ORACLE], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.on('close', (code) => done({ code, stdout }));
    child.stdin.end(JSON.stringify(input));
  });
  const repo = () => {
    const d = fresh(); git(d, 'init', '-q');
    write(d, 'mod.js', 'module.exports = (a, b) => a - b;\n');
    write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' } } }));
    git(d, 'add', '-A'); git(d, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'base');
    write(d, 'mod.js', 'module.exports = (a, b) => a + b;\n');
    write(d, 'mod.test.js', "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n");
    return d;
  };
  const claim = 'Done.\n\n```\ndevanity-proof:\n  failed_before: yes\n  passed_after: yes\n  probes: 4/4\n  status: VERIFIED\n  pending: 0\n```\n';
  const say = (d, env, text) => run(env, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: text });
  const status = (d) => { const p = readFileSync(join(d, '.git', 'devanity', 'proofs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); return p[p.length - 1].status; };
  const REVIEW = '### Verdict PASS\n\n### Your move\nnothing: ship\n\n### Summary\nreviewed 3/3 changed files';

  test('held once: a person declares, and is told', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_BALANCE_COMPARE: compare(comparison([], true)) });
    const r = await say(d, env, claim);
    assert.match(r.stdout, /NOT_VERIFIED: the change declares what Balance reads it by/, r.stdout);
    assert.match(r.stdout, /tell the user/, r.stdout);
    await say(d, env, claim);
    assert.equal(status(d), 'VERIFIED');
  });

  test('a review that passed of the change as it stands asks nothing of the sensor, the declaration in it', async () => {
    const d = repo();
    const env = cleanEnv({ DEVANITY_BALANCE_COMPARE: compare(comparison([], true)) });
    await say(d, env, REVIEW);
    await say(d, env, claim);
    assert.equal(status(d), 'VERIFIED');
  });

  test('a change that declares nothing ends as it did', async () => {
    const d = repo();
    await say(d, cleanEnv({ DEVANITY_BALANCE_COMPARE: compare(comparison([], false)) }), claim);
    assert.equal(status(d), 'VERIFIED');
  });
});
