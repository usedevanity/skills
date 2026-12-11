// M2 step 8 (usedevanity/balance docs/milestones/M2-the-graph-core.md): Devanity reads a signal.
// Balance's comparison carries `events` on a delta: what a change did that only both commits show,
// as a new edge between two parts of the code or a part put on a cycle, each followed by the items
// that cite it. The sensor reads them for any indicator; a change of structure owes a review when
// the agent stops (an event is not a surface: it owes no probe), and the situation names it.
// The comparison is held as a fixture on both sides: Balance checks it against its OpenAPI.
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
const MODE = join(root, 'plugin', 'hooks', 'devanity-mode.js');
const CI = join(root, 'plugin', 'scripts', 'devanity-rules-ci.mjs');
const sensor = require(join(root, 'plugin', 'hooks', 'devanity-sensor.js'));
const FIXTURE = readFileSync(join(root, 'tests', 'fixtures', 'balance-comparison.json'), 'utf8');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-structure-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commitAll = (cwd) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'base'); };
const write = (cwd, rel, text) => { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), text); };
const proof = (fields) => ['devanity-proof:', ...Object.entries(fields).map(([k, v]) => `  ${k}: ${v}`)].join('\n');

// A stand-in for Balance's compare: prints what it is given and counts each call beside itself.
function compare(body) {
  const file = join(fresh('cli'), 'compareCli.mjs');
  writeFileSync(file, `import { appendFileSync } from 'node:fs';\nappendFileSync(new URL('./calls', import.meta.url), 'x');\nprocess.stdout.write(${JSON.stringify(body)});\n`);
  return file;
}
const calls = (cli) => (existsSync(join(dirname(cli), 'calls')) ? readFileSync(join(dirname(cli), 'calls'), 'utf8').length : 0);
const delta = (indicator, events, added = []) => ({ indicator, version: 1, scope: { kind: 'repository' }, moved: true, added, removed: [], events, omitted: { added: 0, removed: 0, events: 0 } });
const NEW_EDGE = [
  { label: 'new edge', path: 'src/b', name: 'src/c' },
  { label: 'import beneath', path: 'src/b/y.ts', name: '../c/z', line: 4 },
];
const comparison = (...deltas) => JSON.stringify({ deltas, judgement: { verdicts: [] } });

