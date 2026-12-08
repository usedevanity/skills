'use strict';
// The sensor (FASE-C, C2): what a change opens, read from Balance's `compare` when it is built.
// Balance is optional (decision C-1): with none found the answer is `none`, and one that fails is
// `unavailable` with its reason. Nothing here blocks; the callers decide what a fact owes.
//
// Balance announces itself: its own hook writes `<config dir>/balance/compare.json`, naming its compare
// command and the node that runs it (`{ "compare": "<path>", "node": "<path>" }`). DEVANITY_BALANCE_COMPARE
// names a command directly. Nothing is searched for and nothing is built: an installed copy of this
// plugin knows no place where another one lives, and minutes of a build are no part of a hook.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const rt = require('./devanity-runtime');

// The facts that count as the high-risk class (decision C-6): a closed list, each item entering with
// the replay that justifies it. The label is how a fact reads in a status line.
const SURFACES = { 'software.surface.dependencies': 'dependency' };
const MAX_OUTPUT = 16 * 1024 * 1024;

const str = (v) => (typeof v === 'string' && v ? v : null);
function locate(env) {
  const named = env && env.DEVANITY_BALANCE_COMPARE;
  if (named) return { compare: named, node: process.execPath };
  try {
    const said = JSON.parse(fs.readFileSync(path.join(rt.configDir(), 'balance', 'compare.json'), 'utf8'));
    return str(said && said.compare) ? { compare: said.compare, node: str(said.node) || process.execPath } : null;
  } catch (e) { return null; }   // no announcement, or one that does not read: no sensor
}

// { sensor: 'none' } | { sensor: 'unavailable', why } | { sensor: 'balance', added: [{ kind, name, path }] }
// `base` is a commit; the directory is compared as it stands, uncommitted changes included.
function surface(root, base, env, timeoutMs) {
  const at = locate(env);
  if (!at) return { sensor: 'none' };
  if (!fs.existsSync(at.compare)) return { sensor: 'unavailable', why: 'the compare command named is not there' };
  const r = spawnSync(at.node, [at.compare, root, base], { cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_OUTPUT, env });
  // Exit 1 is a failed verdict of Balance's own profile: the comparison is still written.
  const failed = r.error ? String(r.error.code || r.error.message) : (r.status !== 0 && r.status !== 1 ? `exit ${r.status}` : null);
  if (failed) return { sensor: 'unavailable', why: failed };
  let deltas;
  try { deltas = JSON.parse(r.stdout).deltas; } catch (e) { return { sensor: 'unavailable', why: 'the comparison is not JSON' }; }
  if (!Array.isArray(deltas)) return { sensor: 'unavailable', why: 'the comparison holds no deltas' };
  const added = [];
  for (const d of deltas) {
    const kind = d && typeof d.indicator === 'string' && Object.prototype.hasOwnProperty.call(SURFACES, d.indicator) ? SURFACES[d.indicator] : null;
    if (!kind || !Array.isArray(d.added)) continue;
    for (const item of d.added) {
      if (item && typeof item.path === 'string' && typeof item.name === 'string') added.push({ kind, name: item.name, path: item.path });
    }
  }
  return { sensor: 'balance', added };
}

const describe = (fact) => `${fact.kind} ${fact.name} in ${fact.path}`;

module.exports = { locate, surface, describe, SURFACES };
