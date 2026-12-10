// Tests for plugin/scripts/devanity-attest.mjs: which paths of a merged commit need the verifier,
// and the signed statement written only from a verifier's report that ran probes. node:test; the
// keys are made here, for this run, and never leave the temp directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, lstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ATTEST = join(root, 'plugin', 'scripts', 'devanity-attest.mjs');
const hasKeygen = spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error == null;

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-attest-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });
let n = 0;
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const commit = (cwd, files, msg) => {
  for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(cwd, rel)), { recursive: true }); writeFileSync(join(cwd, rel), text); }
  git(cwd, 'add', '-A'); git(cwd, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', msg);
  return git(cwd, 'rev-parse', 'HEAD').stdout.trim();
};
const run = (args, opts = {}) => {
  const r = spawnSync(process.execPath, [ATTEST, ...args], { encoding: 'utf8', ...opts });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const RULES = JSON.stringify({
  version: 1,
  paths: {
    'src/**': { tier: 'high-risk' },
    'gen/**': { tier: 'high-risk', write: 'oracle', check: 'true' },
    'docs/**': { tier: 'trivial' },
  },
});
function repo() {
  const dir = join(temp, `repo${++n}`); mkdirSync(dir);
  git(dir, 'init', '-q');
  const base = commit(dir, { 'devanity.rules.json': RULES, 'src/a.js': '1\n', 'gen/g.js': '1\n', 'docs/d.md': 'x\n' }, 'base');
  return { dir, base };
}
function key(type = 'ed25519') {
  const file = join(temp, `key${++n}`);
  const r = spawnSync('ssh-keygen', ['-q', '-t', type, '-N', '', '-C', 'test', '-f', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return file;
}
const report = (sha, { verdict = 'VERIFIED', probes = '3/3', extra = '' } = {}) => [
  `VERDICT: ${verdict}`, `TARGET: commit ${sha} on main`, '', 'REQUIREMENTS:', '- R1 — SATISFIED', '',
  `PROBES: ${probes} — boundary, empty input, survived`, '', 'BASIS:', '- every obligation held', extra, '',
].join('\n');
const write = (text) => { const f = join(temp, `report${++n}.txt`); writeFileSync(f, text); return f; };
const statementOf = (dir, sha) => join(dir, '.balance', 'attestations', `devanity-ci-${sha.slice(0, 12)}.json`);

test('touched names the high-risk paths of a commit that no oracle stands in for, and only those', () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n', 'gen/g.js': '2\n', 'docs/d.md': 'y\n' }, 'change');
  const r = run(['touched', '--root', dir, '--commit', sha]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), ['src/a.js']);
});

test('touched prints nothing for a commit that leaves every high-risk path alone', () => {
  const { dir } = repo();
  const sha = commit(dir, { 'docs/d.md': 'y\n' }, 'docs');
  const r = run(['touched', '--root', dir, '--commit', sha]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), '');
});