const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of ['GITHUB_EVENT_PATH', 'NODE_TEST_CONTEXT', 'DEVANITY_AUTONOMOUS', 'CI', 'DEVANITY_GUARDS', 'CLAUDE_CODE_ENTRYPOINT', 'DEVANITY_BALANCE_COMPARE']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
};
const run = (file, env, cwd, input) => new Promise((done) => {
  const child = spawn(process.execPath, [file], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.on('close', (code) => done({ code, stdout }));
  child.stdin.end(JSON.stringify(input));
});
const ledger = (d, kind) => (existsSync(join(d, '.git', 'devanity', `${kind}.jsonl`)) ? readFileSync(join(d, '.git', 'devanity', `${kind}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const logged = (d, kind) => ledger(d, 'events').filter((e) => e.kind === kind);
const TEST_FILE = "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./mod.js')(1,2),3));\n";

// HEAD holds a buggy module on a normal path; the working tree holds the fix and its test, so the
// declared check measures VERIFIED and only the sensor has anything to say.
function repo() {
  const d = fresh(); git(d, 'init', '-q');
  write(d, 'mod.js', 'module.exports = (a, b) => a - b;\n');
  write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'mod.js': { tier: 'normal', check: 'node --test mod.test.js' } } }));
  commitAll(d);
  write(d, 'mod.js', 'module.exports = (a, b) => a + b;\n');
  write(d, 'mod.test.js', TEST_FILE);
  return d;
}
const claim = (probes) => 'Done.\n\n```\n' + proof({ failed_before: 'yes', passed_after: 'yes', ...(probes === undefined ? {} : { probes }), status: 'VERIFIED', pending: 0 }) + '\n```\n';
const say = (d, env, text, extra = {}) => run(ORACLE, env, d, { hook_event_name: 'Stop', session_id: 's1', cwd: d, transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: text, ...extra });
const stop = (d, env, probes) => say(d, env, claim(probes));
const sensed = (cli) => cleanEnv({ DEVANITY_BALANCE_COMPARE: cli });
const REVIEW = (verdict) => `### Verdict ${verdict}\n\n### Your move\nnothing: ship\n\n### Summary\nOne edge added. reviewed 3/3 changed files`;
const status = (d) => ledger(d, 'proofs').at(-1).status;

describe('the sensor reads the events of any indicator', () => {
  test('each event is read with what it names, and the items that cite it are not events', () => {
    const d = fresh();
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(delta('software.architecture.part-edges', NEW_EDGE))) }, 5000);
    assert.deepEqual(read.events, [{ indicator: 'software.architecture.part-edges', label: 'new edge', path: 'src/b', name: 'src/c' }]);
    assert.deepEqual(read.added, []);
    assert.equal(sensor.describeEvent(read.events[0]), 'new edge src/b → src/c');
  });

  test('an indicator the sensor has never heard of speaks the same way, and an event may name a place alone', () => {
    const d = fresh();
    const said = [{ label: 'onto a cycle', path: '.' }, { label: 'closed by', path: 'lib', name: 'app' }];
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(delta('some.future.indicator', said))) }, 5000);
    assert.deepEqual(read.events.map(sensor.describeEvent), ['onto a cycle .', 'closed by lib → app']);
  });

  test('the comparison Balance answers, held on both sides, reads', () => {
    const d = fresh();
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(FIXTURE) }, 5000);
    assert.equal(read.sensor, 'balance');
    assert.ok(read.events.length > 0, 'the fixture carries an event');
    assert.ok(read.events.every((e) => typeof e.label === 'string' && typeof e.path === 'string'));
  });

  test('a route group or a dynamic segment reads as a place, and what a citation names is never read', () => {
    const d = fresh();
    const said = [
      { label: 'new edge', path: 'src/app/(main)/settings', name: 'src/app/(main)/teams/[teamId]' },
      { label: 'import beneath', path: 'src/app/(main)/settings/page.tsx', name: 'virtual:x?raw#y', line: 2 },
    ];
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(delta('software.architecture.part-edges', said))) }, 5000);
    assert.equal(read.sensor, 'balance', read.why);
    assert.deepEqual(read.events.map(sensor.describeEvent), ['new edge src/app/(main)/settings → src/app/(main)/teams/[teamId]']);
  });

  test('an event that does not read, or events that are no list, leave the events unread and the facts read', () => {
    for (const events of [
      [{ label: 'new edge', path: '../outside', name: 'src/c' }],
      [{ label: 'new\u0000edge', path: 'src/b' }],
      [{ label: 'new edge', path: 'src/b', name: 'a\nb' }],
      [{ label: 'import beneath', path: 'src/b/y.ts', name: 'x', line: 0 }],
      [{ label: 'new edge', path: 'src/b', name: 'src/c' }, 'text'],
      'not a list',
    ]) {
      const d = fresh();
      const koa = delta('software.surface.dependencies', undefined, [{ label: 'dependency', path: 'package.json', name: 'koa' }]);
      delete koa.events;
      const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(koa, delta('software.architecture.part-edges', events))) }, 5000);
      assert.equal(read.sensor, 'balance', JSON.stringify(events));
      assert.deepEqual(read.added, [{ kind: 'dependency', name: 'koa', path: 'package.json' }]);
      assert.equal(read.events, null);
      assert.match(read.unread, /an event does not read/);
    }
  });

  test('the routes Remix and SvelteKit write read as places', () => {
    const d = fresh();
    const said = [{ label: 'new edge', path: 'app/routes/$id', name: 'src/routes/[p=fruit]' }];
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(delta('software.architecture.part-edges', said))) }, 5000);
    assert.deepEqual(read.events.map(sensor.describeEvent), ['new edge app/routes/$id → src/routes/[p=fruit]']);
  });

  test('a delta with no events has none', () => {
    const d = fresh();
    const plain = { ...delta('software.testing.tests-configured', []) };
    delete plain.events;
    const read = sensor.surface(d, 'HEAD', { DEVANITY_BALANCE_COMPARE: compare(comparison(plain)) }, 5000);
    assert.deepEqual(read.events, []);
  });
});

