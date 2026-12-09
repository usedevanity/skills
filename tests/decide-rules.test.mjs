// Tests for the decision loop as rules (the eigen step): a `[DECIDE]` is recorded whatever its id
// and also when provisional (acted on, judged at review); an answer writes its `rule:` into the map
// as a principle of the axis's area; `/devanity accept` answers the provisional batch with the
// recommendations; `/devanity allow <glob> --standing` authorizes for good. node:test, no
// dependencies; every hook case spawns the script against a temporary git repository.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const ORACLE = join(hooksDir, 'devanity-oracle.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const GUARD = join(hooksDir, 'devanity-guard.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-rules-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name = 'r') => { const d = join(temp, `${name}${++n}`); mkdirSync(d, { recursive: true }); return d; };
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const MAP = { version: 1, paths: { 'billing/**': { tier: 'high-risk', purpose: 'charges and refunds' }, 'src/api/**': { tier: 'normal' } } };
const repo = (map = MAP) => { const d = fresh(); git(d, 'init', '-q'); if (map) writeFileSync(join(d, 'devanity.rules.json'), JSON.stringify(map, null, 2) + '\n'); return d; };
const readMap = (d) => JSON.parse(readFileSync(join(d, 'devanity.rules.json'), 'utf8'));

function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_GUARDS', 'DEVANITY_AUTHORITY', 'NODE_TEST_CONTEXT']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = fresh('cfg');
  return { ...env, ...extra };
}
function run(script, { input = '', env, cwd, timeoutMs = 20000 } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [script], { env: env || baseEnv(), cwd: cwd || temp, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => { clearTimeout(killer); done({ code, stdout, stderr }); });
    child.stdin.on('error', () => {}); child.stdin.write(input); child.stdin.end();
  });
}
const stopPayload = (cwd, message) => JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', cwd, transcript_path: join(cwd, 'nope.jsonl'), stop_hook_active: false, last_assistant_message: message });
const prompt = (cwd, text) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd, prompt: text });
const edit = (cwd, rel) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name: 'Edit', tool_input: { file_path: join(cwd, rel) } });

const decideBlock = (status, id, question, fields = {}) => [
  `- **[DECIDE][${status}][${id}][rule] ${question}**`,
  ...Object.entries({
    axis: 'billing/** × proration',
    rule: 'a mid-cycle plan change is prorated by the day',
    derivation: 'none applies',
    context: 'the ticket asks for plan changes · anchors G-004',
    options: 'prorate → partial refunds by day · full → the whole period is refunded · none → no refund on change',
    recommendation: 'prorate p=0.8, it matches how invoices already round',
    ...fields,
  }).filter(([, v]) => v !== null).map(([k, v]) => `  - ${k.replace('_', ' ')}: ${v}`),
].join('\n');