test('touched reads a commit against its first parent, so a merge names what it brought in', () => {
  const { dir, base } = repo();
  git(dir, 'checkout', '-qb', 'side');
  commit(dir, { 'src/b.js': '1\n' }, 'side');
  git(dir, 'checkout', '-q', '-');
  commit(dir, { 'docs/d.md': 'z\n' }, 'main');
  git(dir, '-c', 'user.email=a@b', '-c', 'user.name=a', 'merge', '-q', '--no-ff', '-m', 'merge', 'side');
  const sha = git(dir, 'rev-parse', 'HEAD').stdout.trim();
  assert.notEqual(sha, base);
  const r = run(['touched', '--root', dir, '--commit', sha]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n'), ['src/b.js']);
});

test('touched refuses what names no commit, instead of reading it as touching nothing', () => {
  const { dir } = repo();
  const r = run(['touched', '--root', dir, '--commit', 'f'.repeat(40)]);
  assert.notEqual(r.code, 0);
});

test('sign writes the statement Balance reads and a signature its verifier accepts', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const k = key();
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', k]);
  assert.equal(r.code, 0, r.err);
  const file = statementOf(dir, sha);
  assert.equal(readFileSync(file, 'utf8'), `{"commit":"${sha}","attests":"verified"}\n`);
  const pub = readFileSync(`${k}.pub`, 'utf8').trim();
  const allowed = join(temp, `allowed${++n}`); writeFileSync(allowed, `devanity-ci ${pub}\n`);
  const v = spawnSync('ssh-keygen', ['-Y', 'verify', '-f', allowed, '-I', 'devanity-ci', '-n', 'balance', '-s', `${file}.sig`],
    { input: readFileSync(file), encoding: 'utf8' });
  assert.equal(v.status, 0, v.stderr + v.stdout);
  // What it prints names the key by its fingerprint, never by its bytes.
  const secret = readFileSync(k, 'utf8');
  const body = secret.split('\n').filter((l) => l && !l.startsWith('-----'))[0];
  assert.ok(!(r.out + r.err).includes(body));
  assert.match(r.out, /SHA256:/);
});

const refusals = [
  ['a verdict other than VERIFIED', (sha) => report(sha, { verdict: 'FAILED' })],
  ['VERIFIED with no probe run', (sha) => report(sha, { probes: '0/0' })],
  ['VERIFIED with no PROBES line', (sha) => report(sha).replace(/^PROBES:.*$/m, '')],
  ['a probe that broke a claim under VERIFIED', (sha) => report(sha, { probes: '3/2' })],
  ['a report about another commit', (sha) => report('a'.repeat(40)).replace('a'.repeat(40), sha.slice(0, 12))],
  ['a second VERDICT line further down', (sha) => report(sha, { extra: 'VERDICT: FAILED' })],
  ['a VERDICT line that is not the first heading', (sha) => `note\n${report(sha)}`],
];
for (const [what, make] of refusals) {
  test(`sign refuses ${what}, and writes nothing`, { skip: !hasKeygen && 'no ssh-keygen' }, () => {
    const { dir } = repo();
    const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
    const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(make(sha)), '--key', key()]);
    assert.notEqual(r.code, 0, r.out);
    assert.ok(!existsSync(statementOf(dir, sha)));
    assert.ok(!existsSync(`${statementOf(dir, sha)}.sig`));
  });
}

test('sign refuses a commit given short, or not in the repository', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const k = key();
  assert.notEqual(run(['sign', '--root', dir, '--commit', sha.slice(0, 12), '--report', write(report(sha)), '--key', k]).code, 0);
  const other = 'b'.repeat(40);
  assert.notEqual(run(['sign', '--root', dir, '--commit', other, '--report', write(report(other)), '--key', k]).code, 0);
});

test('sign never writes over a statement that exists: its bytes may be what someone signed', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const file = statementOf(dir, sha);
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'theirs\n');
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', key()]);
  assert.notEqual(r.code, 0);
  assert.equal(readFileSync(file, 'utf8'), 'theirs\n');
  assert.ok(!existsSync(`${file}.sig`));
});

test('sign refuses a key Balance does not verify (only ed25519), and leaves no statement', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', key('ecdsa')]);
  assert.notEqual(r.code, 0);
  assert.ok(!existsSync(statementOf(dir, sha)));
});

test('sign with no key refuses, and leaves no statement behind', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', join(temp, 'absent')]);
  assert.notEqual(r.code, 0);
  assert.ok(!existsSync(statementOf(dir, sha)));
});

test('sign never writes beside a signature that exists alone, nor removes it', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const sig = `${statementOf(dir, sha)}.sig`;
  mkdirSync(dirname(sig), { recursive: true }); writeFileSync(sig, 'theirs\n');
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', key()]);
  assert.notEqual(r.code, 0);
  assert.equal(readFileSync(sig, 'utf8'), 'theirs\n');
  assert.ok(!existsSync(statementOf(dir, sha)));
});

