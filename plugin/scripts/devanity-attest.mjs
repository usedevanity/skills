#!/usr/bin/env node
// devanity — the verifier's word, signed by the CI's key (FASE-C, C1). Two subcommands:
//
//   node plugin/scripts/devanity-attest.mjs touched --commit <sha> [--root <dir>] [--plugin-dir <dir>]
//   node plugin/scripts/devanity-attest.mjs sign --commit <sha> --report <file> --key <file> [--root <dir>]
//
// touched: the paths a commit changed against its first parent that the map reads as high-risk and no
//   oracle stands in for (`write: oracle`), one per line; nothing when it needs no verifier.
// sign: reads a verifier report (plugin/agents/verifier.md's output contract) and, only when its first
//   non-empty line is the one `VERDICT: VERIFIED`, its TARGET names the full commit, and its PROBES ran at least
//   one probe and every one held, writes `.balance/attestations/devanity-ci-<12>.json` =
//   {"commit":"<sha>","attests":"verified"} and signs it beside itself with `ssh-keygen -Y sign -n
//   balance`, the format Balance's `software.verification.high-risk-attested` verifies. The key is
//   ed25519 or refused; it is read by ssh-keygen alone and only its fingerprint is printed. A
//   statement, signature or `.balance` entry that exists, a link included, is never written over,
//   through or removed. Exit 0 written, 2 refused.
//
// deferred: the report is the verifier's own output in the CI job that ran the commit's code, so a
// merged commit that forges it is signed; the human merge is what bounds that, until the verifier
// runs where the commit's code cannot reach its output.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const [cmd, ...args] = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : null; };
const root = resolve(opt('--root') || process.cwd());
const refuse = (m) => { process.stderr.write(`devanity-attest: ${m}\n`); process.exit(2); };
const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });

function fullCommit(sha) {
  if (!/^[0-9a-f]{40}$/.test(String(sha || ''))) refuse(`--commit must be a full 40-hex commit, not '${sha}'`);
  // The object itself, not what it peels to: a tag's id names a tag.
  if (git('cat-file', '-t', sha).stdout.trim() !== 'commit') refuse(`${sha} is no commit of ${root}`);
  return sha;
}

function rulesModule() {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const dir of [opt('--plugin-dir'), process.env.DEVANITY_PLUGIN_DIR, resolve(here, '..')].filter(Boolean)) {
    const file = join(resolve(dir), 'hooks', 'devanity-rules.js');
    if (existsSync(file)) return createRequire(import.meta.url)(file);
  }
  refuse('hooks/devanity-rules.js not found: pass --plugin-dir');
}

function touched() {
  const sha = fullCommit(opt('--commit'));
  const mod = rulesModule();
  const { errors, rules } = mod.loadRules(root);
  if (errors.length) refuse(`devanity.rules.json: ${errors.join('; ')}`);
  // The first parent is the line the commit landed on: a merge names what it brought in, a root commit
  // names everything it holds.
  // The parents the commit records, read from the object: a shallow clone lacks the objects, and a
  // commit whose parent is missing is not a root, so it is refused rather than read as one.
  const parents = git('cat-file', '-p', sha).stdout.split('\n\n')[0].split('\n').filter((l) => l.startsWith('parent ')).map((l) => l.slice(7));
  if (parents.length && git('cat-file', '-e', `${parents[0]}^{commit}`).status !== 0) refuse(`${sha}'s parent ${parents[0]} is not in this clone: fetch the whole history`);
  const hasParent = parents.length > 0;
  const r = hasParent
    ? git('diff', '--name-only', '--no-renames', '-z', `${sha}^1`, sha)
    : git('ls-tree', '-r', '--name-only', '-z', sha);
  if (r.status !== 0) refuse(`git could not list ${sha}: ${r.stderr.trim()}`);
  const paths = r.stdout.split('\0').filter(Boolean);
  for (const p of mod.unprobedPaths(rules, paths)) process.stdout.write(`${p}\n`);
}

