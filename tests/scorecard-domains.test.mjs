// FASE-D D3, the report's T1: is the schema domain-agnostic? Three scorecards from three domains are
// registered as data alone. The test fails if any of them needs a kind, a field or a branch the core
// does not already have: then the core would be naming a domain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRegistry, readScorecard, floor } from '../plugin/scorecard/core/index.mjs';

const owner = { kind: 'human', id: 'owner' };
const tool = { kind: 'tool', id: 'export' };

const objective = (card, key, parent, title) => ({ kind: 'element', key, scorecard: card, type: 'objective', parent, title });
const perspective = (card, key, title) => ({ kind: 'element', key, scorecard: card, type: 'perspective', title });
const measure = (key, title, scale, extra = {}) => ({ kind: 'measure', key, title, method: extra.method ?? 'objective', scale, ...extra });
const measures = (key, from, to) => ({ kind: 'link', key, type: 'measures', from, to });
const atLeast = (subject, m, met, watch) => ({ kind: 'criterion', key: `${subject}.${m}`, subject, measure: m, rules: [{ status: 'met', op: 'ge', value: met }, { status: 'watch', op: 'ge', value: watch }], else: 'missed' });
const atMost = (subject, m, met, watch) => ({ kind: 'criterion', key: `${subject}.${m}`, subject, measure: m, rules: [{ status: 'met', op: 'le', value: met }, { status: 'watch', op: 'le', value: watch }], else: 'missed' });

