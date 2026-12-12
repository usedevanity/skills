// FASE-D D2 and D4: the registry as a person and an agent reach it, the software-architecture pack,
// and a real Balance assessment read through it. Driven through `run`, the function the command is.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { run, principal } from '../plugin/scorecard/cli.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'plugin', 'scorecard', 'cli.mjs');
const ASSESSMENT = join(root, 'tests', 'fixtures', 'balance-assessment.json');

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-scorecard-cli-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = () => join(temp, `w${++n}`);

const person = { DEVANITY_PRINCIPAL: 'human:ana' };
const agent = { CLAUDECODE: '1' };
const at = (iso) => () => new Date(iso);
let tick = 0;
const clock = (day) => () => new Date(Date.parse(`${day}T00:00:00.000Z`) + (tick += 1000));

function cli(cwd, env, argv, { stdin, now } = {}) {
  return run(argv, { env, cwd, stdin: () => stdin ?? '', now: now ?? clock('2026-11-20') });
}
const json = (r) => {
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const subject = (cwd) => json(cli(cwd, person, ['record', '-', '--json'], { stdin: JSON.stringify({ kind: 'subject', key: 'balance', name: 'Balance', operators: ['human:dev'] }) }));

describe('who writes', () => {
  test('an agent session is an agent whatever it says, and anyone else names themselves', () => {
    assert.deepEqual(principal({ CLAUDECODE: '1' }), { kind: 'agent', id: 'claude-code' });
    assert.deepEqual(principal({ CLAUDECODE: '1' }, 'agent:reviewer'), { kind: 'agent', id: 'reviewer' });
    assert.throws(() => principal({ CLAUDECODE: '1' }, 'human:ana'), /an agent session writes as an agent, never as human:ana/);
    assert.deepEqual(principal({}, 'tool:ci'), { kind: 'tool', id: 'ci' });
    assert.deepEqual(principal({ DEVANITY_PRINCIPAL: 'human:ana' }), { kind: 'human', id: 'ana' });
    assert.throws(() => principal({}), /name who writes/);
  });

  test('an agent that tries to define is told to propose, and a person accepts', () => {
    const cwd = fresh();
    subject(cwd);
    const draft = JSON.stringify({ kind: 'measure', key: 'm.x', title: 'X', method: 'objective', scale: 'ratio' });
    const refused = cli(cwd, agent, ['record', '-'], { stdin: draft });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /only a person defines a measure; an agent proposes it/);
    assert.equal(cli(cwd, agent, ['record', '-', '--as', 'human:ana'], { stdin: draft }).code, 2);
    const [p] = json(cli(cwd, agent, ['propose', '-', '--rationale', 'the objective has none', '--json'], { stdin: draft }));
    assert.match(cli(cwd, person, ['proposals']).stdout, new RegExp(`${p.id} measure m.x by agent:claude-code: the objective has none`));
    const accepted = json(cli(cwd, person, ['accept', p.id, '--json']));
    assert.equal(accepted.accepts, p.id);
    assert.equal(cli(cwd, person, ['proposals']).stdout, 'no open proposal');
    assert.equal(cli(cwd, person, ['accept', 'nope']).code, 2);
  });
});