// The report's own word: its first non-empty line is the verdict and no other line says one, so a
// quoted `VERDICT:` inside a finding neither adds one nor stands in for it.
function readReport(file, sha) {
  let text;
  try { if (!statSync(file).isFile() || statSync(file).size > 1 << 20) throw new Error('not a file under 1 MiB'); text = readFileSync(file, 'utf8'); }
  catch (e) { refuse(`report ${file} could not be read: ${e.message}`); }
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const verdicts = lines.filter((l) => /^\s*VERDICT\s*:/.test(l));
  const first = lines.find((l) => l.trim() !== '');
  if (verdicts.length !== 1 || first !== verdicts[0]) refuse('the report must open with its one VERDICT line');
  if (!/^\s*VERDICT\s*:\s*VERIFIED\s*$/.test(first)) refuse(`the verifier did not say VERIFIED: ${first.trim()}`);
  const targets = lines.filter((l) => /^\s*TARGET\s*:/.test(l));
  if (targets.length !== 1 || !new RegExp(`(^|[^0-9a-fA-F])${sha}([^0-9a-fA-F]|$)`).test(targets[0])) refuse(`the report's TARGET does not name ${sha}`);
  const probes = lines.filter((l) => /^\s*PROBES\s*:/.test(l));
  // Whole numbers small enough to compare exactly, ended by a space or the line: `1/1.5`, `1/1,5`,
  // `3/3/0` are no count.
  const m = probes.length === 1 ? /^\s*PROBES\s*:\s*([0-9]{1,6})\s*\/\s*([0-9]{1,6})(?=\s|$)/.exec(probes[0]) : null;
  if (!m || +m[1] < 1) refuse('VERIFIED with no probe run is the author\'s word, not the verifier\'s: nothing to sign');
  if (+m[2] !== +m[1]) refuse(`a probe broke a claim (${m[2]} of ${m[1]} held) under VERIFIED: the report contradicts itself`);
}

function keygen(a, input) { return spawnSync('ssh-keygen', a, { encoding: 'utf8', input }); }

function sign() {
  const sha = fullCommit(opt('--commit'));
  const reportFile = opt('--report'); const keyFile = opt('--key');
  if (!reportFile || !keyFile) refuse('sign needs --report and --key');
  readReport(reportFile, sha);
  if (!existsSync(keyFile)) refuse(`no key at ${keyFile}`);
  const pub = keygen(['-y', '-f', keyFile]);
  if (pub.error) refuse(`ssh-keygen could not run: ${pub.error.message}`);
  if (pub.status !== 0) refuse('the key could not be read (ssh-keygen -y failed)');
  if (!/^ssh-ed25519 /.test(pub.stdout)) refuse('the key is not ed25519, the only kind Balance verifies');
  // Every entry on the way is read as itself, never through a link: a link committed to main would
  // otherwise choose where the key's job writes, or what it removes.
  const entry = (p) => { try { return lstatSync(p); } catch { return null; } };
  for (const dir of [join(root, '.balance'), join(root, '.balance', 'attestations')]) {
    const e = entry(dir);
    if (e && !e.isDirectory()) refuse(`${dir} is not a directory of this repository (a link or a file)`);
  }
  const statement = join(root, '.balance', 'attestations', `devanity-ci-${sha.slice(0, 12)}.json`);
  if (entry(statement) || entry(`${statement}.sig`)) refuse(`${statement} or its .sig exists; a statement is never written over`);
  const made = [join(root, '.balance'), dirname(statement)].filter((d) => !entry(d));
  mkdirSync(dirname(statement), { recursive: true });
  writeFileSync(statement, `{"commit":"${sha}","attests":"verified"}\n`, { flag: 'wx' });
  const s = keygen(['-q', '-Y', 'sign', '-n', 'balance', '-f', keyFile, statement]);
  const sig = entry(`${statement}.sig`);
  if (s.status !== 0 || !sig || !sig.isFile()) {
    // Both were absent before this run, so what is there now is its own.
    rmSync(statement, { force: true }); rmSync(`${statement}.sig`, { force: true });
    for (const d of made.reverse()) { try { rmdirSync(d); } catch { /* not empty: not only ours */ } }
    refuse('ssh-keygen -Y sign failed; nothing was written');
  }
  const fp = keygen(['-l', '-f', keyFile]).stdout.trim().split(/\s+/)[1] || '?';
  process.stdout.write(`${statement.slice(root.length + 1)}\nsigned by ${fp}\n`);
}

if (cmd === 'touched') touched();
else if (cmd === 'sign') sign();
else refuse('usage: devanity-attest.mjs touched|sign --commit <sha> [...]');