describe('a [DECIDE] is recorded whatever its id, provisional included', () => {
  test('a provisional block under a D- id is queued with its axis, rule and acted; pending shows it as provisional', async () => {
    const d = repo();
    const msg = `Done.\n\n${decideBlock('provisional', 'D-111c', 'Prorate on plan change?', { acted: 'prorate (src/billing/change.ts:41; flip PRORATION in config.ts)' })}\n`;
    const r = await run(ORACLE, { input: stopPayload(d, msg), cwd: d });
    assert.equal(r.code, 0, r.stderr); assert.equal(r.stdout, '', 'a provisional decision never blocks the turn');
    const pending = ledger.pendingDecisions(d);
    assert.equal(pending.length, 1, JSON.stringify(pending));
    const q = pending[0];
    assert.equal(q.id, 'D-111c'); assert.equal(q.provisional, true); assert.equal(q.decide_kind, 'rule');
    assert.equal(q.axis, 'billing/** × proration'); assert.equal(q.rule, 'a mid-cycle plan change is prorated by the day');
    assert.ok(q.acted.startsWith('prorate (src/billing/change.ts:41'), q.acted);
    const m = await run(MODE, { input: prompt(d, '/devanity pending'), cwd: d });
    for (const part of ['D-111c [provisional]', 'axis: billing/** × proration', 'rule: a mid-cycle', 'acted: prorate', '/devanity accept']) assert.ok(m.stdout.includes(part), `pending lacks "${part}":\n${m.stdout}`);
    assert.ok(!ledger.read(d, 'events').some((e) => e.kind === 'decide_unparsed'), 'a well-formed block is not unparsed');
  });

  test('a headline that reads as a decision but not as the form leaves a decide_unparsed trace instead of vanishing', async () => {
    const d = repo();
    const msg = 'Done.\n\n- **[DECIDE] Prorate on plan change?**\n  - options: a · b\n- **[DECIDE][blocking][no-id][rule] Second?**\n';
    const r = await run(ORACLE, { input: stopPayload(d, msg), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(ledger.pendingDecisions(d).length, 0);
    const ev = ledger.read(d, 'events').filter((e) => e.kind === 'decide_unparsed');
    assert.equal(ev.length, 1); assert.equal(ev[0].count, 2);
    const fenced = 'Example:\n```md\n- **[DECIDE] not a question**\n```\n';
    await run(ORACLE, { input: stopPayload(d, fenced), cwd: d });
    assert.equal(ledger.read(d, 'events').filter((e) => e.kind === 'decide_unparsed').length, 1, 'a fenced example is not a lost question');
  });
});

describe('an answer is a rule: it is written into the map as a principle of its axis\'s area', () => {
  test('/devanity decide on a blocking G- block writes P-001 under the axis\'s area with from: [id]; the same rule is never written twice', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Prorate on plan change?')), cwd: d });
    const ans = await run(MODE, { input: prompt(d, '/devanity decide G-001 prorate'), cwd: d });
    assert.ok(ans.stdout.includes('G-001 = prorate') && ans.stdout.includes('Written to the map as P-001 under billing/**'), ans.stdout);
    const map = readMap(d);
    assert.deepEqual(map.paths['billing/**'].invariants, [{ id: 'P-001', rule: 'a mid-cycle plan change is prorated by the day', kind: 'rule', from: ['G-001'] }]);
    assert.equal(map.paths['billing/**'].purpose, 'charges and refunds', 'the rest of the entry is kept');
    const rec = ledger.decisions(d).find((x) => x.id === 'G-001');
    assert.equal(rec.by, 'human'); assert.equal(rec.option, 'prorate'); assert.equal(rec.status, 'decided');
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-002', 'Prorate on plan change, again?')), cwd: d });
    const again = await run(MODE, { input: prompt(d, '/devanity decide G-002 prorate'), cwd: d });
    assert.ok(again.stdout.includes('already holds it as P-001'), again.stdout);
    assert.equal(readMap(d).paths['billing/**'].invariants.length, 1);
  });

  test('a rejection writes nothing into the map; an area the map lacks, or no map, keeps the rule in the ledger and says so', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Prorate?')), cwd: d });
    const no = await run(MODE, { input: prompt(d, '/devanity decide G-001 no'), cwd: d });
    assert.ok(no.stdout.includes('REJECTED'), no.stdout);
    assert.equal(readMap(d).paths['billing/**'].invariants, undefined);
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-002', 'Which currency?', { axis: 'payments/** × currency' })), cwd: d });
    const elsewhere = await run(MODE, { input: prompt(d, '/devanity decide G-002 prorate'), cwd: d });
    assert.ok(elsewhere.stdout.includes('no entry for payments/**'), elsewhere.stdout);
    assert.equal(readMap(d).paths['billing/**'].invariants, undefined);
    const bare = repo(null);
    await run(ORACLE, { input: stopPayload(bare, decideBlock('blocking', 'G-003', 'Prorate?')), cwd: bare });
    const r = await run(MODE, { input: prompt(bare, '/devanity decide G-003 prorate'), cwd: bare });
    assert.ok(r.stdout.includes('RECORDED') && r.stdout.includes('no valid devanity.rules.json'), r.stdout);
  });
});

// FASE-C, C4 (T6): the axis is resolved against the keys of the map when the block is rendered, so a
// rule never stays out of the map because the area was named by a nickname.
describe('the axis of a [DECIDE] is resolved against the map when it is rendered', () => {
  const rulesMod = require(join(hooksDir, 'devanity-rules.js'));
  const WIDE = { version: 1, paths: { 'packages/core/src/modules/orders/**': { tier: 'high-risk' }, 'src/index/**': { tier: 'normal' }, 'billing/**': { tier: 'high-risk' } } };

  test('a nickname a key carries is refused once, with that key, and nothing is queued for a human', async () => {
    const d = repo(WIDE);
    const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Keep cancelled orders?', { axis: 'orders × retention' })), cwd: d });
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'block', r.stdout);
    assert.ok(out.reason.includes('G-001') && out.reason.includes('`orders`') && out.reason.includes('packages/core/src/modules/orders/** × retention'), out.reason);
    assert.equal(ledger.decisions(d).length, 0, 'the refused block never reaches the pending list');
    assert.ok(ledger.read(d, 'events').some((e) => e.kind === 'decide_axis_refused' && e.id === 'G-001'));
    // written again with the key, it is queued and its answer reaches the map with no hand edit
    const again = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Keep cancelled orders?', { axis: 'packages/core/src/modules/orders/** × retention' })), cwd: d });
    assert.equal(again.stdout, '', again.stdout);
    const ans = await run(MODE, { input: prompt(d, '/devanity decide G-001 prorate'), cwd: d });
    assert.ok(ans.stdout.includes('Written to the map as P-001 under packages/core/src/modules/orders/**'), ans.stdout);
  });

  test('a path or a narrower glob under a key is refused with the key that covers it', async () => {
    const d = repo(WIDE);
    for (const [id, axis] of [['G-001', 'billing/invoices.py × rounding'], ['G-002', 'billing/invoices/** × rounding'], ['G-003', 'billing × rounding']]) {
      const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', id, `Round half up (${id})?`, { axis })), cwd: d });
      assert.ok(r.stdout.includes('"decision":"block"') && r.stdout.includes('billing/** × rounding'), `${axis}: ${r.stdout}`);
    }
    assert.equal(ledger.decisions(d).length, 0);
  });

  test('a second pass that still names no key is queued as before, never held', async () => {
    const d = repo(WIDE);
    const payload = JSON.parse(stopPayload(d, decideBlock('blocking', 'G-001', 'Keep cancelled orders?', { axis: 'orders × retention' })));
    const r = await run(ORACLE, { input: JSON.stringify({ ...payload, stop_hook_active: true }), cwd: d });
    assert.equal(r.stdout, '', r.stdout);
    assert.equal(ledger.decisions(d).length, 1);
  });

  test('what no key would resolve is left as it is: an area the map lacks, a risk acceptance, a block with no rule, no map', async () => {
    const d = repo(WIDE);
    const cases = [
      decideBlock('blocking', 'G-001', 'Which currency?', { axis: 'payments × currency' }),
      decideBlock('blocking', 'G-002', 'Accept the stale cache?', { axis: 'orders × staleness' }).replace('[G-002][rule]', '[G-002][acceptance]'),
      decideBlock('blocking', 'G-003', 'Which name?', { axis: 'orders × naming', rule: null }),
    ];
    for (const c of cases) assert.equal((await run(ORACLE, { input: stopPayload(d, c), cwd: d })).stdout, '', c);
    assert.equal(ledger.decisions(d).length, 3);
    const bare = repo(null);
    assert.equal((await run(ORACLE, { input: stopPayload(bare, decideBlock('blocking', 'G-001', 'Keep?', { axis: 'orders × retention' })), cwd: bare })).stdout, '');
  });

  test('a key reads as itself: between backticks, and with an x in its name', async () => {
    const d = repo(WIDE);
    for (const [id, axis, area] of [['G-001', '`billing/**` × rounding', 'billing/**'], ['G-002', 'src/index/** × naming', 'src/index/**'], ['G-003', 'src/index/** x casing', 'src/index/**']]) {
      const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', id, `Question ${id}?`, { axis, rule: `the rule of ${id}` })), cwd: d });
      assert.equal(r.stdout, '', `${axis}: ${r.stdout}`);
      const ans = await run(MODE, { input: prompt(d, `/devanity decide ${id} prorate`), cwd: d });
      assert.ok(ans.stdout.includes(`under ${area}`), `${axis}: ${ans.stdout}`);
    }
  });

  test('the area of an axis and the keys a name resolves to', () => {
    assert.equal(rulesMod.axisArea('src/index/** × naming'), 'src/index/**');
    assert.equal(rulesMod.axisArea('`billing/**`×rounding'), 'billing/**');
    assert.equal(rulesMod.axisArea('mailbox'), 'mailbox');
    const keys = Object.keys(WIDE.paths);
    assert.deepEqual(rulesMod.keysNamed(keys, 'Orders'), ['packages/core/src/modules/orders/**']);
    assert.deepEqual(rulesMod.keysNamed(keys, 'order'), [], 'a part of a word names nothing');
    assert.deepEqual(rulesMod.keysNamed(keys, 'the orders module'), [], 'a phrase names nothing');
    assert.deepEqual(rulesMod.keysNamed(keys, 'billing/**'), [], 'a key is no nickname');
    assert.deepEqual(rulesMod.keysNamed(['**', 'billing/**'], 'billing/x.py'), ['billing/**', '**'], 'the narrower key first');
  });

  test('a name the agent wrote never stalls the stop against a key with many wildcards', async () => {
    const d = repo({ version: 1, paths: { '**/*-*-*-*-*.md': { tier: 'normal' }, 'billing/**': { tier: 'high-risk' } } });
    const t0 = Date.now();
    const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Which?', { axis: `${'-'.repeat(380)} × s` })), cwd: d, timeoutMs: 8000 });
    assert.equal(r.code, 0, `killed after ${Date.now() - t0} ms`);
    assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
    assert.equal(ledger.decisions(d).length, 1, 'queued as it is');
  });

  test('every refused block is named, and no more than twenty are refused in one message', async () => {
    const d = repo(WIDE);
    const many = (k) => Array.from({ length: k }, (_, i) => decideBlock('blocking', `G-${String(i + 1).padStart(3, '0')}`, `Question ${i + 1}?`, { axis: 'orders × retention', rule: `rule ${i + 1}` })).join('\n\n');
    const r = await run(ORACLE, { input: stopPayload(d, many(12)), cwd: d });
    const { reason } = JSON.parse(r.stdout);
    for (const id of ['G-001', 'G-010', 'G-011', 'G-012']) assert.ok(reason.includes(id), `${id}: ${reason}`);
    assert.equal(ledger.decisions(d).length, 0);
    const e = repo(WIDE);
    await run(ORACLE, { input: stopPayload(e, many(30)), cwd: e });
    assert.equal(ledger.read(e, 'events').filter((x) => x.kind === 'decide_axis_refused').length, 20);
  });

  test('an axis that resolved before still resolves: an x glued to text, a key that carries backticks', async () => {
    const d = repo({ version: 1, paths: { 'billing/**': { tier: 'high-risk' }, '`gen`/**': { tier: 'normal' } } });
    const cases = [['G-001', 'billing/** xref', 'billing/**'], ['G-002', 'billing/**x proration', 'billing/**'], ['G-003', 'billing/**xproration', 'billing/**'], ['G-004', '`gen`/** × naming', '`gen`/**']];
    for (const [id, axis, area] of cases) {
      const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', id, `Question ${id}?`, { axis, rule: `the rule of ${id}` })), cwd: d });
      assert.equal(r.stdout, '', `${axis}: ${r.stdout}`);
      const ans = await run(MODE, { input: prompt(d, `/devanity decide ${id} prorate`), cwd: d });
      assert.ok(ans.stdout.includes(`under ${area}`), `${axis}: ${ans.stdout}`);
    }
  });

  test('the refusal rides with the form note in one reason, and its event says what was named and which keys', async () => {
    const d = repo(WIDE);
    const fenced = ['```', decideBlock('blocking', 'G-002', 'Which currency?', { axis: 'billing/** × currency' }), '```'].join('\n');
    const r = await run(ORACLE, { input: stopPayload(d, `${decideBlock('provisional', 'G-001', 'Keep cancelled orders?', { axis: 'orders × retention', acted: 'src/a.js, flip the flag' })}\n\n${fenced}`), cwd: d });
    const { reason } = JSON.parse(r.stdout);
    assert.ok(reason.includes('packages/core/src/modules/orders/** × retention'), reason);
    assert.ok(reason.includes('G-002 reads as a decision but was not queued'), reason);
    const ev = ledger.read(d, 'events').find((x) => x.kind === 'decide_axis_refused');
    assert.deepEqual([ev.id, ev.named, ev.keys], ['G-001', 'orders', ['packages/core/src/modules/orders/**']]);
  });

  // The third verification (2026-12-09).
  test('a map of keys carrying many `**` never holds the stop: every refused block is named in time', async () => {
    const paths = {}; for (let i = 0; i < 50; i++) paths[`**/a/**/a/**/a/**/${'a/'.repeat(20)}z${i}/z`] = { tier: 'normal' };
    const d = repo({ version: 1, paths });
    const msg = Array.from({ length: 20 }, (_, i) => decideBlock('blocking', `G-${String(i + 1).padStart(3, '0')}`, `Q ${i}?`, { axis: `z × s${i}`, rule: `rule ${i}` })).join('\n\n');
    const t = Date.now();
    const r = await run(ORACLE, { input: stopPayload(d, msg), cwd: d, timeoutMs: 15000 });
    assert.equal(r.code, 0, `killed after ${Date.now() - t} ms`);
    assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
    const { reason } = JSON.parse(r.stdout);
    for (const id of ['G-001', 'G-020']) assert.ok(reason.includes(id), id);
  });

  test('where the former reading of an axis is a key, it is the key, whatever the new reading finds', async () => {
    for (const [paths, axis, area] of [[{ '`billing/**`': {}, 'billing/**': {} }, '`billing/**` × rounding', '`billing/**`'], [{ ma: {}, 'max/**': {} }, 'max/** × rounding', 'ma']]) {
      const d = repo({ version: 1, paths });
      const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Round?', { axis })), cwd: d });
      assert.equal(r.stdout, '', `${axis}: ${r.stdout}`);
      const ans = await run(MODE, { input: prompt(d, '/devanity decide G-001 prorate'), cwd: d });
      assert.ok(ans.stdout.includes(`under ${area}`), `${axis}: ${ans.stdout}`);
    }
  });

  // The fourth verification (2026-12-09).
  test('the reading has a time of its own: long wildcard keys against many long names never hold the stop', async () => {
    const paths = {}; for (let i = 0; i < 1000; i++) paths[`*${'a'.repeat(180)}${i}/**`] = { tier: 'normal' };
    const d = repo({ version: 1, paths });
    const msg = Array.from({ length: 300 }, (_, i) => decideBlock('blocking', `G-${String(i + 1).padStart(3, '0')}`, `Q ${i}?`, { axis: `${'a'.repeat(390)} × s${i}`, rule: `rule ${i}` })).join('\n\n');
    const t = Date.now();
    const r = await run(ORACLE, { input: stopPayload(d, msg), cwd: d, timeoutMs: 30000 });
    assert.equal(r.code, 0);
    assert.ok(Date.now() - t < 10000, `${Date.now() - t} ms`);
  });

  test('an id is named whole, and the blocks left alone are queued as they were before the reading', async () => {
    const d = repo(WIDE);
    const long = (k) => `AB-${'x'.repeat(38)}q${k}`;
    const r = await run(ORACLE, { input: stopPayload(d, [1, 2].map((k) => decideBlock('blocking', long(k), `Q ${k}?`, { axis: 'orders × retention', rule: `rule ${k}` })).join('\n\n')), cwd: d });
    for (const k of [1, 2]) assert.ok(JSON.parse(r.stdout).reason.includes(long(k)), long(k));
    const e = repo(WIDE);
    const blocks = [
      ...Array.from({ length: 5 }, (_, i) => decideBlock('blocking', `G-${100 + i}`, `Nick ${i}?`, { axis: 'orders × retention', rule: `nick ${i}` })),
      ...Array.from({ length: 20 }, (_, i) => decideBlock('blocking', `G-${200 + i}`, `Key ${i}?`, { axis: 'billing/** × rounding', rule: `key ${i}` })),
    ];
    await run(ORACLE, { input: stopPayload(e, blocks.join('\n\n')), cwd: e });
    assert.deepEqual(ledger.decisions(e).map((x) => x.id), Array.from({ length: 15 }, (_, i) => `G-${200 + i}`));
    const f = repo(WIDE);
    await run(ORACLE, { input: stopPayload(f, [decideBlock('blocking', 'G-001', 'Nick?', { axis: 'orders × retention' }), decideBlock('blocking', 'G-001', 'Other?', { axis: 'payments × currency' })].join('\n\n')), cwd: f });
    assert.deepEqual(ledger.decisions(f).map((x) => [x.id, x.asked_as]), [['G-001-2', 'G-001']]);
  });

  // The fifth verification (2026-12-09).
  test('an answer that named its path keeps the key the path reads to, where the former reading of the axis is no key', async () => {
    const d = repo({ version: 1, paths: { 'src/index/**': { tier: 'normal' }, 'src/index/a.js': { tier: 'normal' } } });
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Name exports?', { axis: 'src/index/** × naming', rule: 'exports are named' })), cwd: d });
    await run(MODE, { input: prompt(d, '/devanity decide G-001 prorate --path src/index/a.js'), cwd: d });
    await run(MODE, { input: prompt(d, '/devanity decide G-001 flat'), cwd: d });
    assert.deepEqual(readMap(d).paths['src/index/a.js'].invariants.map((v) => v.rule), ['exports are named']);
    assert.ok(!(readMap(d).paths['src/index/**'].invariants || []).length, JSON.stringify(readMap(d).paths['src/index/**']));
  });

  test('a map past the size the reading takes is not read for it: the block is queued as before', async () => {
    const paths = { ...WIDE.paths }; for (let i = 0; i < 40000; i++) paths[`gen/area-${String(i).padStart(6, '0')}/**`] = {};
    const d = repo({ version: 1, paths });
    const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Keep cancelled orders?', { axis: 'orders × retention' })), cwd: d });
    assert.equal(r.stdout, '', r.stdout);
    assert.deepEqual(ledger.decisions(d).map((x) => x.id), ['G-001']);
  });

  // The sixth verification (2026-12-09): the ranking walked every pair again for every name.
  test('twenty names against fifty wildcard keys are ranked well within the reading\'s time', () => {
    const keys = Array.from({ length: 50 }, (_, i) => `**/a/**/a/**/a/**/${'a/'.repeat(20)}z${i}/z`);
    const t = Date.now();
    for (let i = 0; i < 20; i++) rulesMod.keysNamed(keys, 'z');
    assert.ok(Date.now() - t < 600, `${Date.now() - t} ms`);
  });

  test('a key holding any character keeps its own pairs: the ranking is the same before and after other maps', () => {
    const rank = (first) => spawnSync(process.execPath, ['-e', `const r = require(${JSON.stringify(join(hooksDir, 'devanity-rules.js'))});
      for (const keys of ${JSON.stringify(first)}) r.keysNamed(keys, 'x');
      process.stdout.write(JSON.stringify(r.keysNamed(['x\\0*', 'q.x'], 'x')));`], { encoding: 'utf8' }).stdout;
    const cold = rank([]);
    assert.ok(cold.length > 2, cold);
    assert.equal(rank([['q.x\0x', '*']]), cold);
  });

  test('the narrower key comes first whatever the file order, and a covering key before one that only carries the word', () => {
    const k = rulesMod.keysNamed;
    const seen = k(['a/b/*', '*/b/c.ts', 'a/**/*/**', '*/*/c.ts'], 'a/b/c.ts');
    assert.ok(seen.indexOf('a/b/*') < seen.indexOf('a/**/*/**') && seen.indexOf('*/b/c.ts') < seen.indexOf('*/*/c.ts'), String(seen));
    assert.ok(seen.slice(0, 3).includes('a/b/*'), 'a key no other key narrows survives the cut to three');
    const order = k(['a/**', '*/b/c.ts', 'a/b/**', 'a/b/*'], 'a/b/c.ts');
    assert.ok(order.indexOf('a/b/*') < order.indexOf('a/b/**') && order.indexOf('a/b/**') < order.indexOf('a/**'), String(order));
    assert.equal(k(['apps/web/src/features/billing/components/**', 'services/billing/**', 'packages/billing/**', 'billing/**'], 'billing')[0], 'billing/**');
    assert.deepEqual(k(['src/a/**'], 'a'), ['src/a/**'], 'a word of one letter is a word');
    assert.deepEqual(k([`${'k'.repeat(201)}/billing/**`], 'billing'), [], 'a key too long to be told whole names nothing');
  });

  test('an answer whose axis names a key never reads its path against the map\'s globs', async () => {
    const d = repo({ version: 1, paths: { 'billing/**': { tier: 'high-risk' }, '*a*a*a*a*a*a*a*a*c': { tier: 'normal' } } });
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Prorate?', { axis: 'billing/** × r' })), cwd: d });
    const t = Date.now();
    const ans = await run(MODE, { input: prompt(d, `/devanity decide G-001 prorate --path ${'a'.repeat(48)}`), cwd: d, timeoutMs: 8000 });
    assert.ok(ans.stdout.includes('Written to the map as P-001 under billing/**'), ans.stdout);
    assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms`);
  });

  test('the reading runs no glob of the map against a path: a trivial key of many stars never holds the stop', async () => {
    const d = repo({ version: 1, paths: { 'billing/**': { tier: 'normal' }, [`${'**'.repeat(13)}Z`]: { tier: 'trivial' } } });
    const t = Date.now();
    const r = await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-001', 'Keep invoices?', { axis: 'billing/** × retention' })), cwd: d, timeoutMs: 8000 });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, '');
    assert.deepEqual(ledger.decisions(d).map((x) => x.id), ['G-001']);
    assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms`);
  });

  test('a name read against many keys stops at the reading\'s time, between two keys', () => {
    const P = `*${'a'.repeat(32)}b`;
    const keys = Array.from({ length: 6000 }, (_, i) => `**/${P}/**/${P}/**/${P}/**/x${i}`);
    const t = Date.now();
    assert.deepEqual(rulesMod.keysNamed(keys, Array.from({ length: 4 }, () => `${'a'.repeat(98)}b`).join('/'), t + 100), []);
    assert.ok(Date.now() - t < 600, `${Date.now() - t} ms`);
  });
});

describe('/devanity accept answers the provisional batch', () => {
  test('every provisional is answered with the label its recommendation names, exceptions as given; blocking ones stay', async () => {
    const d = repo();
    const msg = [
      decideBlock('provisional', 'G-001', 'Prorate on plan change?', { acted: 'prorate (src/billing/change.ts:41)' }),
      decideBlock('provisional', 'G-002', 'Round invoices half-even?', { axis: 'src/api/** × rounding', rule: 'invoice totals round half to even', options: 'half-even → bankers rounding · half-up → school rounding', recommendation: 'half-even p=0.6', acted: 'half-even (src/api/round.ts:3)' }),
      decideBlock('blocking', 'G-003', 'Delete the legacy ledger table?', { axis: 'billing/** × retention', rule: 'legacy rows are kept', options: 'keep → rows stay · drop → rows are deleted', recommendation: 'keep p=0.9' }),
    ].join('\n');
    await run(ORACLE, { input: stopPayload(d, msg), cwd: d });
    assert.equal(ledger.pendingDecisions(d).length, 3);
    const r = await run(MODE, { input: prompt(d, '/devanity accept --except G-002 no'), cwd: d });
    assert.ok(r.stdout.includes('G-002 = no') && r.stdout.includes('REJECTED') && r.stdout.includes('Revert the provisional slice'), r.stdout);
    assert.ok(r.stdout.includes('G-001 = prorate') && r.stdout.includes('P-001 under billing/**'), r.stdout);
    const byId = Object.fromEntries(ledger.decisions(d).map((x) => [x.id, x]));
    assert.equal(byId['G-001'].status, 'decided'); assert.equal(byId['G-001'].by, 'human'); assert.equal(byId['G-001'].option, 'prorate');
    assert.equal(byId['G-002'].status, 'rejected');
    assert.equal(byId['G-003'].status, 'pending', 'a blocking decision is never accepted in batch');
    assert.deepEqual(readMap(d).paths['billing/**'].invariants.map((p) => p.id), ['P-001']);
    assert.equal(readMap(d).paths['src/api/**'].invariants, undefined, 'a rejected rule is not written');
    const none = await run(MODE, { input: prompt(d, '/devanity accept'), cwd: d });
    assert.equal(none.stdout.trim(), 'DEVANITY ACCEPT: no provisional decision pending.');
    assert.equal((await run(MODE, { input: prompt(d, 'please run /devanity accept for me'), cwd: d })).stdout, '', 'whole message only');
  });

  test('a recommendation that is the placeholder answers nothing and writes no rule', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, [
      decideBlock('provisional', 'G-004', 'Retries?', { axis: 'billing/** × retries', rule: 'retries are bounded at 3', recommendation: '<option> p=0.6', acted: 'bounded (src/billing/retry.ts:1)' }),
      decideBlock('provisional', 'G-005', 'Backoff?', { axis: 'billing/** × backoff', rule: 'backoff doubles', recommendation: '<recommended label>, p=0.6', acted: 'doubles (src/billing/retry.ts:2)' }),
      decideBlock('provisional', 'G-006', 'Jitter?', { axis: 'billing/** × jitter', rule: 'jitter is full', recommendation: '<the pick and its basis: labeled; p=<0–1>>', acted: 'full (src/billing/retry.ts:3)' }),
      decideBlock('provisional', 'G-009', 'Keep?', { axis: 'src/api/** × keep', rule: 'nothing changes', options: '<none> → keep it · usd → b', recommendation: '<none>, p=0.6', acted: 'kept (src/billing/retry.ts:6)' }),
      decideBlock('provisional', 'G-010', 'Unbounded named?', { axis: 'src/api/** × unbounded', rule: 'retries never stop here', options: '<option> unbounded → retry forever · bounded → cap at 3', recommendation: '<option> unbounded, p=0.5', acted: 'forever (src/api/retry.ts:1)' }),
      decideBlock('provisional', 'G-011', 'Dot label?', { axis: 'src/api/** × dot', rule: 'dots stay', options: '<none>. → keep it · usd → b', recommendation: '<none>.', acted: 'kept (src/api/retry.ts:2)' }),
      decideBlock('provisional', 'G-008', 'Unbounded?', { axis: 'billing/** × unbounded', rule: 'retries never stop', options: '<option> unbounded → retry forever · bounded → cap at 3', recommendation: '<option>', acted: 'forever (src/billing/retry.ts:5)' }),
      decideBlock('provisional', 'G-007', 'Cap?', { axis: 'billing/** × cap', rule: 'the cap is 10', recommendation: '`<recommended label>`, p=0.6', acted: 'ten (src/billing/retry.ts:4)' }),
    ].join('\n')), cwd: d });
    const r = await run(MODE, { input: prompt(d, '/devanity accept'), cwd: d });
    for (const id of ['G-010', 'G-011']) assert.ok(ledger.decisions(d).some((x) => x.id === id && x.by === 'human'), `a recommendation naming a <…>-led option is an answer: ${id}\n${r.stdout}`);
    assert.ok(ledger.decisions(d).some((x) => x.id === 'G-009' && x.by === 'human' && x.option === '<none>'), `a <…> option named whole is an answer:\n${r.stdout}`);
    for (const id of ['G-004', 'G-005', 'G-006', 'G-007', 'G-008']) assert.ok(!ledger.decisions(d).some((x) => x.id === id && x.by === 'human'), `${id}:\n${r.stdout}`);
    assert.equal(readMap(d).paths['billing/**'].invariants, undefined, 'no rule written from a placeholder');
  });
});

describe('a recap never reopens a question', () => {
  test('the same id on the same axis, reworded or translated, is the question already asked', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-004', 'Where may a check be declared?', { axis: 'billing/** × check-source' })), cwd: d });
    await run(MODE, { input: prompt(d, '/devanity decide G-004 prorate'), cwd: d });
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-004', 'De onde pode vir um check?', { axis: 'billing/** × check-source' })), cwd: d });
    assert.deepEqual(ledger.pendingDecisions(d).map((x) => x.id), [], 'a recap was queued as a new question');
    await run(ORACLE, { input: stopPayload(d, decideBlock('blocking', 'G-004', 'Another axis entirely?', { axis: 'billing/** × rounding' })), cwd: d });
    assert.deepEqual(ledger.pendingDecisions(d).map((x) => x.id), ['G-004-2'], 'a new axis under a reused id is still asked');
    const e = repo();
    await run(ORACLE, { input: stopPayload(e, [decideBlock('blocking', 'G-007', 'Q one?', { axis: '' }), decideBlock('blocking', 'G-007', 'Q two?', { axis: '' })].join('\n')), cwd: e });
    assert.deepEqual(ledger.pendingDecisions(e).map((x) => x.id), ['G-007', 'G-007-2'], 'an empty axis is no axis: two questions stay two');
    await run(ORACLE, { input: stopPayload(e, decideBlock('blocking', 'G-008', 'Case one?', { axis: 'billing/** × check-source' })), cwd: e });
    await run(ORACLE, { input: stopPayload(e, decideBlock('blocking', 'G-008', 'Case two?', { axis: 'Billing/** × Check-Source' })), cwd: e });
    assert.ok(!ledger.pendingDecisions(e).some((x) => x.id === 'G-008-2'), 'an axis read regardless of case');
  });
});

describe('/devanity allow is authority, apart from any choice', () => {
  test('allow <glob> authorizes for the open change like decide --path; --standing never expires and never ties to a change', async () => {
    const d = repo();
    mkdirSync(join(d, 'billing'), { recursive: true }); writeFileSync(join(d, 'billing', 'x.py'), 'a\n');
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, 'high-risk: blocked before any allow');
    const r = await run(MODE, { input: prompt(d, '/devanity allow billing/** --standing'), cwd: d });
    assert.ok(r.stdout.includes('A-billing = yes') && r.stdout.includes('standing'), r.stdout);
    const rec = ledger.decisions(d).find((x) => x.id === 'A-billing');
    assert.equal(rec.by, 'human'); assert.equal(rec.standing, true); assert.equal(rec.path, 'billing/**'); assert.equal(rec.contract, null);
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 0);
    // 25 hours later, no open change: a standing grant still authorizes; a plain one no longer does.
    const dir = ledger.ledgerDir(d);
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    writeFileSync(join(dir, 'decisions.jsonl'), [
      { ts: old, id: 'A-billing', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', standing: true, contract: null },
      { ts: old, id: 'D-api', status: 'decided', by: 'human', chosen: 'yes', path: 'src/api/**', contract: null },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
    mkdirSync(join(d, 'src', 'api'), { recursive: true }); writeFileSync(join(d, 'src', 'api', 'x.ts'), 'a\n');
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 0, 'standing: still allowed after 24 h');
    const plain = await run(MODE, { input: prompt(d, '/devanity allow src/api/**'), cwd: d });
    assert.ok(plain.stdout.includes('for 24 h') && !plain.stdout.includes('standing'), plain.stdout);
    assert.equal(ledger.decisions(d).find((x) => x.id === 'A-src').standing, undefined);
    assert.equal((await run(MODE, { input: prompt(d, '/devanity allow'), cwd: d })).stdout.trim(), 'DEVANITY ALLOW: usage is `/devanity allow <glob> [--standing]`.');
  });
});

describe('kind: order — the order of drivers is a principle; a trade answered as `a > b` extends it (FASE-B §3.5, slice 7)', () => {
  const rulesMod = require(join(hooksDir, 'devanity-rules.js'));
  const withOrder = (rule) => ({ version: 1, paths: { 'billing/**': { tier: 'high-risk', invariants: [{ id: 'P-001', kind: 'order', rule, declared: true }] } } });
  const trade = (id, rule, axis = `billing/** × ${id}`) => decideBlock('blocking', id, `Which driver wins in ${id}?`, { rule, axis, options: 'a → x; also decides y · b → z; also decides w', recommendation: 'a, p=0.7' }).replace('[rule]', '[trade]');

  test('an order names two drivers or more, each once', () => {
    assert.deepEqual(rulesMod.parseRules(JSON.stringify(withOrder('correctness > simplicity > speed'))).errors, []);
    for (const bad of ['correctness', 'speed > speed', 'a >  > b']) assert.ok(rulesMod.parseRules(JSON.stringify(withOrder(bad))).errors.some((e) => e.includes('order')), bad);
  });

  test('a trade answered with an order rule extends the area\'s order in place, from the decision', async () => {
    const d = repo(withOrder('correctness > simplicity'));
    await run(ORACLE, { input: stopPayload(d, trade('G-001', 'simplicity > speed')), cwd: d });
    const ans = await run(MODE, { input: prompt(d, '/devanity decide G-001 a'), cwd: d });
    assert.ok(ans.stdout.includes('extends the order P-001'), ans.stdout);
    assert.deepEqual(readMap(d).paths['billing/**'].invariants, [{ id: 'P-001', kind: 'order', rule: 'correctness > simplicity > speed', declared: true, from: ['G-001'] }]);
  });

  test('with no order yet, the answer starts one', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, trade('G-001', 'correctness > speed')), cwd: d });
    await run(MODE, { input: prompt(d, '/devanity decide G-001 a'), cwd: d });
    assert.deepEqual(readMap(d).paths['billing/**'].invariants, [{ id: 'P-001', rule: 'correctness > speed', kind: 'order', from: ['G-001'] }]);
  });

  test('an answer that contradicts the order, or that the order cannot place, stays in the ledger and says which', async () => {
    const d = repo(withOrder('correctness > simplicity > speed'));
    await run(ORACLE, { input: stopPayload(d, trade('G-001', 'speed > correctness')), cwd: d });
    const cycle = await run(MODE, { input: prompt(d, '/devanity decide G-001 a'), cwd: d });
    assert.ok(cycle.stdout.includes('contradicts the order P-001'), cycle.stdout);
    await run(ORACLE, { input: stopPayload(d, trade('G-002', 'cost > latency')), cwd: d });
    const loose = await run(MODE, { input: prompt(d, '/devanity decide G-002 a'), cwd: d });
    assert.ok(loose.stdout.includes('does not rank'), loose.stdout);
    assert.equal(readMap(d).paths['billing/**'].invariants[0].rule, 'correctness > simplicity > speed');
    assert.equal(ledger.decisions(d).find((x) => x.id === 'G-002').status, 'decided', 'the answer itself is recorded');
  });
});

describe('kind: order — what the seventh verifier round found', () => {
  const rulesMod = require(join(hooksDir, 'devanity-rules.js'));
  const trade = (id, rule, options = 'a → x; also decides y · b → z; also decides w', recommendation = 'a, p=0.7') =>
    decideBlock('blocking', id, `Which driver wins in ${id}?`, { rule, axis: `billing/** × ${id}`, options, recommendation }).replace('[rule]', '[trade]');

  test('a ranking is the recommended option\'s: the other option answered writes no order', async () => {
    const d = repo();
    await run(ORACLE, { input: stopPayload(d, trade('G-001', 'speed > correctness')), cwd: d });
    const ans = await run(MODE, { input: prompt(d, '/devanity decide G-001 b'), cwd: d });
    assert.equal(readMap(d).paths['billing/**'].invariants, undefined, ans.stdout);
    assert.ok(ans.stdout.includes('ledger only'), ans.stdout);
  });

  test('prose with `>` is no order; an area holds one order', () => {
    assert.equal(rulesMod.orderDrivers('retry when latency > 2s'), null);
    assert.deepEqual(rulesMod.orderDrivers('correctness > time to market'), ['correctness', 'time to market']);
    const two = { version: 1, paths: { 'billing/**': { tier: 'high-risk', invariants: [{ id: 'P-001', kind: 'order', rule: 'a > b', declared: true }, { id: 'P-002', kind: 'order', rule: 'c > d', declared: true }] } } };
    assert.ok(rulesMod.parseRules(JSON.stringify(two)).errors.some((e) => e.includes('one order')));
  });
});
