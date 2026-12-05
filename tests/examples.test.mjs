// Tests for slice 5 (FASE-B §3.5–3.6, B-6, B-7): the examples the model copies carry the grammar.
// A root decision states its options as cases (each names another concrete case it decides) and a
// rule that removes future questions (never one that restates the guard or creates a future human
// act); a full finding reads as sentences, ending with what happens if it is skipped, and keeps its
// machine line (Key) last; no mode is typed that the hint does not type. node:test, no dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, checkRootDecisions, checkFindingExamples } from '../scripts/validate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const unit = join(root, 'plugin', 'skills', 'devanity');
const failsWith = (errors, fragment) => assert.ok(errors.some((e) => e.includes(fragment)), `expected "${fragment}" in: ${errors.join('; ')}`);

const decision = ({ rule = 'money is integer cents.', options = 'enforce → a lint gate; also decides the next float literal in `src/payments` · demote → guidance only; also decides that a float total ships', kind = 'rule' } = {}) =>
  [`- **[DECIDE][blocking][G-004][${kind}] Is "money integers" a contract?**`, '  - axis: payments × money-representation', `  - rule: ${rule}`, '  - derivation: none applies.',
    '  - context: prose only · anchors G-002', `  - options: ${options}`, '  - recommendation: enforce, p=0.7', '  - if undecided: re-surfaces.', ''].join('\n');

const finding = ({ skip = true, keyLast = true } = {}) => {
  const key = '  - Key: src/a.ts:f:verification-loop:missing-test';
  return ['- **[P0][dominant][G-001][verification-loop][enforcement] Gate altered with no test**', ...(keyLast ? [] : [key]),
    '  - fix: add allow/deny tests  ·  src/a.ts:4', '  - why: nothing fails if the gate opens.', ...(skip ? ['  - if skipped: a refactor opens the delete route and no check notices.'] : []),
    '  - basis: a test-only addition (de minimis, named).', ...(keyLast ? [key] : []), ''].join('\n');
};

describe('root decisions: options as cases, a rule that removes questions', () => {
  test('every option names another case it decides', () => {
    assert.deepEqual(checkRootDecisions(decision()), []);
    failsWith(checkRootDecisions(decision({ options: 'enforce → a lint gate · demote → guidance only' })), 'option "enforce" names no other case');
  });

  test('a rule that restates the guard or creates a future human act is no root rule', () => {
    for (const rule of ['a write under `src/payments/**` needs a recorded human decision.', 'a permission gate ships with a recorded acceptance of the residual risk.', 'billing changes need approval first.', 'run `/devanity allow` before editing billing.'])
      failsWith(checkRootDecisions(decision({ rule })), 'creates a future human act');
  });

  test('G-009: an acceptance rule states the risk it accepts and when that ends; it is still no toll', () => {
    for (const rule of ['a tested permission gate\'s residual caller-coverage risk is accepted until 2027-06-30, with review as the compensating control.',
      'running fetched PR code without isolation is accepted for read-only checks; the acceptance expires on 2027-01-31.'])
      assert.deepEqual(checkRootDecisions(decision({ rule, kind: 'acceptance' })), [], rule);
    failsWith(checkRootDecisions(decision({ rule: 'a permission gate is done when its allow and deny cases are tested.', kind: 'acceptance' })), 'names no accepted risk');
    failsWith(checkRootDecisions(decision({ rule: 'the residual caller-coverage risk of a tested gate is accepted.', kind: 'acceptance' })), 'no expiry');
    failsWith(checkRootDecisions(decision({ rule: 'every gate ships with a recorded acceptance of its residual risk until 2027-06-30.', kind: 'acceptance' })), 'creates a future human act');
    assert.deepEqual(checkRootDecisions(decision()), [], 'other kinds owe no expiry');
  });

  test('G-009 verifier round: the kind is read in any case, and the words are read in the sense the form asks', () => {
    const bent = 'a permission gate is done when its allow and deny cases are tested; whether its callers reach it is left to review.';
    for (const kind of ['Acceptance', 'ACCEPTANCE']) failsWith(checkRootDecisions(decision({ rule: bent, kind })), 'names no accepted risk');
    failsWith(checkRootDecisions(decision({ kind: 'acceptence' })), 'unknown kind "acceptence"');
    failsWith(checkRootDecisions(decision({ rule: 'caller-coverage risk is accepted for calls routed through the gateway.', kind: 'acceptance' })), 'no expiry');
    failsWith(checkRootDecisions(decision({ rule: 'the delete endpoint accepts JSON until the v2 router ships.', kind: 'acceptance' })), 'names no accepted risk');
    failsWith(checkRootDecisions(decision({ rule: 'caller-coverage risk is not accepted until a sweep exists.', kind: 'acceptance' })), 'names no accepted risk');
    for (const rule of ["caller-coverage risk isn't accepted until a sweep exists.", 'caller-coverage risk is not  accepted until a sweep exists.', 'caller-coverage risk is not yet accepted until a sweep exists.',
      'caller-coverage risk has never been accepted until a sweep exists.', 'no risk is accepted until a sweep exists.', 'caller-coverage risk isn\u2019t accepted until a sweep exists.'])
      failsWith(checkRootDecisions(decision({ rule, kind: 'acceptance' })), 'names no accepted risk');
    assert.deepEqual(checkRootDecisions(decision({ rule: 'retry storms are not covered; caller-coverage risk is accepted until a sweep exists.', kind: 'acceptance' })), [], 'a negation in another clause does not cancel the acceptance');
  });

  test('a dormant one-liner has neither, and is not judged', () => {
    assert.deepEqual(checkRootDecisions('- [DECIDE][dormant][G-003][trade] T — worth doing when x — anchors K\n'), []);
  });
});