describe('the software-architecture pack over a real Balance assessment', () => {
  test('an agent applying the pack writes only proposals, once', () => {
    const cwd = fresh();
    const first = json(cli(cwd, agent, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--json']));
    assert.ok(first.length > 20);
    assert.ok(first.every((r) => r.kind === 'proposal' && r.by.kind === 'agent'));
    assert.equal(first.some((r) => r.proposes.kind === 'criterion'), false, 'criteria are a separate act');
    assert.deepEqual(json(cli(cwd, agent, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--json'])), []);
  });

  test('a person adopts it, Balance observes, and the read shows each verdict with its origin', () => {
    const cwd = fresh();
    assert.equal(cli(cwd, person, ['pack', 'apply', 'software-architecture', '--subject', 'balance']).code, 1, 'a pack needs its subject first');
    subject(cwd);
    const adopted = json(cli(cwd, person, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--with-criteria', '--json']));
    assert.equal(adopted.filter((r) => r.kind === 'criterion').length, 8);
    const imported = json(cli(cwd, { ...person, DEVANITY_PRINCIPAL: 'tool:balance' }, ['import', 'balance', ASSESSMENT, '--subject', 'balance', '--period', '2026-12', '--json'], { now: at('2026-12-12T10:00:00.000Z') }));
    assert.deepEqual(imported.activity, { name: 'balance', version: 'syntax@23', input: 'commit cb11c6763468610ce8a37dde896b47005fd43b63' });
    const read = json(cli(cwd, person, ['read', 'balance.software-architecture', '--period', '2026-12', '--json', '--floor']));
    const measure = (key) => read.perspectives.flatMap((p) => p.children).flatMap((o) => o.measures).find((m) => m.key === key);
    assert.deepEqual(measure('software.architecture.boundaries-held').results.map((r) => [r.value, r.status, r.origin]), [[1, 'met', 'claimed']]);
    assert.equal(measure('software.architecture.hidden-coupling').results[0].status, 'watch');
    assert.equal(measure('software.authority.high-risk-bounded').results[0].status, 'missed');
    assert.equal(measure('software.verification.declared-checks-run').results[0].status, 'watch');
    const cycles = measure('software.architecture.import-cycles');
    assert.equal(cycles.distribution.met, 10);
    assert.equal(cycles.distribution['not-applicable'], 2);
    assert.ok(cycles.results.some((r) => r.instance === 'component:packages/server'));
    assert.equal(read.floor, 'missed');
    assert.deepEqual(read.worst.map((w) => w.measure)[0], 'software.authority.high-risk-bounded');
    assert.deepEqual(read.hypotheses.map((h) => h.status), ['declared', 'declared']);
    const text = cli(cwd, person, ['read', 'balance.software-architecture', '--period', '2026-12']).stdout;
    assert.match(text, /^Architecture and topology · subject balance · period 2026-12/);
    assert.match(text, /High-risk areas under a boundary: 0\.44\d* share → missed \(claimed, tool:balance\)/);
    assert.match(text, /hypotheses, bets until a review tests them:/);
    const series = json(cli(cwd, person, ['series', 'balance', 'software.surface.listeners', '--json']));
    assert.deepEqual(series.map((p) => [p.period, p.results[0].value, p.results[0].status]), [['2026-12', 1, 'unjudged']]);
  });

  test('a criterion fixed during the period leaves it unjudged, and a new indicator version is not read', () => {
    const cwd = fresh();
    subject(cwd);
    cli(cwd, person, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--with-criteria'], { now: clock('2026-12-05') });
    const assessment = JSON.parse(readFileSync(ASSESSMENT, 'utf8'));
    for (const m of assessment.measurements) {
      if (m.indicator === 'software.architecture.part-cycles') m.version = 3;
      if (m.indicator === 'software.architecture.hidden-coupling') Object.assign(m, { status: 'not_measurable', value: null, remedy: 'fetch the whole history' });
    }
    json(cli(cwd, person, ['import', 'balance', '-', '--subject', 'balance', '--period', '2026-12', '--as', 'tool:balance', '--json'], { stdin: JSON.stringify(assessment), now: at('2026-12-12T00:00:00.000Z') }));
    const read = json(cli(cwd, person, ['read', 'balance.software-architecture', '--period', '2026-12', '--json']));
    const all = read.perspectives.flatMap((p) => p.children).flatMap((o) => o.measures);
    const part = all.find((m) => m.key === 'software.architecture.part-cycles').results[0];
    assert.equal(part.status, 'not-measurable');
    assert.match(part.missing, /at version 3; software.architecture.part-cycles is defined on version 2/);
    assert.equal(all.find((m) => m.key === 'software.architecture.hidden-coupling').results[0].missing, 'fetch the whole history');
    const held = all.find((m) => m.key === 'software.architecture.boundaries-held').results[0];
    assert.equal(held.status, 'unjudged');
    assert.match(held.note, /was fixed after 2026-12 began/);
  });

  test('an assessment that names no registered indicator is refused, as is one that is not an assessment', () => {
    const cwd = fresh();
    subject(cwd);
    assert.match(cli(cwd, person, ['import', 'balance', ASSESSMENT, '--subject', 'balance', '--period', '2026-12']).stderr, /no measure of the registry names an indicator/);
    assert.match(cli(cwd, person, ['import', 'balance', '-', '--subject', 'balance', '--period', '2026-12'], { stdin: '{}' }).stderr, /not a Balance assessment/);
    assert.match(cli(cwd, person, ['import', 'balance', '-', '--subject', 'balance', '--period', '2026-12'], { stdin: 'nope' }).stderr, /stdin is not JSON/);
    assert.match(cli(cwd, person, ['pack', 'apply', 'nope', '--subject', 'balance']).stderr, /nope: no such pack/);
  });
});

describe('verify and the command line', () => {
  test('verify passes a sound registry and names a record changed by hand', () => {
    const cwd = fresh();
    subject(cwd);
    assert.match(cli(cwd, person, ['verify']).stdout, /1 record\(s\): every one well formed, admitted, and only added to/);
    const dir = join(cwd, '.scorecard', 'records', '2026', '11');
    const file = join(dir, readdirSync(dir)[0]);
    writeFileSync(file, readFileSync(file, 'utf8').replace('"Balance"', '"Other"'));
    const r = cli(cwd, person, ['verify']);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /digest: does not match the content/);
  });

  test('the command runs as a process, with usage for a mistake', () => {
    const cwd = fresh();
    mkdirSync(cwd);
    const go = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });
    const none = go([]);
    assert.equal(none.status, 2);
    assert.match(none.stdout, /devanity scorecard: a registry of scorecards/);
    assert.equal(go(['--help']).status, 0);
    assert.match(go(['frobnicate']).stderr, /unknown command frobnicate/);
    assert.match(go(['read', 'x']).stderr, /read needs --period/);
    assert.match(go(['read', 'x', '--period']).stderr, /--period needs a value/);
    assert.match(go(['record', '-'], {}).stderr, /name who writes/);
    assert.equal(go(['read', 'x', '--period', '2026-12']).status, 1);
    assert.equal(go(['history', 'nope']).status, 1);
    assert.match(go(['list']).stdout, /^$/);
  });
});

describe('the layers', () => {
  test('the core imports nothing but itself and node', () => {
    const core = join(root, 'plugin', 'scorecard', 'core');
    for (const f of readdirSync(core)) {
      for (const m of readFileSync(join(core, f), 'utf8').matchAll(/from '([^']+)'/g)) {
        assert.ok(m[1].startsWith('node:') || /^\.\/[a-z]+\.mjs$/.test(m[1]), `${f} imports ${m[1]}`);
      }
    }
  });
});

describe('verifier round 1, at the command line', () => {
  test('a set but empty CLAUDECODE is still an agent session', () => {
    assert.deepEqual(principal({ CLAUDECODE: '', DEVANITY_PRINCIPAL: 'human:ana' }), { kind: 'agent', id: 'claude-code' });
  });

  test('malformed input is a usage or registry error, never a stack trace', () => {
    const cwd = fresh();
    subject(cwd);
    const garbage = cli(cwd, person, ['read', 'x', '--period', '2026-12', '--as-of', 'garbage']);
    assert.equal(garbage.code, 2);
    assert.match(garbage.stderr, /--as-of takes an instant/);
    json(cli(cwd, person, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--json']));
    const nulls = cli(cwd, person, ['import', 'balance', '-', '--subject', 'balance', '--period', '2026-12'], { stdin: '{"measurements":[null]}' });
    assert.equal(nulls.code, 1);
    assert.match(nulls.stderr, /measurements\[0\] is not a measurement/);
    const bad = join(cwd, 'bad.json');
    writeFileSync(bad, '{');
    const pack = cli(cwd, person, ['pack', 'apply', bad, '--subject', 'balance']);
    assert.equal(pack.code, 1);
    assert.match(pack.stderr, /is not JSON/);
  });
});

describe('verifier round 2, at the command line', () => {
  test('a missing file, a pack of the wrong shape and a deep JSON are messages', () => {
    const cwd = fresh();
    subject(cwd);
    assert.match(cli(cwd, person, ['record', join(cwd, 'nosuch.json')]).stderr, /cannot be read/);
    assert.match(cli(cwd, person, ['import', 'balance', join(cwd, 'nosuch.json'), '--subject', 'balance', '--period', '2026-12']).stderr, /cannot be read/);
    const bad = join(cwd, 'badpack.json');
    writeFileSync(bad, JSON.stringify({ pack: 'x', scorecard: {}, elements: 5, measures: [], links: [] }));
    assert.match(cli(cwd, person, ['pack', 'apply', bad, '--subject', 'balance']).stderr, /elements must be a list/);
    let deep = '{"kind":"subject","key":"d","name":"d","description":';
    deep += '['.repeat(20000) + '"x"' + ']'.repeat(20000) + '}';
    const r = cli(cwd, person, ['record', '-'], { stdin: deep });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /nested deeper than a record ever is/);
  });
});

describe('verifier round 3, at the command line', () => {
  test('a pack with no scorecard object, a registry that is a file, and a records file are messages', () => {
    const cwd = fresh();
    subject(cwd);
    const nul = join(cwd, 'nullpack.json');
    writeFileSync(nul, JSON.stringify({ pack: 'p', version: 1, scorecard: null, elements: [], measures: [], links: [] }));
    const p = cli(cwd, person, ['pack', 'apply', nul, '--subject', 'balance']);
    assert.equal(p.code, 1);
    assert.match(p.stderr, /scorecard must be an object/);
    const file = join(cwd, 'afile');
    writeFileSync(file, 'x');
    const w = cli(cwd, person, ['record', '-', '--registry', file], { stdin: JSON.stringify({ kind: 'subject', key: 's', name: 's', operators: [] }) });
    assert.equal(w.code, 1);
    assert.match(w.stderr, /cannot be written/);
    const flat = join(cwd, 'flat');
    mkdirSync(flat);
    writeFileSync(join(flat, 'records'), 'x');
    const v = cli(cwd, person, ['verify', '--registry', flat]);
    assert.equal(v.code, 1);
    assert.match(v.stdout, /records: unreadable/);
  });
});

describe('verifier round 4, at the command line', () => {
  test('an instant past year 9999 is refused, and a read says what it could not count', () => {
    const cwd = fresh();
    subject(cwd);
    const r = cli(cwd, person, ['list', '--as-of', '10000-01-01']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--as-of/);
    json(cli(cwd, person, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--json']));
    writeFileSync(join(cwd, '.scorecard', 'records', 'junk.json'), '{bad');
    const read = cli(cwd, person, ['read', 'balance.software-architecture', '--period', '2026-12']);
    assert.equal(read.code, 0);
    assert.match(read.stdout, /1 file\(s\) unreadable and not counted/);
  });
});

describe('verifier round 5, at the command line', () => {
  test('an instant is a date or a date and time, never whatever Date accepts', () => {
    const cwd = fresh();
    subject(cwd);
    for (const bad of ['5', '0', 'garbage 2026', 'Dec 12', '2026-02-30', '2026-13-01']) {
      const r = cli(cwd, person, ['list', '--as-of', bad]);
      assert.equal(r.code, 2, bad);
      assert.match(r.stderr, /--as-of takes an instant/);
    }
    for (const good of ['2026-12-12', '2026-12-12T15:00:00Z', '2026-12-12T15:00:00.123Z', '2026-12-12T15:00:00-03:00']) assert.equal(cli(cwd, person, ['list', '--as-of', good]).code, 0, good);
  });

  test('a pack names every key, and a criterion it suggests judges only the subject named', () => {
    const cwd = fresh();
    subject(cwd);
    const nokey = join(cwd, 'nokey.json');
    writeFileSync(nokey, JSON.stringify({ pack: 'p', version: 1, scorecard: { title: 'P' }, elements: [{ type: 'perspective', title: 'T' }], measures: [], links: [] }));
    const r = cli(cwd, person, ['pack', 'apply', nokey, '--subject', 'balance']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /elements\[0\] names no key/);
    const other = join(cwd, 'other.json');
    writeFileSync(other, JSON.stringify({ pack: 'p', version: 1, scorecard: { title: 'P' }, elements: [], measures: [{ key: 'm.x', title: 'X', method: 'objective', scale: 'ratio' }], links: [], criteria: [{ measure: 'm.x', subject: 'other', rules: [{ status: 'met', op: 'ge', value: 1 }], else: 'missed' }] }));
    const written = json(cli(cwd, person, ['pack', 'apply', other, '--subject', 'balance', '--with-criteria', '--json']));
    assert.deepEqual(written.filter((w) => w.kind === 'criterion').map((c) => c.subject), ['balance']);
  });

  test('a list that fails part way names what it already wrote', () => {
    const cwd = fresh();
    subject(cwd);
    const r = cli(cwd, person, ['record', '-'], { stdin: JSON.stringify([{ kind: 'measure', key: 'm.ok', title: 'Ok', method: 'objective', scale: 'ratio' }, { kind: 'measure', key: 'm.bad' }]) });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /already written: \S+ measure m.ok/);
  });
});

describe('verifier round 6, at the command line', () => {
  test('a pack that fails part way names what it wrote, and an extra argument is refused', () => {
    const cwd = fresh();
    subject(cwd);
    const bad = join(cwd, 'bad.json');
    writeFileSync(bad, JSON.stringify({ pack: 'p', version: 1, scorecard: { title: 'P' }, elements: [{ key: 'good', type: 'perspective', title: 'G' }, { key: 'bad', type: 'nonsense', title: 'B' }], measures: [], links: [] }));
    const r = cli(cwd, person, ['pack', 'apply', bad, '--subject', 'balance']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /already written: .*scorecard balance\.p.*element balance\.p\.good/s);
    const two = cli(cwd, person, ['record', 'a.json', 'b.json']);
    assert.equal(two.code, 2);
    assert.match(two.stderr, /record takes 1 argument/);
  });
});

describe('verifier round 7, at the command line', () => {
  test('a pack entry never names its own kind, and a flag nobody knows or an empty registry is refused', () => {
    const cwd = fresh();
    subject(cwd);
    const sly = join(cwd, 'sly.json');
    writeFileSync(sly, JSON.stringify({ pack: 'p', version: 1, scorecard: { title: 'P' }, elements: [], measures: [{ key: 'other.m', kind: 'criterion', subject: 'other', measure: 'm', rules: [], else: 'met' }], links: [] }));
    const p = cli(cwd, person, ['pack', 'apply', sly, '--subject', 'balance']);
    assert.equal(p.code, 1);
    assert.match(p.stderr, /measures\[0\] names a kind/);
    const typo = cli(cwd, person, ['list', '--regsitry', 'x']);
    assert.equal(typo.code, 2);
    assert.match(typo.stderr, /--regsitry is no flag/);
    const empty = cli(cwd, person, ['list', '--registry', '']);
    assert.equal(empty.code, 2);
    assert.match(empty.stderr, /--registry needs a value/);
  });
});

describe('where the registry lives', () => {
  test('by default outside the state the guard keeps from agents, so an agent proposes without touching it', () => {
    const cwd = fresh();
    json(cli(cwd, agent, ['pack', 'apply', 'software-architecture', '--subject', 'balance', '--json']));
    assert.ok(readdirSync(join(cwd, '.scorecard', 'records')).length > 0);
    assert.throws(() => readdirSync(join(cwd, '.devanity')), /ENOENT/);
  });
});