// The workflow template (plugin/templates/devanity-attest.yml), read as text: the key's whole path.
const yml = readFileSync(join(root, 'plugin', 'templates', 'devanity-attest.yml'), 'utf8');
const jobs = (() => {
  const body = yml.slice(yml.search(/^jobs:\s*$/m));
  const out = {}; let name = null;
  for (const line of body.split('\n').slice(1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) { name = m[1]; out[name] = ''; } else if (name) out[name] += `${line}\n`;
  }
  return out;
})();

test('the attest workflow runs only on a push to main, and grants nothing by default', () => {
  const on = /^on:\s*\n((?: .*\n)+)/m.exec(yml)[1];
  assert.match(on, /^ {2}push:\s*\n {4}branches:\s*\[main\]\s*$/m);
  assert.doesNotMatch(on, /pull_request|workflow_dispatch|workflow_run|schedule/);
  assert.match(yml, /^permissions:\s*\{\}\s*$/m);
});

test('the key is named in one job only, behind the attest environment, which runs none of the repository\'s code', () => {
  const holders = Object.keys(jobs).filter((j) => jobs[j].includes('DEVANITY_ATTEST_KEY'));
  assert.deepEqual(holders, ['sign']);
  const sign = jobs.sign;
  assert.match(sign, /^ {4}environment:\s*attest\s*$/m);
  assert.match(sign, /^ {4}needs:\s*verify\s*$/m);
  assert.doesNotMatch(sign, /\b(npm|npx|pnpm|yarn|make|claude|python3?|bash|sh)\s/, 'no build or test tool runs where the key is');
  for (const m of sign.matchAll(/\bnode\s+(\S+)/g)) assert.equal(m[1], '"$RUNNER_TEMP/devanity/plugin/scripts/devanity-attest.mjs"');
  assert.match(sign, /devanity-attest\.mjs" sign --commit "\$GITHUB_SHA"/);
  for (const m of sign.matchAll(/git add\b(.*)$/gm)) assert.equal(m[1].trim(), '-- .balance/attestations');
  assert.doesNotMatch(sign, /secrets\.(?!DEVANITY_ATTEST_KEY\b)/, 'no other secret reaches the key\'s job');
});

test('the job that runs the repository\'s code holds no key and cannot write', () => {
  assert.doesNotMatch(jobs.verify, /DEVANITY_ATTEST_KEY|environment:/);
  assert.match(jobs.verify, /^ {6}contents:\s*read\s*$/m);
  assert.doesNotMatch(jobs.verify, /:\s*write\s*$/m);
  assert.match(jobs.verify, /persist-credentials:\s*false/);
});

test('a failure opens an issue and reverts nothing', () => {
  const f = jobs['report-failure'];
  assert.match(f, /^ {4}if:\s*failure\(\)\s*$/m);
  assert.match(f, /^ {6}issues:\s*write\s*$/m);
  assert.doesNotMatch(yml, /git revert|git reset|--force|-f\s+origin/);
});

// Round 2 of the verifier: what is already there is read as an entry, never through it.
const linked = (dir, sha, suffix, target) => {
  const at = `${statementOf(dir, sha)}${suffix}`;
  mkdirSync(dirname(at), { recursive: true }); symlinkSync(target, at);
  return at;
};
test('sign refuses a signature entry that is a link, and neither follows nor removes it', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  for (const target of [join(temp, `gone${++n}`, 'x.sig'), join(temp, `outside${++n}.sig`)]) {
    const { dir } = repo();
    const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
    const at = linked(dir, sha, '.sig', target);
    const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', key()]);
    assert.notEqual(r.code, 0, r.out);
    assert.ok(lstatSync(at).isSymbolicLink(), 'the entry that was there is still there');
    assert.ok(!existsSync(target), 'nothing was written where the link points');
    assert.ok(!existsSync(statementOf(dir, sha)));
  }
});