describe('findings: sentences first, the machine line last', () => {
  test('a full finding says what happens if it is skipped and ends with its Key', () => {
    assert.deepEqual(checkFindingExamples(finding()), []);
    failsWith(checkFindingExamples(finding({ skip: false })), 'lacks if skipped');
    failsWith(checkFindingExamples(finding({ keyLast: false })), 'Key is not its last field');
  });

  test('a one-line finding grows nothing', () => {
    assert.deepEqual(checkFindingExamples('- [P2][trade][G-002][boundary-integrity][enforcement] Route imports the DB — Key: src/r.ts:h:boundary-integrity:layer-bypass\n'), []);
  });
});

describe('the repository: what the model copies', () => {
  test('validate runs both checks over the modes, and a typed mode the hint does not type fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'examples-'));
    try {
      mkdirSync(join(dir, 'foo', 'modes'), { recursive: true });
      writeFileSync(join(dir, 'foo', 'SKILL.md'), "---\nname: foo\ndescription: d\nargument-hint: '[goal] | plan [args]'\n---\n\n`modes/lead.md`\n");
      writeFileSync(join(dir, 'foo', 'modes', 'plan.md'), '# plan\n');
      writeFileSync(join(dir, 'foo', 'modes', 'lead.md'), '# lead\n\nApproved findings → `modes/improve.md`.\n');
      writeFileSync(join(dir, 'foo', 'modes', 'improve.md'), `# improve\n\n${finding({ skip: false })}\n${decision({ options: 'a → x · b → y' })}`);
      const errors = validate(dir);
      failsWith(errors, 'modes/improve.md');
      failsWith(errors, 'lacks if skipped');
      failsWith(errors, 'names no other case');
      writeFileSync(join(dir, 'foo', 'modes', 'improve.md'), '# improve\n\nNext: `/foo improve G-001`.\n');
      failsWith(validate(dir), '`/foo improve` types a mode the argument-hint does not');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('the shipped modes pass, and none offers `/devanity improve`', () => {
    assert.deepEqual(validate(join(root, 'plugin', 'skills')), []);
    for (const f of readdirSync(join(unit, 'modes'))) assert.ok(!readFileSync(join(unit, 'modes', f), 'utf8').includes('/devanity improve'), f);
  });
});

describe('what the seventh verifier round broke (E1, E3)', () => {
  test('E1: paraphrases of a future human act fail; product words that only sound like one pass', () => {
    for (const rule of ['each schema change is signed off by the DBA', 'a decision is recorded for every exception', 'ask the maintainer before touching billing',
      'high-risk paths stay blocked until someone allows them', 'type `/devanity:devanity allow src/**` first'])
      failsWith(checkRootDecisions(decision({ rule })), 'creates a future human act');
    for (const rule of ['ids are human-readable slugs', 'authorization tokens expire after one hour', 'client and server go through the gateway'])
      assert.deepEqual(checkRootDecisions(decision({ rule })), [], rule);
  });

  test('E3: a typed mode fails however it is written: a fence line, prose, namespaced, bold, two spaces', () => {
    for (const body of ['```\n/foo improve G-001\n```', '```\n> /foo improve G-001\n```', 'Then run /foo improve G-001.', 'Run `/foo:foo improve G-001`.', 'Run **/foo improve** now.', 'Run `/foo  improve`.']) {
      const dir = mkdtempSync(join(tmpdir(), 'examples-'));
      try {
        mkdirSync(join(dir, 'foo', 'modes'), { recursive: true });
        writeFileSync(join(dir, 'foo', 'SKILL.md'), "---\nname: foo\ndescription: d\nargument-hint: '[goal] | plan [args]'\n---\n\n`modes/lead.md`\n");
        writeFileSync(join(dir, 'foo', 'modes', 'plan.md'), '# plan\n');
        writeFileSync(join(dir, 'foo', 'modes', 'lead.md'), '# lead\n\n`modes/improve.md`\n');
        writeFileSync(join(dir, 'foo', 'modes', 'improve.md'), `# improve\n\n${body}\n`);
        failsWith(validate(dir), 'types a mode the argument-hint does not');
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
});
