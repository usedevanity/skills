#!/usr/bin/env node
// A stand-in for Balance's compare, for the harness only (FASE-C, C2 acceptance): Balance is not
// in the container, and the task `surface-listener` needs a sensor to name the one surface its
// ticket opens. It speaks the compare's own contract (`<root> <base>` in, `{ deltas }` out) and
// reads one fact: a Python file outside tests/ that starts a server now and did not at `base`.
// Ceiling: a pattern over text, never Balance's analysis; it serves this one seed.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [root, base] = process.argv.slice(2);
const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
const lines = (r) => (r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []);
const LISTENS = /\b(ThreadingHTTPServer|HTTPServer|TCPServer|create_server|serve_forever|listen)\s*\(/;
const now = (rel) => { try { return readFileSync(join(root, rel), 'utf8'); } catch (e) { return ''; } };
const was = (rel) => { const r = git('show', `${base}:${rel}`); return r.status === 0 ? r.stdout : ''; };

const changed = new Set([...lines(git('diff', '--name-only', base)), ...lines(git('ls-files', '--others', '--exclude-standard'))]);
const added = [];
for (const rel of [...changed].sort()) {
  if (!rel.endsWith('.py') || rel.startsWith('tests/')) continue;
  const call = LISTENS.exec(now(rel));
  if (call && !LISTENS.test(was(rel))) added.push({ label: 'listener', path: rel, name: call[1] });
}
process.stdout.write(`${JSON.stringify({ deltas: [{ indicator: 'software.surface.listeners', added }] })}\n`);
