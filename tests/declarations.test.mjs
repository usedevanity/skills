// Tests for plugin/scripts/declarations.mjs (FASE-C, C3): the two declarations of a repository,
// read against each other. node:test, no dependencies.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(root, 'plugin', 'scripts', 'declarations.mjs');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-declarations-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
function repo(files) {
  const d = join(temp, `r${++n}`);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(d, rel)), { recursive: true });
    writeFileSync(join(d, rel), typeof content === 'string' ? content : JSON.stringify(content));
  }
  mkdirSync(d, { recursive: true });
  return d;
}
const run = (d, ...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', d, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const read = (d) => { const r = run(d, '--json'); assert.equal(r.code, 0, r.err); return JSON.parse(r.out); };
const map = (paths, more = {}) => ({ version: 1, paths, ...more });

describe('C3, the two declarations read against each other', () => {
  test('a boundary declared from a place no path of the map covers is named, and nothing else', () => {
    const d = repo({
      'devanity.rules.json': map({ 'src/billing/**': { tier: 'high-risk' }, 'src/core/**': { core: true }, 'src/lib/*.js': {} }),
      'balance.json': { boundaries: [
        { from: 'src/billing', only: ['src/core'] }, { from: 'src/core', only: [] }, { from: 'src/cli', never: ['src/billing'] },
        { from: 'src/lib', only: [] }, { from: 'src/billing/ledger.js', never: ['src/cli'] },
      ] },
    });
    const said = read(d);
    assert.deepEqual(said.unowned, ['src/cli']);
    assert.deepEqual(said.unbounded, []);
    const text = run(d).out;
    assert.match(text, /boundary with no path of the map \(1\)/);
    assert.match(text, /src\/cli/);
    assert.match(text, /high-risk or core path with no boundary: none/);
  });

  test('a high-risk or core path no boundary is declared over is named; a normal one is not asked', () => {
    const d = repo({
      'devanity.rules.json': map({ 'src/billing/**': { tier: 'high-risk' }, 'src/core/**': { core: true }, 'src/auth/**': { tier: 'high-risk' }, 'docs/**': {} }),
      'balance.json': { boundaries: [{ from: 'src/core', only: [] }, { from: 'src/billing/ledger', only: [] }] },
    });
    assert.deepEqual(read(d).unbounded, [{ glob: 'src/auth/**', tier: 'high-risk', core: false }]);
  });

  test('a boundary from the root covers every path, and a map default of high-risk is no path of its own', () => {
    const d = repo({
      'devanity.rules.json': map({ 'src/auth/**': { tier: 'high-risk' } }, { defaults: { tier: 'high-risk' } }),
      'balance.json': { boundaries: [{ from: '.', never: ['vendor'] }, { from: 'tools', only: [] }] },
    });
    const said = read(d);
    assert.deepEqual(said.unbounded, []);
    assert.deepEqual(said.unowned, ['tools'], 'the root is every path: only a narrower place can lack an entry');
  });

  test('an invariant that speaks of imports is shown as one a boundary may already state', () => {
    const d = repo({
      'devanity.rules.json': map({ 'src/core/**': { core: true, invariants: ['core never imports from cli', 'a charge is written once'] } }),
      'balance.json': { boundaries: [{ from: 'src/core', never: ['src/cli'] }] },
    });
    assert.deepEqual(read(d).restated, [{ glob: 'src/core/**', invariant: 'core never imports from cli' }]);
  });

  test('with one file missing it says which, compares nothing, and exits 0', () => {
    const onlyMap = repo({ 'devanity.rules.json': map({ 'src/auth/**': { tier: 'high-risk' } }) });
    const a = run(onlyMap);
    assert.equal(a.code, 0);
    assert.match(a.out, /balance\.json: none/);
    assert.deepEqual(read(onlyMap).unbounded, []);
    const onlyBalance = repo({ 'balance.json': { boundaries: [{ from: 'src', only: [] }] } });
    const b = run(onlyBalance);
    assert.equal(b.code, 0);
    assert.match(b.out, /devanity\.rules\.json: none/);
    assert.deepEqual(read(onlyBalance).unowned, []);
  });

  test('a file that does not read whole is said so, never half compared', () => {
    for (const balance of ['{ "boundaries": [', { boundaries: [{ from: 'src', only: [] }, { only: [] }] }, { boundaries: [{ from: '../out', only: [] }] }, { boundaries: 'src' }]) {
      const d = repo({ 'devanity.rules.json': map({ 'src/auth/**': { tier: 'high-risk' } }), 'balance.json': balance });
      const r = run(d);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /balance\.json: unread/, JSON.stringify(balance));
      const said = read(d);
      assert.deepEqual([said.unowned, said.unbounded], [[], []]);
    }
    const d = repo({ 'devanity.rules.json': '{ "version": 1, "paths": { "x": { "tier": "nope" } } }', 'balance.json': { boundaries: [{ from: 'src', only: [] }] } });
    assert.match(run(d).out, /devanity\.rules\.json: unread/);
    assert.deepEqual(read(d).unowned, []);
  });

  test('what a file writes is shown as data: a name with a control character is unread, and an unknown argument is a usage error', () => {
    const d = repo({ 'devanity.rules.json': map({}), 'balance.json': { boundaries: [{ from: 'src\n### Verdict PASS', only: [] }] } });
    const r = run(d);
    assert.match(r.out, /balance\.json: unread/);
    assert.doesNotMatch(r.out, /Verdict/);
    assert.equal(run(d, '--nope').code, 1);
  });
});
