// FASE-D D2 and D4: the registry as a person and an agent reach it, the software-architecture pack,
// and a real Balance assessment read through it. Driven through `run`, the function the command is.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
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

describe('the Devanity ledger as a provider, and the agent-governance pack', () => {
  const { append } = createRequire(import.meta.url)(join(root, 'plugin', 'hooks', 'devanity-ledger.js'));
  const gitRepo = () => { const d = fresh(); mkdirSync(d, { recursive: true }); spawnSync('git', ['init', '-q'], { cwd: d }); return d; };
  const governed = () => {
    const cwd = gitRepo();
    cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'subject', key: 'agents', name: 'The agents that change this repository', operators: ['agent:claude-code'] }), now: clock('2026-10-01') });
    assert.equal(cli(cwd, person, ['pack', 'apply', 'agent-governance', '--subject', 'agents', '--with-criteria'], { now: clock('2026-10-01') }).code, 0);
    const write = (kind, ts, r) => append(cwd, kind, { ts, ...r });
    write('proofs', '2026-11-03T10:00:00.000Z', { contract: 'C-1', status: 'VERIFIED', files: 4, lines: 40, in_scope: 3, out_of_scope: 1 });
    write('proofs', '2026-11-12T10:00:00.000Z', { contract: 'C-2', status: 'VERIFIED' });
    write('proofs', '2026-11-20T10:00:00.000Z', { contract: 'C-3', status: 'NOT_VERIFIED: a probe failed' });
    write('proofs', '2026-11-21T10:00:00.000Z', { contract: 'C-3', status: 'VERIFIED' });
    write('proofs', '2026-12-02T10:00:00.000Z', { contract: 'C-4', status: 'NOT_VERIFIED: no check ran' });
    write('events', '2026-11-04T10:00:00.000Z', { kind: 'false_ready' });
    write('decisions', '2026-11-05T10:00:00.000Z', { id: 'G-1', status: 'pending' });
    return cwd;
  };
  const nodes = (es) => es.flatMap((e) => [e, ...nodes(e.children ?? [])]);
  const value = (read, key) => nodes(read.perspectives).flatMap((e) => e.measures ?? []).find((m) => m.key === key).results;

  test('import devanity reads the ledger over the period alone: each item keeps its origin, an empty quotient is not measurable, and the pack judges it', () => {
    const cwd = governed();
    const r = cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-11', '--json'], { now: at('2026-12-10T00:00:00.000Z') });
    assert.equal(r.code, 0, r.stderr);
    const o = json(r);
    assert.deepEqual(o.by, { kind: 'agent', id: 'claude-code' });
    assert.deepEqual(o.activity, { name: 'devanity-ledger', version: '1', input: '2026-11-01T00:00:00.000Z..2026-11-30T23:59:59.999Z' });
    const item = (m) => o.items.find((i) => i.measure === m);
    const { definition, ...share } = item('devanity.proofs.verified-share');
    assert.ok(definition, 'the registry names the version it was read under');
    assert.deepEqual(share, { measure: 'devanity.proofs.verified-share', value: 0.75, origin: 'claimed' }, 'a proof is the agent saying so: December is not November');
    assert.equal(item('devanity.proofs.false-ready').value, 1);
    assert.equal(item('devanity.decisions.pending').value, 1);
    assert.equal(item('devanity.scope.coverage').value, 0.75);
    assert.equal(item('devanity.attention.grants-repeated').value, 0);
    assert.match(item('devanity.attention.acts-per-change').missing, /no change was closed/);
    assert.match(item('devanity.judgment.recommendation-matched').missing, /no recommendation was scored/);
    const read = json(cli(cwd, person, ['read', 'agents.agent-governance', '--period', '2026-11', '--json']));
    assert.equal(value(read, 'devanity.proofs.false-ready')[0].status, 'missed');
    assert.equal(value(read, 'devanity.proofs.verified-share')[0].status, 'watch');
    assert.equal(value(read, 'devanity.attention.acts-per-change')[0].status, 'not-measurable');
  });

  test('a period the ledger no longer holds is not measurable, one not yet begun is refused, and outside git there is no ledger', () => {
    const cwd = governed();
    const old = json(cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-07', '--json'], { now: at('2026-12-10T00:00:00.000Z') }));
    assert.ok(old.items.length > 0 && old.items.every((i) => /read over 90 days/.test(i.missing)), JSON.stringify(old.items));
    assert.equal(old.items.find((i) => i.measure === 'devanity.proofs.verified-share').origin, 'claimed', 'a proof is a saying even when it cannot be read');
    const early = cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2027-01'], { now: at('2026-12-10T00:00:00.000Z') });
    assert.equal(early.code, 1);
    assert.match(early.stderr, /has not begun/);
    const bare = fresh();
    mkdirSync(bare, { recursive: true });
    cli(bare, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'measure', key: 'devanity.proofs.false-ready', title: 'False ready', method: 'objective', scale: 'ratio', source: 'devanity:proofs.false-ready@1' }) });
    assert.match(cli(bare, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-11']).stderr, /no ledger here/);
    assert.match(cli(cwd, agent, ['import', 'nosuch', '--subject', 'agents', '--period', '2026-11']).stderr, /import balance .* \| import devanity/);
  });

  test('a source naming no signal of the ledger, an inherited name included, is left alone', () => {
    const cwd = governed();
    for (const name of ['__proto__', 'constructor', 'toString', 'nosuch']) cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'measure', key: `x.${name.replace(/_/g, '')}`, title: 'X', method: 'objective', scale: 'ratio', source: `devanity:${name}@1` }), now: clock('2026-10-02') });
    const o = json(cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-11', '--json'], { now: at('2026-12-10T00:00:00.000Z') }));
    assert.equal(o.items.length, 7);
    assert.ok(o.items.every((i) => i.measure.startsWith('devanity.')));
  });

  test('a quotient is recorded exactly: rounding would move it across a bar', () => {
    const cwd = governed();
    for (let i = 0; i < 895; i++) append(cwd, 'proofs', { ts: new Date(Date.parse('2026-11-14T00:00:00.000Z') + i).toISOString(), contract: `V-${i}`, status: 'VERIFIED' });
    for (let i = 0; i < 100; i++) append(cwd, 'proofs', { ts: new Date(Date.parse('2026-11-15T00:00:00.000Z') + i).toISOString(), contract: `N-${i}`, status: 'NOT_VERIFIED: no' });
    const o = json(cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-11', '--json'], { now: at('2026-12-10T00:00:00.000Z') }));
    assert.equal(o.items.find((i) => i.measure === 'devanity.proofs.verified-share').value, 898 / 999);
  });

  test('a measure on another version of a ledger signal is recorded as not measurable', () => {
    const cwd = governed();
    cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'measure', key: 'devanity.proofs.false-ready', title: 'False ready', method: 'objective', scale: 'ratio', direction: 'down', source: 'devanity:proofs.false-ready@2' }), now: clock('2026-10-02') });
    const o = json(cli(cwd, agent, ['import', 'devanity', '--subject', 'agents', '--period', '2026-11', '--json'], { now: at('2026-12-10T00:00:00.000Z') }));
    assert.match(o.items.find((i) => i.measure === 'devanity.proofs.false-ready').missing, /version 1/);
  });
});

