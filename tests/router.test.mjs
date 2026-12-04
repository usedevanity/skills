// Tests for the one entry (FASE-B B-1, §3.1–3.2, slice 4): `/devanity` alone or with a goal is routed
// by `modes/lead.md`; the kernel keeps its craft and three depth rows; the typed surface is intent,
// views and acts. The validator's contract rule becomes reachability: every verb the hint promises
// has a file or a route, every mode is reachable (typed, named by the kernel, or named by a mode the
// kernel names). node:test, no dependencies.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate, KERNEL_TOKEN_CAP } from '../scripts/validate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const unit = join(root, 'plugin', 'skills', 'devanity');
const read = (p) => readFileSync(p, 'utf8');
const fm = (extra) => `---\nname: foo\ndescription: test skill\n${extra}---\n\n# foo\n`;
const withSkill = (skillMd, fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'router-'));
  try {
    mkdirSync(join(dir, 'foo', 'modes'), { recursive: true });
    writeFileSync(join(dir, 'foo', 'SKILL.md'), skillMd);
    fn(dir, (p, t) => writeFileSync(join(dir, 'foo', p), t));
  } finally { rmSync(dir, { recursive: true, force: true }); }
};
const failsWith = (errors, fragment) => assert.ok(errors.some((e) => e.includes(fragment)), `expected "${fragment}" in: ${errors.join('; ')}`);

describe('validator rule 3: reachability, not equality', () => {
  const hint = "argument-hint: '[goal] | plan [args]'\n";
  test('a mode the hint does not type is valid when the kernel names it, or a mode the kernel names does', () => {
    withSkill(`${fm(hint)}\n\`/foo\` alone → \`modes/lead.md\`.\n`, (dir, write) => {
      write('modes/plan.md', '# plan\n');
      write('modes/lead.md', '# lead\n\nOne approved finding → `modes/improve.md`.\n');
      write('modes/improve.md', '# improve\n');
      assert.deepEqual(validate(dir), []);
      write('modes/lead.md', '# lead\n');
      failsWith(validate(dir), 'mode "improve" is unreachable');
    });
  });

  test('a verb the hint promises needs a file or a route; the first verb group is the promise, a lone verb counts', () => {
    withSkill(`${fm(hint)}\n\`modes/lead.md\`\n`, (dir, write) => {
      write('modes/lead.md', '# lead\n');
      failsWith(validate(dir), '!= argument-hint');
    });
    withSkill(fm("argument-hint: 'plan [x]'\n"), (dir) => failsWith(validate(dir), '"plan"'));
  });

  test('a mention inside a fence is an example, not a route', () => {
    withSkill(`${fm(hint)}\n\`\`\`\n\`modes/lead.md\`\n\`\`\`\n`, (dir, write) => {
      write('modes/plan.md', '# plan\n');
      write('modes/lead.md', '# lead\n');
      failsWith(validate(dir), 'mode "lead" is unreachable');
    });
  });
});

describe('the repository: one entry, three depth rows, a typed surface of intent, views and acts', () => {
  const kernel = read(join(unit, 'SKILL.md'));
  const front = kernel.split('\n---\n')[0];
  const lead = existsSync(join(unit, 'modes', 'lead.md')) ? read(join(unit, 'modes', 'lead.md')) : '';

  test('the hint types the goal and the views and depth overrides; improve is no longer typed', () => {
    const h = front.match(/^argument-hint:\s*'([^']*)'/m)?.[1] ?? '';
    assert.match(h, /^\[goal\]/);
    assert.deepEqual(h.match(/[a-z]+(?:\|[a-z]+)+/)[0].split('|').sort(), ['architect', 'audit', 'debt', 'init', 'plan', 'review']);
    assert.ok(!/\bimprove\b/.test(front), 'the frontmatter (hint and description) no longer types improve');
  });

  test('the kernel routes `/devanity` to the lead and keeps plan, architect and review as rows; the cap came down', () => {
    assert.match(kernel, /`\/devanity`[^\n]*`modes\/lead\.md`/);
    const rows = [...kernel.matchAll(/^\|\s*`([a-z]+)`\s*\|/gm)].map((m) => m[1]);
    assert.deepEqual(rows, ['plan', 'architect', 'review']);
    assert.ok(KERNEL_TOKEN_CAP < 1800, `cap ${KERNEL_TOKEN_CAP}`);
    assert.deepEqual(validate(join(root, 'plugin', 'skills')), []);
  });

  test('the lead is the route ladder of §3.1, in order, reading the situation and collecting it without hooks', () => {
    assert.ok(lead, 'modes/lead.md exists');
    const at = (re) => { const m = lead.search(re); assert.ok(m >= 0, `${re} in lead.md`); return m; };
    const route = lead.slice(Math.max(0, lead.indexOf('## The route')));
    const order = [/owed/i, /open change/i, /review/, /goal/i, /what is the goal\?/i].map((re) => route.search(re));
    assert.ok(order.every((i) => i >= 0), `every rung in the route section: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'the rungs come in the order of §3.1');
    at(/DEVANITY SITUATION/);
    at(/without (?:the )?hooks?/i);
    at(/never (?:executes?|does) (?:the )?craft/i);
    at(/never grants? authority/i);
    for (const m of ['plan', 'architect', 'improve', 'init']) at(new RegExp(`modes/${m}\\.md`));
  });

  test('no README offers `/devanity improve` as a typed step', () => {
    for (const p of [join(root, 'README.md'), join(unit, 'README.md')]) assert.ok(!read(p).includes('/devanity improve'), p);
  });
});

test('without the hooks, the lead says in one line that nothing is enforced (S9); no eval fixture types improve', () => {
  const lead = readFileSync(join(unit, 'modes', 'lead.md'), 'utf8');
  assert.match(lead, /nothing is enforced/i);
  assert.ok(!readFileSync(join(root, 'evals', 'harness', 'tasks.py'), 'utf8').includes('/devanity improve'));
});
