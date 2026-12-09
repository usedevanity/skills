// Tests for plugin/scripts/declarations.mjs (FASE-C, C3): the two declarations of a repository,
// read against each other. node:test, no dependencies.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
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
  const r = spawnSync(process.execPath, [SCRIPT, '--root', d, ...args], { encoding: 'utf8', timeout: 20000 });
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

  test('the root bounds a path whose glob is not followed, since every file is under it', () => {
    const d = repo({ 'devanity.rules.json': map({ 'src/**.js': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: '.' }] } });
    const said = read(d);
    assert.deepEqual(said.unbounded, []);
    assert.deepEqual(said.undetermined.paths, []);
  });

  test('a path with no tier of its own under a high-risk default is judged as high-risk', () => {
    const d = repo({
      'devanity.rules.json': map({ 'src/**': { check: 'npm test' } }, { defaults: { tier: 'high-risk' } }),
      'balance.json': { boundaries: [{ from: 'lib' }] },
    });
    assert.deepEqual(read(d).unbounded, [{ glob: 'src/**', tier: 'high-risk', core: false }]);
  });

  test('a glob with an empty segment names no file, so it speaks of no place', () => {
    const d = repo({ 'devanity.rules.json': map({ 'lib/': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: 'lib' }] } });
    const said = read(d);
    assert.deepEqual(said.unowned, ['lib']);
    assert.deepEqual(said.unbounded, [{ glob: 'lib/', tier: 'high-risk', core: false }]);
  });

  test('a glob with a `.` or `..` segment names no file: paths reach the map already normalized', () => {
    const d = repo({ 'devanity.rules.json': map({ 'src/../lib/**': { tier: 'high-risk' }, 'b/.': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: 'src' }, { from: 'b' }] } });
    const said = read(d);
    assert.deepEqual([...said.unowned].sort(), ['b', 'src']);
    assert.deepEqual(said.unbounded.map((u) => u.glob).sort(), ['b/.', 'src/../lib/**']);
  });

  test('a `**/` may match nothing, so the slash it takes leaves no empty segment', () => {
    const d = repo({ 'devanity.rules.json': map({ 'a**//b': { tier: 'high-risk' }, 'src/a**/': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: 'a' }, { from: '.' }] } });
    const said = read(d);
    assert.deepEqual(said.unowned, [], 'a**//b matches a/b, under a');
    assert.deepEqual(said.unbounded, [], 'src/a**/ matches src/a, under the root');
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

  // What the fresh-context verifier broke (2026-12-09): each exits 0 with both outputs whole.
  test('a map of the wrong shape, or one that is no file, reads as unread in both outputs and never throws', () => {
    const rulesMod = createRequire(import.meta.url)(join(root, 'plugin', 'hooks', 'devanity-rules.js'));
    for (const bad of [{ version: 1, defaults: null }, { version: 1, paths: null }, { version: 1, commands: null }, { version: 1, autonomy: null }]) {
      assert.ok(rulesMod.parseRules(JSON.stringify(bad)).errors.length, JSON.stringify(bad));
      const d = repo({ 'devanity.rules.json': bad, 'balance.json': { boundaries: [{ from: 'src', only: [] }] } });
      const said = read(d);
      assert.equal(said.rules.state, 'unread', JSON.stringify(bad));
      assert.deepEqual([said.unowned, said.unbounded, said.restated], [[], [], []]);
      assert.match(run(d).out, /devanity\.rules\.json: unread/);
    }
    const dir = repo({ 'devanity.rules.json/x': '1', 'balance.json': { boundaries: [] } });
    assert.equal(read(dir).rules.state, 'unread');
    assert.ok(rulesMod.loadRules(dir).errors.length, 'the loader says so instead of throwing');
    const big = repo({ 'devanity.rules.json': `{"version":1,"paths":{},"x":"${'a'.repeat(5 * 1024 * 1024)}"}`, 'balance.json': { boundaries: [] } });
    assert.equal(read(big).rules.state, 'unread');
  });

  test('a pipe where a file should be is unread, never waited on', { skip: process.platform === 'win32' }, () => {
    for (const name of ['devanity.rules.json', 'balance.json']) {
      const other = name === 'balance.json' ? { 'devanity.rules.json': map({ 'src/**': {} }) } : { 'balance.json': { boundaries: [] } };
      const d = repo(other);
      assert.equal(spawnSync('mkfifo', [join(d, name)]).status, 0);
      const said = read(d);
      assert.equal(name === 'balance.json' ? said.balance.state : said.rules.state, 'unread', name);
    }
  });

  test('a glob or a place the comparison cannot follow is read by its literal start, never taken for covering everything', () => {
    const deep = Array(33).fill('a').join('/');
    const d = repo({
      'devanity.rules.json': map({ 'docs/**.md': { tier: 'high-risk' }, 'src/**/a/**/b/**/c/**/d/**/x.js': { tier: 'high-risk' }, 'src/auth/**': { tier: 'high-risk' }, 'li**': {} }),
      'balance.json': { boundaries: [{ from: 'src/cli', only: [] }, { from: 'tools', only: [] }, { from: deep, only: [] }, { from: 'lib', only: [] }, { from: 'docs/api', only: [] }] },
    });
    const said = read(d);
    assert.deepEqual(said.unowned, [deep, 'tools']);
    assert.deepEqual(said.unbounded.map((u) => u.glob), ['src/auth/**']);
  });

  test('a comparison too large or too slow to finish says so and names nothing', () => {
    const paths = {}; for (let i = 0; i < 700; i++) paths[`p${i}/**`] = { tier: 'high-risk' };
    const many = repo({ 'devanity.rules.json': map(paths), 'balance.json': { boundaries: Array.from({ length: 700 }, (_, i) => ({ from: `q${i}`, only: [] })) } });
    const said = read(many);
    assert.equal(said.compared, false);
    assert.deepEqual([said.unowned, said.unbounded], [[], []]);
    assert.match(run(many).out, /compared: nothing \(/);
    const slow = repo({ 'devanity.rules.json': map({ '*a*a*a*a*a*a*a*a*a*a*a*a*b': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: `${'a'.repeat(60)}c`, only: [] }] } });
    const t = Date.now();
    const r = read(slow);
    assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
    assert.deepEqual(r.unowned, []);   // the glob may match the place: it speaks of it
    assert.equal(run(repo({}), '--root').code, 1);
  });

  // The second verification (2026-12-09): each of these broke the first fix.
  test('a result larger than a pipe takes at once still arrives whole', () => {
    const d = repo({ 'devanity.rules.json': map({ 'src/**': { invariants: [`never imports ${'x'.repeat(400000)}`] } }), 'balance.json': { boundaries: [{ from: 'src', only: [] }] } });
    for (let i = 0; i < 3; i++) assert.equal(read(d).restated.length, 1);
    const many = repo({ 'devanity.rules.json': map({ 'zz/**': {} }), 'balance.json': { boundaries: Array.from({ length: 30000 }, (_, i) => ({ from: `place${i}`, only: [] })) } });
    assert.equal(read(many).unowned.length, 30000);
  });

  test('a glob with wildcards in many segments is compared in the time of its length, never of its combinations', () => {
    const d = repo({ 'devanity.rules.json': map({ [`${'*a*/'.repeat(20)}zz`]: { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: `${'aaaa/'.repeat(20)}b`, only: [] }] } });
    const t = Date.now();
    const said = read(d);
    assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms`);
    assert.equal(said.compared, true);
    assert.deepEqual(said.unowned, [`${'aaaa/'.repeat(20)}b`]);
    // the same reading still finds the one file a glob names
    const file = repo({ 'devanity.rules.json': map({ 'src/*a*/x?.js': {}, 'lib/**/deep/*.js': {} }), 'balance.json': { boundaries: [{ from: 'src/bab/x1.js', only: [] }, { from: 'src/bab/x12.js', only: [] }, { from: 'lib/deep/a.js', only: [] }, { from: 'lib/a/b/deep/a.js', only: [] }, { from: 'other/deep', only: [] }] } });
    assert.deepEqual(read(file).unowned, ['other/deep', 'src/bab/x12.js']);
  });

  test('a bracket or a brace in a glob is a character of its name, as the map reads it', () => {
    const d = repo({ 'devanity.rules.json': map({ 'src[1]/**.md': { tier: 'high-risk' }, '{a,b}/**.md': {} }), 'balance.json': { boundaries: [{ from: 'src', only: [] }, { from: 'tools', only: [] }, { from: 'src[1]', only: [] }] } });
    const said = read(d);
    assert.equal(said.balance.state, 'unread', 'a place holds plain characters only');
    const plain = repo({ 'devanity.rules.json': map({ 'src[1]/**.md': { tier: 'high-risk' }, '{a,b}/**.md': {} }), 'balance.json': { boundaries: [{ from: 'src', only: [] }, { from: 'tools', only: [] }] } });
    assert.deepEqual(read(plain).unowned, ['src', 'tools']);
    assert.deepEqual(read(plain).unbounded.map((u) => u.glob), ['src[1]/**.md']);
  });

  // The third verification (2026-12-09).
  test('a glob the comparison cannot follow is never read as covering: what it may name is said undetermined, never "none"', () => {
    const d = repo({ 'devanity.rules.json': map({ 'src/c*x/**.js': { tier: 'high-risk' }, '*z*z*z/**': { core: true } }), 'balance.json': { boundaries: [{ from: 'src/cli', only: [] }, { from: 'tools', only: [] }] } });
    const said = read(d);
    assert.deepEqual([said.unowned, said.unbounded], [[], []]);
    assert.deepEqual(said.undetermined, { places: ['src/cli', 'tools'], paths: ['src/c*x/**.js', '*z*z*z/**'] });
    const text = run(d).out;
    assert.match(text, /boundary not told by a glob that is not compared \(2\):\n  src\/cli\n  tools/);
    assert.match(text, /boundary with no path of the map: none for certain/);
    assert.doesNotMatch(text, /boundary with no path of the map: none\n/);
    // a literal start that rules the place out is still a "no"
    const apart = repo({ 'devanity.rules.json': map({ 'lib/**.js': { tier: 'high-risk' } }), 'balance.json': { boundaries: [{ from: 'src', only: [] }] } });
    const a = read(apart);
    assert.deepEqual([a.unowned, a.unbounded.map((u) => u.glob), a.undetermined], [['src'], ['lib/**.js'], { places: [], paths: [] }]);
  });

  test('the time is bounded inside one place too: many slow keys against one long place stop with nothing named', () => {
    const paths = {}; for (let i = 0; i < 60000; i++) paths[`*a*c/${i}`] = {};
    const d = repo({ 'devanity.rules.json': map(paths), 'balance.json': { boundaries: [{ from: 'a'.repeat(399), only: [] }] } });
    const t = Date.now();
    const said = read(d);
    assert.ok(Date.now() - t < 8000, `took ${Date.now() - t} ms`);
    assert.ok(said.compared === false || Date.now() - t < 5000, JSON.stringify(said).slice(0, 200));
  });

  test('a large valid map still loads for every hook: only this script declines to read one past its size', () => {
    const rulesMod = createRequire(import.meta.url)(join(root, 'plugin', 'hooks', 'devanity-rules.js'));
    const paths = {}; for (let i = 0; i < 60000; i++) paths[`some/long/directory/name/number${i}/and/more/of/the/path/to/make/it/big/**`] = { tier: 'high-risk' };
    const d = repo({ 'devanity.rules.json': map(paths), 'balance.json': { boundaries: [] } });
    const loaded = rulesMod.loadRules(d);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.rules.paths.length, 60000);
    assert.equal(read(d).rules.state, 'unread');
    assert.equal(run(d, '--root', '--json').code, 1, 'an option is never taken for the directory');
  });
});