test('sign refuses an attestations directory that leads out of the repository', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  for (const linkAt of ['.balance', '.balance/attestations']) {
    const { dir } = repo();
    const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
    const outside = join(temp, `out${++n}`); mkdirSync(outside);
    mkdirSync(dirname(join(dir, linkAt)), { recursive: true }); symlinkSync(outside, join(dir, linkAt));
    const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', key()]);
    assert.notEqual(r.code, 0, `${linkAt}: ${r.out}`);
    assert.deepEqual(readdirSync(outside), [], `${linkAt}: nothing written outside`);
  }
});

test('sign reads a TARGET whose commit runs on into more hex, in either case, as another commit', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  for (const tail of ['ABCDEF', 'abcdef']) {
    const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha).replace(sha, `${sha}${tail}`)), '--key', key()]);
    assert.notEqual(r.code, 0, tail);
  }
  assert.ok(!existsSync(statementOf(dir, sha)));
});

test('the verifier\'s claims come from the merged commit, never from text that can change after the merge', () => {
  assert.doesNotMatch(yml, /\/pulls\b|pull-requests:|event\.pull_request|pr-body/);
  assert.match(jobs.verify, /git log -1 --format=%B "\$GITHUB_SHA"/);
});

// Round 3 of the verifier.
test('a tag that points at a commit is not the commit: touched and sign refuse its id', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  git(dir, '-c', 'user.email=a@b', '-c', 'user.name=a', 'tag', '-a', 'v1', '-m', 'v1');
  const tag = git(dir, 'rev-parse', 'v1').stdout.trim();
  assert.notEqual(tag, sha);
  assert.notEqual(run(['touched', '--root', dir, '--commit', tag]).code, 0);
  assert.notEqual(run(['sign', '--root', dir, '--commit', tag, '--report', write(report(tag)), '--key', key()]).code, 0);
  assert.ok(!existsSync(join(dir, '.balance')));
});

test('a PROBES count that is not a plain whole number, or too large to compare exactly, is refused', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  for (const probes of ['9007199254740993/9007199254740992', '1/1.5', '1.5/1', '3/3x', '1/1,5', '3/3/0', '1/1²', '1/1٣', '1/1-0', '3/3:1']) {
    const { dir } = repo();
    const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
    const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha, { probes })), '--key', key()]);
    assert.notEqual(r.code, 0, probes);
    assert.ok(!existsSync(join(dir, '.balance')), probes);
  }
});

test('a sign that fails leaves no directory it made behind', { skip: !hasKeygen && 'no ssh-keygen' }, () => {
  const { dir } = repo();
  const sha = commit(dir, { 'src/a.js': '2\n' }, 'change');
  const k = key();
  // An ssh-keygen that reads keys as the real one does and fails only to sign.
  const real = spawnSync('sh', ['-c', 'command -v ssh-keygen'], { encoding: 'utf8' }).stdout.trim();
  const bin = join(temp, `bin${++n}`); mkdirSync(bin);
  writeFileSync(join(bin, 'ssh-keygen'), `#!/bin/sh\ncase " $* " in *" -Y "*) exit 1;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const r = run(['sign', '--root', dir, '--commit', sha, '--report', write(report(sha)), '--key', k], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.notEqual(r.code, 0);
  assert.ok(!existsSync(join(dir, '.balance')));
});

test('touched refuses a commit whose recorded parent is not in the clone, instead of reading it as a root', () => {
  const { dir } = repo();
  commit(dir, { 'docs/d.md': 'y\n' }, 'docs');
  const shallow = join(temp, `shallow${++n}`);
  assert.equal(git(temp, 'clone', '-q', '--depth', '1', `file://${dir}`, shallow).status, 0);
  const sha = git(shallow, 'rev-parse', 'HEAD').stdout.trim();
  const r = run(['touched', '--root', shallow, '--commit', sha]);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.out, '');
});