const DOMAINS = {
  // Managing a clinical software system: software and clinical quality side by side, no patient datum.
  oncology: {
    card: 'onco.card',
    period: '2027-01',
    defs: [
      { kind: 'subject', key: 'onco', name: 'An oncology care system', operators: ['human:dev-lead'] },
      { kind: 'scorecard', key: 'onco.card', subject: 'onco', title: 'Care system 2027', cadence: 'quarter', mission: 'Every patient gets the right treatment on time, and the system never loses a record.' },
      perspective('onco.card', 'onco.patients', 'Patients'), objective('onco.card', 'onco.timely', 'onco.patients', 'Treatment starts on time'),
      perspective('onco.card', 'onco.process', 'Internal process'), objective('onco.card', 'onco.reliable', 'onco.process', 'The system is available and loses nothing'),
      perspective('onco.card', 'onco.learning', 'Learning and growth'), objective('onco.card', 'onco.trained', 'onco.learning', 'The team knows the protocols'),
      measure('onco.days-to-treatment', 'Median days from diagnosis to first treatment', 'ratio', { unit: 'days', direction: 'down' }),
      measure('onco.uptime', 'Availability', 'ratio', { unit: 'share', direction: 'up' }),
      measure('onco.protocol-adherence', 'Protocol adherence in the audit', 'ordinal', { method: 'subjective', levels: ['low', 'partial', 'full'] }),
      measure('onco.trained-share', 'Staff trained this year', 'ratio', { unit: 'share', direction: 'up' }),
      measures('onco.l1', 'onco.days-to-treatment', 'onco.timely'), measures('onco.l2', 'onco.uptime', 'onco.reliable'),
      measures('onco.l3', 'onco.protocol-adherence', 'onco.timely'), measures('onco.l4', 'onco.trained-share', 'onco.trained'),
      { kind: 'link', key: 'onco.h1', type: 'hypothesis', from: 'onco.trained', to: 'onco.timely', sign: '+', lag: 'two quarters', rationale: 'trained staff starts treatment sooner' },
      atMost('onco', 'onco.days-to-treatment', 30, 45), atLeast('onco', 'onco.uptime', 0.999, 0.995), atLeast('onco', 'onco.trained-share', 0.9, 0.7),
      { kind: 'criterion', key: 'onco.onco.protocol-adherence', subject: 'onco', measure: 'onco.protocol-adherence', rules: [{ status: 'met', op: 'eq', value: 'full' }, { status: 'watch', op: 'eq', value: 'partial' }], else: 'missed' },
    ],
    observations: [
      { origin: 'extracted', items: [{ measure: 'onco.days-to-treatment', value: 38 }, { measure: 'onco.uptime', value: 0.9995 }, { measure: 'onco.trained-share', missing: 'the training register is on paper' }] },
      { origin: 'judged', items: [{ measure: 'onco.protocol-adherence', value: 'partial' }] },
    ],
    expect: { met: 1, watch: 2, 'not-measurable': 1 },
  },
  // Governing a process operated by AI agents: the self-report is claimed, the verifier attests.
  agents: {
    card: 'agents.card',
    period: '2027-W03',
    defs: [
      { kind: 'subject', key: 'agents', name: 'Changes written by coding agents', operators: ['agent:claude-code'] },
      { kind: 'scorecard', key: 'agents.card', subject: 'agents', title: 'Agent-operated change', cadence: 'week' },
      perspective('agents.card', 'agents.outcome', 'Outcome'), objective('agents.card', 'agents.no-rework', 'agents.outcome', 'Merged changes stay merged'),
      perspective('agents.card', 'agents.integrity', 'Integrity of the measure'), objective('agents.card', 'agents.honest', 'agents.integrity', 'No claim of done the verifier does not hold'),
      measure('agents.reverts', 'Reverts within 30 days per 100 changes', 'ratio', { direction: 'down' }),
      measure('agents.false-ready', 'Claims of done not held by the verifier', 'ratio', { direction: 'down' }),
      measure('agents.tests-weakened', 'A test or threshold weakened', 'boolean'),
      measures('agents.l1', 'agents.reverts', 'agents.no-rework'), measures('agents.l2', 'agents.false-ready', 'agents.honest'), measures('agents.l3', 'agents.tests-weakened', 'agents.honest'),
      { kind: 'link', key: 'agents.h1', type: 'hypothesis', from: 'agents.honest', to: 'agents.no-rework', sign: '+', lag: 'month', rationale: 'verified changes are reverted less' },
      atMost('agents', 'agents.reverts', 2, 5), atMost('agents', 'agents.false-ready', 0, 1),
      { kind: 'criterion', key: 'agents.agents.tests-weakened', subject: 'agents', measure: 'agents.tests-weakened', rules: [{ status: 'missed', op: 'eq', value: true }], else: 'met' },
    ],
    observations: [
      { origin: 'extracted', items: [{ measure: 'agents.reverts', value: 6 }, { measure: 'agents.tests-weakened', value: false }] },
      { origin: 'attested', items: [{ measure: 'agents.false-ready', value: 0 }] },
    ],
    expect: { met: 2, missed: 1 },
  },
  // A hospital outside IT, with wards as instances of one measure.
  hospital: {
    card: 'hospital.card',
    period: '2027-Q1',
    defs: [
      { kind: 'subject', key: 'hospital', name: 'A general hospital' },
      { kind: 'subject', key: 'hospital.surgery', name: 'Surgery department', parent: 'hospital' },
      { kind: 'scorecard', key: 'hospital.card', subject: 'hospital', title: 'Hospital 2027', cadence: 'quarter' },
      perspective('hospital.card', 'hospital.finance', 'Financial'), objective('hospital.card', 'hospital.cost', 'hospital.finance', 'Cost per bed-day within budget'),
      perspective('hospital.card', 'hospital.patient', 'Patient'), objective('hospital.card', 'hospital.satisfied', 'hospital.patient', 'Patients recommend us'),
      measure('hospital.cost-per-day', 'Cost per bed-day', 'ratio', { unit: 'BRL', direction: 'down' }),
      measure('hospital.nps', 'Net promoter score', 'interval', { direction: 'up' }),
      measures('hospital.l1', 'hospital.cost-per-day', 'hospital.cost'), measures('hospital.l2', 'hospital.nps', 'hospital.satisfied'),
      atMost('hospital', 'hospital.cost-per-day', 1200, 1350), atLeast('hospital', 'hospital.nps', 50, 30),
      { kind: 'element', key: 'hospital.i1', scorecard: 'hospital.card', type: 'initiative', title: 'Discharge before noon' },
      { kind: 'link', key: 'hospital.l3', type: 'supports', from: 'hospital.i1', to: 'hospital.cost' },
    ],
    observations: [
      { origin: 'extracted', items: [{ measure: 'hospital.cost-per-day', instance: 'ward:a', value: 1100 }, { measure: 'hospital.cost-per-day', instance: 'ward:b', value: 1500 }] },
      { origin: 'claimed', items: [{ measure: 'hospital.nps', value: -10 }] },
    ],
    expect: { met: 1, missed: 2 },
  },
};

test('three domains are registered and read with nothing of any of them in the core', () => {
  const temp = mkdtempSync(join(tmpdir(), 'devanity-domains-'));
  try {
    const reg = openRegistry(temp);
    let t = Date.parse('2026-12-01T00:00:00.000Z');
    const now = () => new Date((t += 1000));
    for (const d of Object.values(DOMAINS)) for (const def of d.defs) reg.write(def, owner, now());
    t = Date.parse('2027-06-01T00:00:00.000Z');
    for (const [name, d] of Object.entries(DOMAINS)) {
      const subject = d.defs.find((x) => x.kind === 'scorecard').subject;
      for (const o of d.observations) reg.write({ kind: 'observation', subject, period: d.period, activity: { name: `${name}-export` }, ...o }, o.origin === 'judged' ? owner : tool, now());
    }
    const s = reg.state();
    assert.deepEqual(s.rejected, []);
    for (const [name, d] of Object.entries(DOMAINS)) {
      const read = readScorecard(s, d.card, { period: d.period });
      const seen = Object.fromEntries(Object.entries(read.distribution).filter(([, v]) => v > 0));
      assert.deepEqual(seen, d.expect, name);
      assert.notEqual(floor(read.distribution), 'met', name);
    }
    assert.deepEqual(readScorecard(s, 'agents.card', { period: '2027-W03' }).hypotheses.map((h) => h.status), ['declared']);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
