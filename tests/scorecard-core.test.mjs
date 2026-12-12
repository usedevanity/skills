// FASE-D D1: the core of Devanity is a registry of scorecards. Each test is a scenario of
// docs/evolution/FASE-D.md §2 (S1–S8) or the report's T2, written as what a person or an agent sees.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  openRegistry, readScorecard, series, history, list, verify, load, loadAt, floor, period, validate, digestOf, RegistryError, ReadError, fold, pathOf,
} from '../plugin/scorecard/core/index.mjs';
import { observationsFromBalance } from '../plugin/scorecard/providers/balance.mjs';

const ana = { kind: 'human', id: 'ana' };
const bia = { kind: 'human', id: 'bia' };
const bot = { kind: 'agent', id: 'claude-code' };
const ci = { kind: 'tool', id: 'ci' };

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-scorecard-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const fresh = () => join(temp, `r${++n}`);
const day = (d, h = 12) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00.000Z`);

// A clinic's scorecard: one perspective, one objective, one measure.
function clinic(reg = openRegistry(fresh())) {
  reg.write({ kind: 'subject', key: 'clinic', name: 'The clinic', operators: ['human:bia'] }, ana, day('2026-01-01', 1));
  reg.write({ kind: 'scorecard', key: 'clinic.card', subject: 'clinic', title: 'Clinic 2026', cadence: 'month' }, ana, day('2026-01-01', 2));
  reg.write({ kind: 'element', key: 'p.patients', scorecard: 'clinic.card', type: 'perspective', title: 'Patients' }, ana, day('2026-01-01', 3));
  reg.write({ kind: 'element', key: 'o.wait', scorecard: 'clinic.card', type: 'objective', title: 'Patients wait little', parent: 'p.patients' }, ana, day('2026-01-01', 4));
  reg.write({ kind: 'measure', key: 'm.wait', title: 'Median wait', method: 'objective', scale: 'ratio', unit: 'min', direction: 'down' }, ana, day('2026-01-01', 5));
  reg.write({ kind: 'link', key: 'l.wait', type: 'measures', from: 'm.wait', to: 'o.wait' }, ana, day('2026-01-01', 6));
  return reg;
}
const waitCriterion = (reg, by = ana, when = day('2026-01-01', 7), bar = 30) => reg.write({
  kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait',
  rules: [{ status: 'met', op: 'le', value: bar }, { status: 'watch', op: 'le', value: bar * 1.5 }], else: 'missed',
}, by, when);
const observe = (reg, periodText, value, when, by = ci, extra = {}) => reg.write({
  kind: 'observation', subject: 'clinic', period: periodText, activity: { name: 'queue-export', version: '1' }, origin: 'extracted',
  items: [{ measure: 'm.wait', ...(value === null ? { missing: 'the queue system keeps no arrival time' } : { value }) }], ...extra,
}, by, when);
const statusOf = (reg, periodText, asOf) => readScorecard(reg.state(asOf), 'clinic.card', { period: periodText }).perspectives[0].children[0].measures[0].results[0];

describe('S1: whoever is measured never sets the bar', () => {
  test('an agent cannot define; it proposes, and the proposal waits for a person', () => {
    const reg = clinic();
    assert.throws(() => waitCriterion(reg, bot), (e) => e instanceof RegistryError && /only a person defines a criterion; an agent proposes it/.test(e.message));
    const p = reg.write({ kind: 'proposal', proposes: { kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 90 }], else: 'missed' }, rationale: 'a bar I can meet' }, bot, day('2026-01-02'));
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.deepEqual(read.proposals.map((x) => x.id), [p.id]);
    const accepted = reg.write({ kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 30 }], else: 'missed', accepts: p.id }, ana, day('2026-01-03'));
    assert.equal(accepted.supersedes, null);
    assert.deepEqual(readScorecard(reg.state(), 'clinic.card', { period: '2026-02' }).proposals, []);
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 31 }], else: 'missed', accepts: p.id }, ana, day('2026-01-04')), /already accepted/);
  });

  test('a person who operates the subject cannot fix its criterion either', () => {
    const reg = clinic();
    assert.throws(() => waitCriterion(reg, bia), /human:bia operates clinic, and whoever is measured never sets the bar/);
    assert.doesNotThrow(() => waitCriterion(reg, ana));
  });

  test('an agent observes, never attests, never judges, never reviews', () => {
    const reg = clinic();
    assert.doesNotThrow(() => observe(reg, '2026-02', 20, day('2026-03-01'), bot, { origin: 'claimed' }));
    assert.throws(() => observe(reg, '2026-02', 20, day('2026-03-02'), bot, { origin: 'attested' }), /an agent never attests/);
    assert.throws(() => reg.write({ kind: 'judgment', subject: 'clinic', measure: 'm.wait', period: '2026-02', status: 'met', reason: 'looks fine' }, bot, day('2026-03-03')), /only a person judges/);
    assert.throws(() => reg.write({ kind: 'review', scorecard: 'clinic.card', held: '2026-03-03', periods: ['2026-02'], decisions: [] }, bot, day('2026-03-03')), /only people hold a review/);
  });

  test('a record written by hand around the writer is never counted', () => {
    const reg = clinic();
    const forged = { schema: 'devanity.scorecard/1', kind: 'criterion', key: 'c.wait', supersedes: null, subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 999 }], else: 'met', at: '2026-01-05T00:00:00.000Z', by: bot };
    forged.id = '20260105T000000000Z-0badf00d';
    forged.digest = digestOf(forged);
    const path = join(reg.dir, 'records', '2026', '01', `${forged.id}.json`);
    writeFileSync(path, JSON.stringify(forged));
    observe(reg, '2026-02', 500, day('2026-03-01'));
    const s = reg.state();
    assert.equal(readScorecard(s, 'clinic.card', { period: '2026-02' }).perspectives[0].children[0].measures[0].results[0].status, 'unjudged');
    assert.deepEqual(verify(reg.load().records).map((p) => p.split(':')[0]), [forged.id]);
    assert.match(verify(reg.load().records)[0], /only a person defines a criterion/);
  });
});

describe('S2 and T2: the past does not change in silence', () => {
  test('renaming an objective and changing a criterion leave every past period as it read', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-02', 40, day('2026-03-01'));
    const then = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.equal(then.perspectives[0].children[0].measures[0].results[0].status, 'watch');
    const asOf = '2026-03-01T23:59:59.999Z';
    reg.write({ kind: 'element', key: 'o.wait', scorecard: 'clinic.card', type: 'objective', title: 'Nobody waits', parent: 'p.patients' }, ana, day('2026-03-10'));
    waitCriterion(reg, ana, day('2026-03-10', 13), 60);
    const now = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.equal(now.perspectives[0].children[0].measures[0].results[0].status, 'watch', 'February keeps the bar fixed before February began');
    assert.equal(now.perspectives[0].children[0].title, 'Nobody waits');
    const asItWas = readScorecard(reg.state(asOf), 'clinic.card', { period: '2026-02' });
    assert.deepEqual(asItWas, { ...then, asOf });
    observe(reg, '2026-04', 40, day('2026-05-01'));
    assert.equal(statusOf(reg, '2026-04').status, 'met', 'April is judged by the bar fixed in March');
    assert.equal(history(reg.state(), 'c.wait').versions.length, 2);
  });

  test('a version names the one it supersedes, and a stale one is refused', () => {
    const reg = clinic();
    const first = waitCriterion(reg);
    waitCriterion(reg, ana, day('2026-01-08'), 25);
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.wait', supersedes: first.id, subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 1 }], else: 'missed' }, ana, day('2026-01-09')), /supersedes must name .* the version of c.wait in force/);
    assert.throws(() => reg.write({ kind: 'measure', key: 'c.wait', title: 'x', method: 'objective', scale: 'ratio' }, ana, day('2026-01-09')), /key c.wait names a criterion/);
  });

  test('a retired key stays retired and is never reused', () => {
    const reg = clinic();
    reg.write({ kind: 'link', key: 'l.wait', type: 'measures', from: 'm.wait', to: 'o.wait', retired: true }, ana, day('2026-01-09'));
    assert.throws(() => reg.write({ kind: 'link', key: 'l.wait', type: 'measures', from: 'm.wait', to: 'o.wait' }, ana, day('2026-01-10')), /retired, and a key is never reused/);
    assert.equal(readScorecard(reg.state(), 'clinic.card', { period: '2026-02' }).perspectives[0].children[0].measures, undefined);
  });
});

describe('S3: a bar fixed during a period never judges it', () => {
  test('the period stays unjudged and says why; the next one is judged', () => {
    const reg = clinic();
    waitCriterion(reg, ana, day('2026-03-15'));
    observe(reg, '2026-03', 10, day('2026-03-20'));
    const march = statusOf(reg, '2026-03');
    assert.equal(march.status, 'unjudged');
    assert.match(march.note, /was fixed after 2026-03 began, so it judges only the periods after it/);
    observe(reg, '2026-04', 10, day('2026-05-01'));
    assert.equal(statusOf(reg, '2026-04').status, 'met');
  });

  test('a record never lands in the past of the registry', () => {
    const reg = clinic();
    assert.throws(() => waitCriterion(reg, ana, day('2025-12-01')), /a record never lands in the past/);
  });
});

describe('S4: the default view is a distribution, worst first', () => {
  test('one missed among met is in plain sight, and only the floor gives one verdict', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.falls', title: 'Falls per 1000 days', method: 'objective', scale: 'ratio', direction: 'down' }, ana, day('2026-01-01', 8));
    reg.write({ kind: 'link', key: 'l.falls', type: 'measures', from: 'm.falls', to: 'o.wait' }, ana, day('2026-01-01', 9));
    reg.write({ kind: 'criterion', key: 'c.falls', subject: 'clinic', measure: 'm.falls', rules: [{ status: 'met', op: 'lt', value: 1 }], else: 'missed' }, ana, day('2026-01-01', 10));
    waitCriterion(reg, ana, day('2026-01-01', 11));
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-02', activity: { name: 'wards' }, origin: 'extracted', items: [
      { measure: 'm.falls', instance: 'ward-a', value: 0.2 }, { measure: 'm.falls', instance: 'ward-b', value: 0.4 }, { measure: 'm.falls', instance: 'ward-c', value: 3 },
      { measure: 'm.wait', value: 10 },
    ] }, ci, day('2026-03-01'));
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.equal(read.distribution.met, 3);
    assert.equal(read.distribution.missed, 1);
    assert.deepEqual(read.worst.map((w) => [w.measure, w.instance, w.status]), [['m.falls', 'ward-c', 'missed']]);
    assert.equal('score' in read, false);
    assert.equal(floor(read.distribution), 'missed');
  });

  test('a person judges beside the rule, never over it', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-02', 100, day('2026-03-01'));
    reg.write({ kind: 'judgment', subject: 'clinic', measure: 'm.wait', period: '2026-02', status: 'watch', reason: 'the strike week skews the median' }, ana, day('2026-03-02'));
    const r = statusOf(reg, '2026-02');
    assert.equal(r.status, 'watch');
    assert.equal(r.source, 'judgment');
    assert.equal(r.rule, 'missed');
  });
});

describe('S5: what cannot be measured is never a failure', () => {
  test('a missing observation names what is missing; an absent one says so', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-02', null, day('2026-03-01'));
    const r = statusOf(reg, '2026-02');
    assert.equal(r.status, 'not-measurable');
    assert.equal(r.missing, 'the queue system keeps no arrival time');
    assert.equal(statusOf(reg, '2026-05').status, 'absent');
    assert.equal(floor(readScorecard(reg.state(), 'clinic.card', { period: '2026-02' }).distribution), 'unjudged');
  });
});

describe('S6 and S7: concurrent writers and an append-only history', () => {
  const git = (cwd, ...a) => {
    const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout;
  };
  const commit = (cwd, m) => { git(cwd, 'add', '-A'); git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', m); };

  test('two branches that version the same key merge cleanly and verify names the fork', () => {
    const repo = fresh();
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const dir = join(repo, '.devanity', 'registry');
    const reg = clinic(openRegistry(dir));
    waitCriterion(reg);
    commit(repo, 'base');
    git(repo, 'checkout', '-qb', 'one');
    waitCriterion(reg, ana, day('2026-02-01'), 20);
    commit(repo, 'one');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'checkout', '-qb', 'two');
    waitCriterion(reg, ana, day('2026-02-02'), 40);
    commit(repo, 'two');
    git(repo, '-c', 'user.email=a@b', '-c', 'user.name=a', 'merge', '-q', '--no-edit', 'one');
    const problems = verify(load(dir).records, { base: loadAt(dir, 'main').records });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /not admitted: supersedes must name .* the version of c.wait in force/);
  });

  test('a record changed or removed after the base, or written into its past, is refused', () => {
    const repo = fresh();
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    const dir = join(repo, 'reg');
    const reg = clinic(openRegistry(dir));
    const c = waitCriterion(reg);
    commit(repo, 'base');
    assert.deepEqual(verify(load(dir).records, { base: loadAt(dir, 'main').records }), []);
    const path = join(dir, 'records', '2026', '01', `${c.id}.json`);
    const changed = JSON.parse(readFileSync(path, 'utf8'));
    changed.rules[0].value = 300;
    writeFileSync(path, JSON.stringify(changed));
    assert.match(verify(load(dir).records, { base: loadAt(dir, 'main').records }).join('\n'), /digest: does not match the content/);
    assert.match(verify(load(dir).records, { base: loadAt(dir, 'main').records }).join('\n'), /changed after it was written/);
    rmSync(path);
    assert.match(verify(load(dir).records, { base: loadAt(dir, 'main').records }).join('\n'), /removed, and a registry only grows/);
    assert.throws(() => loadAt(dir, 'nope'), /nope is not a commit/);
  });

  test('a file that is not a record where it lives is named', () => {
    const dir = fresh();
    const reg = clinic(openRegistry(dir));
    const anyRecord = reg.load().records[0];
    writeFileSync(join(dir, 'records', '2026', '01', 'stray.json'), JSON.stringify(anyRecord));
    writeFileSync(join(dir, 'records', '2026', '01', 'broken.json'), '{');
    const { problems } = load(dir);
    assert.equal(problems.length, 2);
    assert.match(problems.join('\n'), /broken.json: not JSON/);
    assert.match(problems.join('\n'), /stray.json: a record lives at/);
  });
});

describe('S8: nothing individual fits in a value', () => {
  test('a value is a number, a boolean or a declared level; a structure is refused', () => {
    const reg = clinic();
    assert.throws(() => observe(reg, '2026-02', { patient: 'x', wait: 10 }, day('2026-03-01')), /must be a number, a boolean or a short string/);
    assert.throws(() => observe(reg, '2026-02', 'ten minutes', day('2026-03-01')), /m.wait takes a number/);
    waitCriterion(reg);
    reg.write({ kind: 'measure', key: 'm.triage', title: 'Triage protocol', method: 'subjective', scale: 'ordinal', levels: ['absent', 'partial', 'full'] }, ana, day('2026-01-02'));
    reg.write({ kind: 'link', key: 'l.triage', type: 'measures', from: 'm.triage', to: 'o.wait' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'criterion', key: 'c.triage', subject: 'clinic', measure: 'm.triage', rules: [{ status: 'met', op: 'ge', value: 'full' }, { status: 'watch', op: 'eq', value: 'partial' }], else: 'missed' }, ana, day('2026-01-02', 14));
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.triage2', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 1 }], else: 'missed' }, ana, day('2026-01-02', 15)), /criterion c.wait|already judges/);
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-02', activity: { name: 'audit' }, origin: 'judged', items: [{ measure: 'm.triage', value: 'partial' }] }, ana, day('2026-03-01'));
    assert.throws(() => reg.write({ kind: 'observation', subject: 'clinic', period: '2026-02', activity: { name: 'audit' }, origin: 'judged', items: [{ measure: 'm.triage', value: 'none' }] }, ana, day('2026-03-02')), /takes one of its levels/);
    const triage = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' }).perspectives[0].children[0].measures.find((m) => m.key === 'm.triage');
    assert.equal(triage.results[0].status, 'watch');
  });
});

describe('the record grammar', () => {
  test('periods name half-open UTC intervals and nothing else', () => {
    assert.equal(period('2026-Q4').start.toISOString(), '2026-10-01T00:00:00.000Z');
    assert.equal(period('2026-W01').start.toISOString(), '2025-12-29T00:00:00.000Z');
    assert.equal(period('2027-W53'), null);
    assert.equal(period('2026-W53').end.toISOString(), '2027-01-04T00:00:00.000Z');
    assert.equal(period('2026-W00'), null);
    assert.equal(period('2026-02-29'), null);
    assert.equal(period('2026-13'), null);
    assert.equal(period('2026').end.toISOString(), '2027-01-01T00:00:00.000Z');
    assert.equal(period('2026-12-31').end.toISOString(), '2027-01-01T00:00:00.000Z');
    assert.equal(period('soon'), null);
  });

  test('a malformed draft is refused with every reason, in its own terms', () => {
    const reg = clinic();
    const e = (() => { try { reg.write({ kind: 'measure', key: 'Bad Key', method: 'guess', scale: 'ordinal', extra: 1 }, ana, day('2026-02-01')); } catch (x) { return x; } })();
    assert.ok(e instanceof RegistryError);
    for (const why of ['key: must be a key', 'title: is required', 'method: must be one of', 'levels: is required for an ordinal scale', 'extra: is not a field']) assert.match(e.message, new RegExp(why));
    assert.throws(() => reg.write({ kind: 'subject', key: 'x', name: 'x', id: 'mine' }, ana, day('2026-02-01')), /written by the registry/);
    assert.throws(() => reg.write({ kind: 'subject', key: 'x', name: 'x' }, { kind: 'robot', id: 'r' }, day('2026-02-01')), /by: must be a principal/);
    assert.throws(() => reg.write({ kind: 'link', key: 'l.h', type: 'hypothesis', from: 'm.wait', to: 'o.wait', sign: '+', rationale: 'x', status: 'supported' }, ana, day('2026-02-01')), /status: must be one of declared/);
    assert.throws(() => reg.write({ kind: 'link', key: 'l.bad', type: 'measures', from: 'o.wait', to: 'm.wait' }, ana, day('2026-02-01')), /a measures link runs from a measure to an objective/);
    assert.deepEqual(validate([]), ['the record must be an object']);
    assert.match(validate({ schema: 'x', kind: 'nope' }).join(), /kind: must be one of/);
  });

  test('an element keeps to its scorecard and a tree never loops', () => {
    const reg = clinic();
    reg.write({ kind: 'subject', key: 'other', name: 'Other' }, ana, day('2026-02-01'));
    reg.write({ kind: 'scorecard', key: 'other.card', subject: 'other', title: 'Other' }, ana, day('2026-02-01', 13));
    assert.throws(() => reg.write({ kind: 'element', key: 'o.x', scorecard: 'other.card', type: 'objective', title: 'x', parent: 'p.patients' }, ana, day('2026-02-02')), /parent p.patients is not a live element of other.card/);
    assert.throws(() => reg.write({ kind: 'element', key: 'p.patients', scorecard: 'clinic.card', type: 'perspective', title: 'Patients', parent: 'o.wait' }, ana, day('2026-02-02')), /its own ancestor/);
    assert.throws(() => reg.write({ kind: 'subject', key: 'clinic', name: 'The clinic', parent: 'clinic' }, ana, day('2026-02-02')), /its own ancestor/);
  });
});

describe('hypotheses move only in a review', () => {
  test('a declared arrow is read as declared until a review supports or refutes it', () => {
    const reg = clinic();
    reg.write({ kind: 'element', key: 'o.staff', scorecard: 'clinic.card', type: 'objective', title: 'Staff is enough', parent: 'p.patients' }, ana, day('2026-01-02'));
    reg.write({ kind: 'element', key: 'i.hire', scorecard: 'clinic.card', type: 'initiative', title: 'Hire two nurses', owner: 'bia' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'link', key: 'l.hire', type: 'supports', from: 'i.hire', to: 'o.staff' }, ana, day('2026-01-02', 14));
    reg.write({ kind: 'link', key: 'h.staff-wait', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '+', lag: 'quarter', rationale: 'more staff, shorter waits' }, ana, day('2026-01-02', 15));
    let read = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.deepEqual(read.hypotheses.map((h) => [h.key, h.status]), [['h.staff-wait', 'declared']]);
    assert.deepEqual(read.perspectives[0].children.find((c) => c.key === 'o.staff').initiatives, [{ key: 'i.hire', title: 'Hire two nurses', owner: 'bia' }]);
    const p = reg.write({ kind: 'proposal', proposes: { kind: 'measure', key: 'm.staff', title: 'Nurses per shift', method: 'objective', scale: 'ratio' }, rationale: 'the objective has no measure' }, bot, day('2026-04-01'));
    reg.write({ kind: 'review', scorecard: 'clinic.card', held: '2026-04-02', periods: ['2026-Q1'], participants: ['ana', 'bia'],
      hypotheses: [{ link: 'h.staff-wait', status: 'refuted', evidence: 'waits rose while staff grew, Q1' }],
      decisions: [{ action: 'decline', text: 'staff is counted elsewhere', refs: [p.id] }, { action: 'reaffirm', text: 'keep the wait bar', refs: ['c.wait'] }] }, ana, day('2026-04-02'));
    read = readScorecard(reg.state(), 'clinic.card', { period: '2026-02' });
    assert.deepEqual(read.hypotheses.map((h) => [h.key, h.status, h.evidence]), [['h.staff-wait', 'refuted', 'waits rose while staff grew, Q1']]);
    assert.deepEqual(read.proposals, []);
    assert.equal(readScorecard(reg.state('2026-04-01T23:00:00.000Z'), 'clinic.card', { period: '2026-02' }).hypotheses[0].status, 'declared');
    assert.throws(() => reg.write({ kind: 'review', scorecard: 'clinic.card', held: '2026-04-03', periods: ['2026-Q1'], hypotheses: [{ link: 'l.hire', status: 'supported', evidence: 'x' }], decisions: [] }, ana, day('2026-04-03')), /not a live hypothesis/);
  });
});

describe('reading', () => {
  test('a series runs oldest first, and lists filter by what records name', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-03', 20, day('2026-04-01'));
    observe(reg, '2026-02', 50, day('2026-04-02'));
    assert.deepEqual(series(reg.state(), 'clinic', 'm.wait').map((p) => [p.period, p.results[0].status]), [['2026-02', 'missed'], ['2026-03', 'met']]);
    assert.equal(list(reg.state(), { kind: 'observation', measure: 'm.wait' }).length, 2);
    assert.equal(list(reg.state(), { scorecard: 'clinic.card' }).length, 3);
    assert.throws(() => readScorecard(reg.state(), 'nope', { period: '2026-02' }), ReadError);
    assert.throws(() => readScorecard(reg.state(), 'clinic.card', { period: 'Feb' }), /is not a period/);
    assert.throws(() => series(reg.state(), 'clinic', 'nope'), ReadError);
    assert.throws(() => history(reg.state(), 'nope'), ReadError);
  });

  test('an empty registry reads as empty', () => {
    const s = openRegistry(fresh()).state();
    assert.equal(s.defs.size, 0);
    assert.equal(fold([]).rejected.length, 0);
  });
});

// Verifier round 1 of FASE-D (FAILED, 7 probes, 1 survived): each finding as the scenario it broke.
describe('verifier round 1', () => {
  test('an operator can neither retire the criterion that judges them nor re-version its measure', () => {
    const reg = clinic();
    waitCriterion(reg);
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 30 }], else: 'missed', retired: true }, bia, day('2026-02-01')), /human:bia operates clinic/);
    assert.throws(() => reg.write({ kind: 'measure', key: 'm.wait', title: 'Median wait', method: 'objective', scale: 'ratio', direction: 'up' }, bia, day('2026-02-01')), /human:bia operates clinic, which criterion c.wait judges by m.wait/);
    assert.doesNotThrow(() => reg.write({ kind: 'measure', key: 'm.wait', title: 'Median wait (min)', method: 'objective', scale: 'ratio', direction: 'down' }, ana, day('2026-02-01')));
  });

  test('a period is read by the measure in force before it began, and a level the measure lost judges nothing', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.level', title: 'Level', method: 'subjective', scale: 'ordinal', levels: ['low', 'mid', 'high'] }, ana, day('2026-01-02'));
    reg.write({ kind: 'link', key: 'l.level', type: 'measures', from: 'm.level', to: 'o.wait' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'criterion', key: 'c.level', subject: 'clinic', measure: 'm.level', rules: [{ status: 'missed', op: 'lt', value: 'mid' }], else: 'met' }, ana, day('2026-01-02', 14));
    const level = (p) => readScorecard(reg.state(), 'clinic.card', { period: p }).perspectives[0].children[0].measures.find((m) => m.key === 'm.level').results[0];
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-02', activity: { name: 'audit' }, origin: 'judged', items: [{ measure: 'm.level', value: 'low' }] }, ana, day('2026-02-10'));
    assert.equal(level('2026-02').status, 'missed');
    reg.write({ kind: 'measure', key: 'm.level', title: 'Level', method: 'subjective', scale: 'ordinal', levels: ['high', 'mid', 'low'] }, ana, day('2026-02-11'));
    assert.equal(level('2026-02').status, 'missed', 'February keeps the measure it began with');
    reg.write({ kind: 'measure', key: 'm.level', title: 'Level', method: 'subjective', scale: 'ordinal', levels: ['low', 'high'] }, ana, day('2026-02-12'));
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-03', activity: { name: 'audit' }, origin: 'judged', items: [{ measure: 'm.level', value: 'low' }] }, ana, day('2026-03-10'));
    const march = level('2026-03');
    assert.equal(march.status, 'unjudged');
    assert.match(march.note, /names mid, which m.level no longer has/);
  });

  test('a file that holds no record object is named, never thrown', () => {
    const dir = fresh();
    clinic(openRegistry(dir));
    for (const [name, text] of [['20260101T000000000Z-deadbeef.json', 'null'], ['20260101T000000000Z-deadbee0.json', '[1]'], ['20260101T000000000Z-deadbee1.json', '"x"']]) writeFileSync(join(dir, 'records', '2026', '01', name), text);
    const { problems } = load(dir);
    assert.equal(problems.length, 3);
    assert.match(problems.join('\n'), /not a record/);
    assert.doesNotThrow(() => openRegistry(dir).state());
  });

  test('a read says until when the past is settled, since a later merge may still add to the time after it', () => {
    const reg = clinic();
    const read = readScorecard(reg.state('2026-06-01T00:00:00.000Z'), 'clinic.card', { period: '2026-02' });
    assert.equal(read.settled, '2026-01-01T06:00:00.000Z');
  });

  test('a year is the year written, however small', () => {
    assert.equal(period('0050').start.toISOString(), '0050-01-01T00:00:00.000Z');
    assert.equal(period('0050-06').start.toISOString(), '0050-06-01T00:00:00.000Z');
  });
});

// Verifier round 2 (FAILED, 7 probes, 1 survived).
describe('verifier round 2', () => {
  test('a key names one thing: a criterion keeps its subject and measure, an element its scorecard', () => {
    const reg = clinic();
    waitCriterion(reg);
    reg.write({ kind: 'subject', key: 'other', name: 'Other' }, ana, day('2026-01-01', 8));
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.wait', subject: 'other', measure: 'm.wait', rules: [{ status: 'met', op: 'ge', value: -1e9 }], else: 'met' }, bia, day('2026-02-01')), /c.wait judges m.wait for clinic, and a key names one thing/);
    reg.write({ kind: 'scorecard', key: 'other.card', subject: 'other', title: 'Other' }, ana, day('2026-02-01', 13));
    assert.throws(() => reg.write({ kind: 'element', key: 'o.wait', scorecard: 'other.card', type: 'objective', title: 'x' }, ana, day('2026-02-02')), /o.wait belongs to clinic.card, and a key names one thing/);
  });

  test('an operator never versions the subject they operate, nor anything beneath a subject whose parent they operate', () => {
    const reg = clinic();
    assert.throws(() => reg.write({ kind: 'subject', key: 'clinic', name: 'The clinic', operators: [] }, bia, day('2026-02-01')), /human:bia operates clinic/);
    reg.write({ kind: 'subject', key: 'clinic.ward', name: 'A ward', parent: 'clinic' }, ana, day('2026-02-01', 13));
    reg.write({ kind: 'measure', key: 'm.beds', title: 'Beds', method: 'objective', scale: 'ratio' }, ana, day('2026-02-01', 14));
    assert.throws(() => reg.write({ kind: 'criterion', key: 'c.beds', subject: 'clinic.ward', measure: 'm.beds', rules: [{ status: 'met', op: 'ge', value: 1 }], else: 'missed' }, bia, day('2026-02-02')), /human:bia operates clinic.ward/);
  });

  test('a value observed under a measure that changed meaning since its period began is not judged', () => {
    const reg = clinic();
    waitCriterion(reg);
    reg.write({ kind: 'measure', key: 'm.wait', title: 'Mean wait', method: 'objective', scale: 'ratio', unit: 'h', direction: 'down' }, ana, day('2026-02-10'));
    observe(reg, '2026-02', 1, day('2026-02-11'));
    const r = statusOf(reg, '2026-02');
    assert.equal(r.status, 'unjudged');
    assert.match(r.note, /observed under a version of m.wait that changed its meaning after 2026-02 began/);
    observe(reg, '2026-03', 0.2, day('2026-03-11'));
    assert.match(statusOf(reg, '2026-03').note, /criterion .* was fixed for m.wait before it changed its meaning/, 'a bar in minutes never reads hours');
    reg.write({ kind: 'criterion', key: 'c.wait', subject: 'clinic', measure: 'm.wait', rules: [{ status: 'met', op: 'le', value: 0.5 }], else: 'missed' }, ana, day('2026-03-20'));
    reg.write({ kind: 'measure', key: 'm.wait', title: 'Mean wait in hours', method: 'objective', scale: 'ratio', unit: 'h', direction: 'down' }, ana, day('2026-03-21'));
    observe(reg, '2026-04', 0.2, day('2026-04-11'));
    assert.equal(statusOf(reg, '2026-04').status, 'met', 'a new title is no new meaning');
  });

  test('verify refuses a new record dated at the base last instant, not only before it', () => {
    const base = clinic().load().records;
    const last = base.at(-1);
    const twin = { ...last, id: `${last.id.slice(0, 19)}-ffffffff`, key: 'l.twin' };
    twin.digest = digestOf(twin);
    assert.match(verify([...base, twin], { base }).join('\n'), /l.twin|ffffffff: written at .* not after the base's last record/);
  });

  test('a record nested past any depth a record needs is refused, and an unreadable file is named', () => {
    let deep = 'x';
    for (let i = 0; i < 20000; i++) deep = [deep];
    const r = { schema: 'devanity.scorecard/1', id: '20260101T000000000Z-00000000', kind: 'subject', key: 's', supersedes: null, name: 's', description: deep, at: '2026-01-01T00:00:00.000Z', by: { kind: 'human', id: 'a' }, digest: 'x' };
    assert.match(validate(r).join(), /nested deeper than a record ever is/);
    const dir = fresh();
    clinic(openRegistry(dir));
    symlinkSync(join(dir, 'nowhere'), join(dir, 'records', '2026', '01', '20260101T000000000Z-0000dead.json'));
    assert.match(load(dir).problems.join(), /unreadable/);
  });
});

describe('verifier round 3', () => {
  test('an item that names no measure version is read under the version it was admitted under', () => {
    const dir = fresh();
    const reg = clinic(openRegistry(dir));
    waitCriterion(reg);
    reg.write({ kind: 'measure', key: 'm.wait', title: 'Mean wait', method: 'objective', scale: 'ratio', unit: 'h', direction: 'down' }, ana, day('2026-02-10'));
    const o = observe(reg, '2026-02', 1, day('2026-02-11'));
    const bare = { ...o, items: o.items.map(({ definition, ...i }) => i) };
    delete bare.digest;
    bare.digest = digestOf(bare);
    writeFileSync(join(dir, pathOf(o.id)), `${JSON.stringify(bare, null, 2)}\n`);
    assert.deepEqual(verify(reg.load().records), []);
    const r = statusOf(reg, '2026-02');
    assert.equal(r.status, 'unjudged');
    assert.match(r.note, /changed its meaning after 2026-02 began/);
  });

  test('a registry whose records is a file, and a record name git quotes, are named, never thrown', () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'records'), 'not a directory');
    assert.match(load(dir).problems.join(), /records: unreadable/);
    const repo = fresh();
    clinic(openRegistry(repo));
    writeFileSync(join(repo, 'records', '2026', '01', 'é.json'), '{bad');
    const git = (...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', ...a], { cwd: repo, encoding: 'utf8' });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'r');
    const at = loadAt(repo, 'HEAD');
    assert.equal(at.records.length, 6);
    assert.match(at.problems.join(), /é\.json: not JSON/);
  });
});

describe('verifier round 4', () => {
  test('a link in records is named, never followed', () => {
    const dir = fresh();
    clinic(openRegistry(dir));
    symlinkSync('/dev/zero', join(dir, 'records', '2026', '01', '20260101T000000000Z-00000000.json'));
    symlinkSync('.', join(dir, 'records', '2026', 'a'));
    const { records, problems } = load(dir);
    assert.equal(records.length, 6);
    assert.match(problems.join('\n'), /20260101T000000000Z-00000000.json: unreadable \(a symbolic link/);
    assert.match(problems.join('\n'), /records\/2026\/a: unreadable \(a symbolic link/);
  });

  test('a review judges the arrow it saw: a reversed arrow is declared again', () => {
    const reg = clinic();
    reg.write({ kind: 'element', key: 'o.staff', scorecard: 'clinic.card', type: 'objective', title: 'Staff is enough', parent: 'p.patients' }, ana, day('2026-01-02'));
    reg.write({ kind: 'link', key: 'h.sw', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '-', rationale: 'more staff, shorter waits' }, ana, day('2026-01-02', 15));
    reg.write({ kind: 'review', scorecard: 'clinic.card', held: '2026-04-02', periods: ['2026-Q1'], hypotheses: [{ link: 'h.sw', status: 'supported', evidence: 'r=-0.6' }], decisions: [] }, ana, day('2026-04-02'));
    reg.write({ kind: 'link', key: 'h.sw', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '-', rationale: 'reworded' }, ana, day('2026-04-03'));
    assert.equal(readScorecard(reg.state(), 'clinic.card', { period: '2026-04' }).hypotheses[0].status, 'supported', 'new words are the same arrow');
    reg.write({ kind: 'link', key: 'h.sw', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '+', rationale: 'more staff, longer waits' }, ana, day('2026-04-04'));
    const h = readScorecard(reg.state(), 'clinic.card', { period: '2026-04' }).hypotheses[0];
    assert.equal(h.status, 'declared');
    assert.equal(h.evidence, undefined);
  });

  test('two measures on one Balance indicator are both observed', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.a', title: 'A', method: 'objective', scale: 'ratio', source: 'balance:x@1' }, ana, day('2026-01-02'));
    reg.write({ kind: 'measure', key: 'm.b', title: 'B', method: 'objective', scale: 'ratio', source: 'balance:x@1' }, ana, day('2026-01-02', 13));
    const draft = observationsFromBalance({ measurements: [{ indicator: 'x', version: 1, status: 'measured', value: 0.9 }] }, reg.state(), { subject: 'clinic', period: '2026-01' });
    assert.deepEqual(draft.items.map((i) => i.measure).sort(), ['m.a', 'm.b']);
  });

  test('retiring a parent never hides a live child: it reads as a root, its verdict counted', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-03', 90, day('2026-03-02'));
    assert.equal(readScorecard(reg.state(), 'clinic.card', { period: '2026-03' }).distribution.missed, 1);
    reg.write({ kind: 'element', key: 'p.patients', scorecard: 'clinic.card', type: 'perspective', title: 'Patients', retired: true }, ana, day('2026-03-03'));
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-03' });
    assert.equal(read.distribution.missed, 1);
    assert.equal(read.worst[0].measure, 'm.wait');
    assert.equal(read.perspectives.find((p) => p.key === 'o.wait').detached, 'p.patients');
  });

  test('a read names the files it could not count', () => {
    const dir = fresh();
    const reg = clinic(openRegistry(dir));
    writeFileSync(join(dir, 'records', '2026', '01', 'junk.json'), '{bad');
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-01' });
    assert.match(read.unreadable.join(), /junk.json: not JSON/);
  });
});

describe('verifier round 5', () => {
  test('an element keeps its type: an objective never turns into an initiative', () => {
    const reg = clinic();
    assert.throws(() => reg.write({ kind: 'element', key: 'o.wait', scorecard: 'clinic.card', type: 'initiative', title: 'Wait', parent: 'p.patients' }, ana, day('2026-02-01')), /o.wait belongs to objective, and a key names one thing/);
  });

  test('whoever is measured never judges its own subject', () => {
    const reg = clinic();
    waitCriterion(reg);
    assert.throws(() => reg.write({ kind: 'judgment', subject: 'clinic', measure: 'm.wait', period: '2026-02', status: 'met', reason: 'we know better' }, bia, day('2026-03-01')), /human:bia operates clinic/);
  });

  test('a records path that is a link is named, never followed', () => {
    const other = fresh();
    clinic(openRegistry(other));
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(other, 'records'), join(dir, 'records'));
    const { records, problems } = load(dir);
    assert.equal(records.length, 0);
    assert.match(problems.join(), /records: unreadable \(a symbolic link/);
  });

  test('a Balance measurement with a scope of the wrong shape is refused, not merged', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.a', title: 'A', method: 'objective', scale: 'ratio', source: 'balance:x@1' }, ana, day('2026-01-02'));
    for (const scope of [{}, 'component', { kind: 'component' }]) {
      assert.throws(() => observationsFromBalance({ measurements: [{ indicator: 'x', version: 1, status: 'measured', value: 3, scope }] }, reg.state(), { subject: 'clinic', period: '2026-01' }), /scope/);
    }
  });

  test('nobody makes themselves the operator of a subject that already stands', () => {
    const reg = clinic();
    reg.write({ kind: 'subject', key: 'ward', name: 'A ward', operators: [] }, ana, day('2026-01-02'));
    assert.throws(() => reg.write({ kind: 'subject', key: 'ward', name: 'A ward', operators: ['human:ana'] }, ana, day('2026-01-03')), /human:ana would operate ward/);
    assert.throws(() => reg.write({ kind: 'subject', key: 'ward', name: 'A ward', operators: [], parent: 'clinic' }, bia, day('2026-01-03', 13)), /human:bia would operate ward/);
    reg.write({ kind: 'subject', key: 'ward', name: 'A ward', operators: ['human:bia'] }, ana, day('2026-01-04'));
  });
});

describe('verifier round 6', () => {
  test('a review names the arrow it saw, so a redraw merged from another branch reads declared', () => {
    const base = clinic(openRegistry(fresh()));
    base.write({ kind: 'element', key: 'o.staff', scorecard: 'clinic.card', type: 'objective', title: 'Staff', parent: 'p.patients' }, ana, day('2026-01-02'));
    base.write({ kind: 'link', key: 'h', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '+', rationale: 'r' }, ana, day('2026-01-02', 13));
    const common = base.load().records;
    const b = openRegistry(fresh());
    const a = openRegistry(fresh());
    for (const r of common) for (const reg of [a, b]) { mkdirSync(join(reg.dir, pathOf(r.id), '..'), { recursive: true }); writeFileSync(join(reg.dir, pathOf(r.id)), JSON.stringify(r)); }
    const redraw = b.write({ kind: 'link', key: 'h', type: 'hypothesis', from: 'o.staff', to: 'o.wait', sign: '-', rationale: 'r' }, ana, day('2026-02-01'));
    const review = a.write({ kind: 'review', scorecard: 'clinic.card', held: '2026-02-02', periods: ['2026-01'], hypotheses: [{ link: 'h', status: 'supported', evidence: 'saw + hold' }], decisions: [] }, ana, day('2026-02-02'));
    assert.equal(review.hypotheses[0].version, common.find((r) => r.key === 'h').id);
    const merged = fold([...common, redraw, review]);
    const h = readScorecard(merged, 'clinic.card', { period: '2026-02' }).hypotheses[0];
    assert.deepEqual([h.sign, h.status], ['-', 'declared']);
  });

  test('a criterion whose rule the measure no longer allows judges nothing', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.tier', title: 'Tier', method: 'subjective', scale: 'ordinal', levels: ['low', 'mid', 'high'] }, ana, day('2026-01-02'));
    reg.write({ kind: 'criterion', key: 'c.tier', subject: 'clinic', measure: 'm.tier', rules: [{ status: 'met', op: 'ge', value: 'mid' }], else: 'missed' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'measure', key: 'm.tier', title: 'Tier', method: 'subjective', scale: 'nominal', levels: ['low', 'mid', 'high'] }, ana, day('2026-01-03'));
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-02', activity: { name: 'x' }, origin: 'extracted', items: [{ measure: 'm.tier', value: 'high' }] }, ci, day('2026-02-02'));
    const [r] = series(reg.state(), 'clinic', 'm.tier')[0].results;
    assert.equal(r.status, 'unjudged');
    assert.match(r.note, /no order/);
  });

  test('a write never goes through a records path that is a link', () => {
    const real = fresh();
    clinic(openRegistry(real));
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(real, 'records'), join(dir, 'records'));
    assert.throws(() => openRegistry(dir).write({ kind: 'subject', key: 'x', name: 'x', operators: [] }, ana, day('2026-03-01')), /records: unreadable \(a symbolic link/);
  });

  test('a repository scope carries no id', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.a', title: 'A', method: 'objective', scale: 'ratio', source: 'balance:x@1' }, ana, day('2026-01-02'));
    assert.throws(() => observationsFromBalance({ measurements: [{ indicator: 'x', version: 1, status: 'measured', value: 3, scope: { kind: 'repository', id: 'one' } }] }, reg.state(), { subject: 'clinic', period: '2026-01' }), /scope/);
  });
});

describe('verifier round 7', () => {
  test('a write never lands through a link anywhere on its path', () => {
    const dir = fresh();
    const outside = fresh();
    mkdirSync(join(dir, 'records'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(dir, 'records', '2026'));
    assert.throws(() => openRegistry(dir).write({ kind: 'subject', key: 'x', name: 'x', operators: [] }, ana, day('2026-03-01')), /records\/2026 is not a directory a registry owns/);
  });

  test('a Balance assessment with a malformed analyzer or commit is refused', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.a', title: 'A', method: 'objective', scale: 'ratio', source: 'balance:x@1' }, ana, day('2026-01-02'));
    const m = [{ indicator: 'x', version: 1, status: 'measured', value: 3 }];
    for (const extra of [{ analyzer: 'balance' }, { analyzer: {} }, { snapshot: { commit: { sha: 'abc' } } }]) {
      assert.throws(() => observationsFromBalance({ measurements: m, ...extra }, reg.state(), { subject: 'clinic', period: '2026-01' }), /analyzer|commit/);
    }
  });
});

describe('verifier round 8', () => {
  test('an element beneath an initiative is read once, its verdict counted once', () => {
    const reg = clinic();
    waitCriterion(reg);
    reg.write({ kind: 'element', key: 'a.first', scorecard: 'clinic.card', type: 'perspective', title: 'First, by key' }, ana, day('2026-01-02', 1));
    reg.write({ kind: 'element', key: 'i.queue', scorecard: 'clinic.card', type: 'initiative', title: 'Fix the queue', parent: 'a.first' }, ana, day('2026-01-02'));
    reg.write({ kind: 'element', key: 'o.wait', scorecard: 'clinic.card', type: 'objective', title: 'Patients wait little', parent: 'i.queue' }, ana, day('2026-01-02', 13));
    observe(reg, '2026-03', 90, day('2026-03-02'));
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-03' });
    assert.equal(read.distribution.missed, 1);
    assert.equal(read.worst.length, 1);
  });

  test('loadAt names a link or a record off its path, as load does', () => {
    const repo = fresh();
    const reg = clinic(openRegistry(repo));
    const git = (...a) => spawnSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', ...a], { cwd: repo, encoding: 'utf8' });
    const one = reg.load().records[0];
    symlinkSync(JSON.stringify({ ...one, id: '20250101T000000000Z-00000000' }), join(repo, 'records', '2026', '01', '20250101T000000000Z-00000000.json'));
    mkdirSync(join(repo, 'records', '2025', '02'), { recursive: true });
    writeFileSync(join(repo, 'records', '2025', '02', 'elsewhere.json'), JSON.stringify(one));
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'r');
    const at = loadAt(repo, 'HEAD');
    assert.equal(at.records.length, 6);
    assert.match(at.problems.join('\n'), /20250101T000000000Z-00000000.json: unreadable \(a symbolic link/);
    assert.match(at.problems.join('\n'), /elsewhere.json: a record lives at/);
  });
});

describe('verifier round 9', () => {
  test('a link drawn twice is refused, and a measure under two objectives counts once above them', () => {
    const reg = clinic();
    waitCriterion(reg);
    assert.throws(() => reg.write({ kind: 'link', key: 'l.again', type: 'measures', from: 'm.wait', to: 'o.wait' }, ana, day('2026-01-02')), /l.wait already links m.wait to o.wait/);
    reg.write({ kind: 'element', key: 'o.flow', scorecard: 'clinic.card', type: 'objective', title: 'Flow', parent: 'p.patients' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'link', key: 'l.flow', type: 'measures', from: 'm.wait', to: 'o.flow' }, ana, day('2026-01-02', 14));
    observe(reg, '2026-03', 90, day('2026-03-02'));
    const read = readScorecard(reg.state(), 'clinic.card', { period: '2026-03' });
    const p = read.perspectives[0];
    assert.deepEqual(p.children.map((c) => c.distribution.missed), [1, 1], 'each objective shows the verdict');
    assert.equal(p.distribution.missed, 1, 'the perspective counts it once');
    assert.equal(read.distribution.missed, 1);
    assert.equal(read.worst.length, 1);
  });

  test('a link drawn twice on two branches and merged is counted once', () => {
    const reg = clinic();
    waitCriterion(reg);
    observe(reg, '2026-03', 90, day('2026-03-02'));
    const records = reg.load().records;
    const link = records.find((r) => r.key === 'l.wait');
    const twin = { ...link, id: `${link.id.slice(0, 19)}-0000beef`, key: 'l.twin' };
    delete twin.digest;
    twin.digest = digestOf(twin);
    const read = readScorecard(fold([...records, twin]), 'clinic.card', { period: '2026-03' });
    assert.equal(read.distribution.missed, 1);
    assert.equal(read.worst.length, 1);
  });
});

describe('a criterion reads the measure it was fixed for', () => {
  test('reordered levels, a new unit or a reversed direction leave the period unjudged until a person re-fixes the bar', () => {
    const reg = clinic();
    reg.write({ kind: 'measure', key: 'm.tier', title: 'Tier', method: 'subjective', scale: 'ordinal', levels: ['low', 'mid', 'high'] }, ana, day('2026-01-02'));
    reg.write({ kind: 'criterion', key: 'c.tier', subject: 'clinic', measure: 'm.tier', rules: [{ status: 'met', op: 'ge', value: 'mid' }], else: 'missed' }, ana, day('2026-01-02', 13));
    reg.write({ kind: 'measure', key: 'm.tier', title: 'Tier', method: 'subjective', scale: 'ordinal', levels: ['high', 'mid', 'low'] }, ana, day('2026-03-01'));
    reg.write({ kind: 'observation', subject: 'clinic', period: '2026-04', activity: { name: 'x' }, origin: 'extracted', items: [{ measure: 'm.tier', value: 'high' }] }, ci, day('2026-04-02'));
    const r = series(reg.state(), 'clinic', 'm.tier')[0].results[0];
    assert.equal(r.status, 'unjudged');
    assert.match(r.note, /criterion .* was fixed for m.tier before it changed its meaning/);
  });
});