describe('Stop oracle: a change of structure owes a review', () => {
  const edge = () => compare(comparison(delta('software.architecture.part-edges', NEW_EDGE)));

  test('with no probe and no review: corrected, counted, and paid by the agent, with no probe owed', async () => {
    const d = repo();
    const r = await stop(d, sensed(edge()));
    assert.match(r.stdout, /NOT_VERIFIED: no review on a change of structure \(new edge src\/b → src\/c\)/, r.stdout);
    assert.match(r.stdout, /\/devanity review/, r.stdout);
    assert.match(r.stdout, /No human answer is needed/, r.stdout);
    assert.doesNotMatch(r.stdout, /probe/, r.stdout);
    assert.equal(logged(d, 'false_ready').length, 1);
  });

  test('probed, it still owes the review', async () => {
    const d = repo();
    const r = await stop(d, sensed(edge()), '4/4');
    assert.match(r.stdout, /NOT_VERIFIED: no review on a change of structure/, r.stdout);
  });

  test('a review that passed closes it, and the sensor is then not asked', async () => {
    const d = repo();
    const cli = edge();
    await say(d, sensed(cli), REVIEW('PASS'));
    await stop(d, sensed(cli));
    assert.equal(status(d), 'VERIFIED');
    assert.equal(calls(cli), 1, 'asked once for the surface; the review answers for the structure');
  });

  test('a surface and a change of structure in one comparison are read from one call', async () => {
    const d = repo();
    const cli = compare(comparison(delta('software.surface.dependencies', [], [{ label: 'dependency', path: 'package.json', name: 'koa' }]), delta('software.architecture.part-cycles', [{ label: 'onto a cycle', path: 'src/a' }])));
    const r = await stop(d, sensed(cli), '4/4');
    assert.match(r.stdout, /NOT_VERIFIED: no review on a new surface/, r.stdout);
    assert.equal(calls(cli), 1);
  });

  test('an event that does not read is traced and owes nothing, and the surface rows read as before', async () => {
    const d = repo();
    const koa = delta('software.surface.dependencies', undefined, [{ label: 'dependency', path: 'package.json', name: 'koa' }]);
    delete koa.events;
    const cli = compare(comparison(koa, delta('software.architecture.part-edges', [{ label: 'new edge', path: '../x' }])));
    const r = await stop(d, sensed(cli));
    assert.match(r.stdout, /NOT_VERIFIED: no probe on a new surface \(dependency koa in package\.json\)/, r.stdout);
    assert.equal(logged(d, 'sensor_error').length, 1);
    const quiet = repo();
    await stop(quiet, sensed(compare(comparison(delta('software.architecture.part-edges', [{ label: 'new edge', path: '../x' }])))));
    assert.equal(status(quiet), 'VERIFIED');
    assert.equal(logged(quiet, 'sensor_error').length, 1);
  });

  test('with no sensor, one that fails, or no event, the turn ends as it did', async () => {
    for (const env of [cleanEnv(), sensed(compare('not json')), sensed(compare(comparison(delta('software.architecture.part-edges', []))))]) {
      const d = repo();
      await stop(d, env);
      assert.equal(status(d), 'VERIFIED');
    }
  });

  test('a node owes no review: its report is never read', async () => {
    const d = repo();
    const node = { hook_event_name: 'SubagentStop', session_id: 's1', cwd: d, agent_id: 'a7', agent_type: 'devanity:implementer', agent_transcript_path: join(d, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: claim('4/4') };
    const r = await run(ORACLE, sensed(edge()), d, node);
    assert.doesNotMatch(r.stdout, /change of structure/, r.stdout);
    assert.equal(status(d), 'VERIFIED');
  });
});

describe('situation: a change of structure is named', () => {
  test('events that do not read are said to, beside the surface that does', async () => {
    const d = repo();
    const koa = delta('software.surface.dependencies', undefined, [{ label: 'dependency', path: 'package.json', name: 'koa' }]);
    delete koa.events;
    const env = sensed(compare(comparison(koa, delta('software.architecture.part-edges', [{ label: 'new edge', path: '../x' }]))));
    const r = await run(MODE, env, d, { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: '/devanity' });
    assert.match(r.stdout, /- sensor: balance; new surface: dependency koa in package\.json \(owes a probe and a review\); change of structure: unavailable/, r.stdout);
  });

  test('each event is shown, more than five are counted', async () => {
    const d = repo();
    const many = Array.from({ length: 7 }, (_, i) => ({ label: 'onto a cycle', path: `src/p${i}` }));
    const env = sensed(compare(comparison(delta('software.architecture.part-cycles', many))));
    const r = await run(MODE, env, d, { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: '/devanity' });
    assert.match(r.stdout, /change of structure: onto a cycle src\/p0, onto a cycle src\/p1, onto a cycle src\/p2, onto a cycle src\/p3, onto a cycle src\/p4, … 2 more \(owes a review\)/, r.stdout);
  });
});

describe('CI job: the events never take a surface from it', () => {
  test('an event that does not read leaves a new dependency failing the job', () => {
    const d = fresh();
    git(d, 'init', '-q', '-b', 'main');
    write(d, 'devanity.rules.json', JSON.stringify({ version: 1, paths: { 'lib/**': { tier: 'normal' } } }));
    write(d, 'lib/util.js', 'module.exports = 1;\n');
    commitAll(d);
    git(d, 'checkout', '-qb', 'feature');
    write(d, 'lib/util.js', 'module.exports = 2;\n');
    commitAll(d);
    const body = join(d, '..', `body${++n}.md`);
    writeFileSync(body, `What changed.\n\n${proof({ check: 'node -e 0', failed_before: 'n/a', passed_after: 'yes', probes: '0/0', status: 'VERIFIED', pending: 0 })}\n`);
    const koa = delta('software.surface.dependencies', undefined, [{ label: 'dependency', path: 'package.json', name: 'koa' }]);
    delete koa.events;
    const cli = compare(comparison(koa, delta('software.architecture.part-edges', [{ label: 'new edge', path: '../x' }])));
    const r = spawnSync(process.execPath, [CI, '--root', d, '--base', 'main', '--pr-body-file', body, '--balance-compare', cli], { cwd: d, encoding: 'utf8', env: cleanEnv() });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /dependency koa in package\.json/);
  });
});
