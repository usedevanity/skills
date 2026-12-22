// The kernel's craft section states one rule per basis-form test (reference/quality.md), so the code
// an agent writes at rungs 2–3 is judged by the same four tests `review` judges it by (FASE-E).
// deferred: these phrases belong in INVARIANTS (scripts/kernel.mjs), which also binds the compact
// fallback (plugin/hooks/devanity-runtime.js); both are high-risk paths the session that wrote this
// had no grant for. Move them there and delete this file when a human allows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CRAFT = {
  spanning: 'must reach',                  // the scope is every place the change must reach
  irreducible: 'Deletion beats addition',
  orthogonal: 'one owner',                 // new code gives each piece of state one owner
  decodable: 'needs decoding',             // a line that needs decoding is not short
};

for (const file of ['plugin/skills/devanity/SKILL.md', 'AGENTS.md']) {
  test(`${file}: the craft section carries one rule per basis-form test`, () => {
    const text = readFileSync(join(root, file), 'utf8');
    const craft = text.slice(text.indexOf('## Writing code'), text.indexOf('## Decisions'));
    for (const [basis, phrase] of Object.entries(CRAFT)) assert.ok(craft.includes(phrase), `${basis}: "${phrase}" is missing`);
  });
}