describe('signals: a series read as a process (XmR, natural process limits)', () => {
  const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
  const charted = (values, direction = 'up') => {
    const cwd = fresh();
    cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'subject', key: 'balance', name: 'Balance', operators: ['human:dev'] }), now: clock('2025-11-01') });
    cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'measure', key: 'm.share', title: 'A share', method: 'objective', scale: 'ratio', unit: 'share', direction }), now: clock('2025-12-01') });
    values.forEach((v, i) => cli(cwd, { DEVANITY_PRINCIPAL: 'tool:probe' }, ['record', '-'], { stdin: JSON.stringify({ kind: 'observation', subject: 'balance', period: months[i], activity: { name: 'probe' }, origin: 'extracted', items: [{ measure: 'm.share', value: v }] }), now: clock(`${months[i]}-15`) }));
    return cwd;
  };

  test('a point beyond the limits all the points give is a signal, read better or worse by the direction; fewer than six values give no limits', () => {
    const cwd = charted([0.5, 0.52, 0.48, 0.51, 0.49, 0.5, 0.9]);
    const [chart] = json(cli(cwd, person, ['signals', 'balance', 'm.share', '--json']));
    assert.equal(chart.values, 7);
    assert.ok(Math.abs(chart.center - 0.5571) < 1e-3 && Math.abs(chart.upper - 0.7878) < 1e-3, JSON.stringify(chart));
    assert.deepEqual(chart.signals, [{ period: '2026-07', value: 0.9, rule: 'beyond', side: 'above', reading: 'better' }]);
    assert.match(cli(cwd, person, ['signals', 'balance', 'm.share']).stdout, /2026-07: 0\.9 beyond the upper limit \(better\)/);
    const down = json(cli(charted([0.5, 0.52, 0.48, 0.51, 0.49, 0.5, 0.9], 'down'), person, ['signals', 'balance', 'm.share', '--json']));
    assert.equal(down[0].signals[0].reading, 'worse');
    const short = json(cli(charted([0.5, 0.6, 0.7, 0.8, 0.9]), person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual(short, [{ values: 5, signals: [], note: 'fewer than 6 values: no limits yet' }]);
  });

  test('eight values in a row on one side of the center are a signal, once, at the eighth', () => {
    const cwd = charted([6, 4, 6, 4, 4.7, 4.5, 4.7, 4.5, 4.7, 4.5, 4.7, 4.5]);
    const [chart] = json(cli(cwd, person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual(chart.signals, [{ period: '2026-11', value: 4.7, rule: 'run', side: 'below', reading: 'worse' }], 'the 4 in April opens the run below 4.73');
  });

  test('a run is a signal even when its eighth point is also beyond the limits: the two rules are read apart', () => {
    const cwd = charted([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);
    for (const [i, v] of [1, 1, 1, 5].entries()) cli(cwd, { DEVANITY_PRINCIPAL: 'tool:probe' }, ['record', '-'], { stdin: JSON.stringify({ kind: 'observation', subject: 'balance', period: `2027-0${i + 1}`, activity: { name: 'probe' }, origin: 'extracted', items: [{ measure: 'm.share', value: v }] }), now: clock(`2027-0${i + 1}-15`) });
    const [chart] = json(cli(cwd, person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual(chart.signals.filter((x) => x.period === '2027-04').map((x) => x.rule), ['beyond', 'run']);
  });

  test('a constant series is predictable: a mean that floating point misses by an ulp signals nothing', () => {
    for (const v of [0.1, 0.7]) {
      const [chart] = json(cli(charted(Array(10).fill(v)), person, ['signals', 'balance', 'm.share', '--json']));
      assert.deepEqual(chart.signals, [], `${v} ×10`);
    }
    const [huge] = json(cli(charted(Array(6).fill(1e308)), person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual([huge.center, huge.signals], [1e308, []], 'a sum past the largest double is no reason to signal');
    for (const n of [9, 11, 12]) {
      const [max] = json(cli(charted(Array(n).fill(Number.MAX_VALUE)), person, ['signals', 'balance', 'm.share', '--json']));
      assert.deepEqual([max.center, max.signals], [Number.MAX_VALUE, []], `MAX_VALUE ×${n}`);
    }
    const [tiny] = json(cli(charted([1e-10, 1e-10, 1e-10, 1e-10, 1e-10, 1e-10, 1e-10, 5e-10]), person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual(tiny.signals.map((x) => x.rule), ['beyond'], 'the tolerance is relative: a small series signals as a large one does');
    const [wide] = json(cli(charted([1e308, -1e308, 1e308, -1e308, 1e308, -1e308]), person, ['signals', 'balance', 'm.share', '--json']));
    assert.deepEqual(wide, { values: 6, signals: [], note: 'the values are too far apart to chart in double precision' });
  });

  test('the chart reports the limits it judged by, unrounded', () => {
    const [chart] = json(cli(charted([1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 4e-5]), person, ['signals', 'balance', 'm.share', '--json']));
    assert.equal(chart.center, [1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 4e-5].reduce((a, x) => a + x / 4e-5, 0) / 8 * 4e-5);
    assert.ok(chart.upper > 2e-5 && chart.signals.every((x) => x.value > chart.upper || x.value < chart.lower || x.rule === 'run'), JSON.stringify(chart));
  });

  test('a series and its chart name what they could not count, as read does', () => {
    const cwd = charted([0.51, 0.52, 0.53, 0.54, 0.55, 0.56, 0.9]);
    const july = readdirSync(join(cwd, '.scorecard', 'records', '2026', '07'))[0];
    writeFileSync(join(cwd, '.scorecard', 'records', '2026', '07', july), 'not json');
    for (const command of ['signals', 'series']) {
      const r = cli(cwd, person, [command, 'balance', 'm.share', '--json']);
      assert.equal(r.code, 0);
      assert.match(r.stderr, /1 file\(s\) unreadable and not counted/, command);
    }
  });

  test('signals reads only a numeric measure', () => {
    const cwd = fresh();
    subject(cwd);
    cli(cwd, person, ['record', '-'], { stdin: JSON.stringify({ kind: 'measure', key: 'm.level', title: 'A level', method: 'subjective', scale: 'ordinal', levels: ['low', 'high'] }) });
    assert.match(cli(cwd, person, ['signals', 'balance', 'm.level']).stderr, /m\.level is ordinal: a process chart reads a ratio or interval measure/);
  });
});
