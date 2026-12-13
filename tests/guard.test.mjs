// Tests for hooks/devanity-guard.js (PreToolUse) and the `/devanity decide|pending` handlers of
// hooks/devanity-mode.js. Every guard case spawns the hook as a child process against a temporary
// git repository carrying a devanity.rules.json, with a temporary CLAUDE_CONFIG_DIR.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, linkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hooksDir = join(root, 'plugin', 'hooks');
const GUARD = join(hooksDir, 'devanity-guard.js');
const MODE = join(hooksDir, 'devanity-mode.js');
const ledger = require(join(hooksDir, 'devanity-ledger.js'));
// The guard's real ceiling: the host kills a PreToolUse hook past this (plugin/hooks/hooks.json).
// A time assertion that claims "inside the hook budget" measures against it, not a tighter guess:
// the costliest hostile input below reads in ~0.9 s idle, and a quadratic reader would take minutes.
const HOOK_BUDGET_MS = 1000 * JSON.parse(readFileSync(join(hooksDir, 'hooks.json'), 'utf8')).hooks.PreToolUse[0].hooks[0].timeout;

const RULES = {
  version: 1,
  defaults: { tier: 'normal', authority: 'commit' },
  paths: { 'billing/**': { tier: 'high-risk' }, 'docs/**': { tier: 'trivial' } },
  autonomy: { authority: 'commit', 'high-risk': 'queue', irreversible: 'queue' },
};

let temp;
before(() => { temp = mkdtempSync(join(tmpdir(), 'devanity-guard-')); });
after(() => { rmSync(temp, { recursive: true, force: true }); });

let n = 0;
function freshDir(name) { const d = join(temp, `${name}-${++n}`); mkdirSync(d, { recursive: true }); return d; }
function repo({ rules = RULES, git = true } = {}) {
  const d = freshDir('repo');
  if (git) spawnSync('git', ['init', '-q'], { cwd: d });
  mkdirSync(join(d, 'billing'), { recursive: true }); mkdirSync(join(d, 'src'), { recursive: true });
  writeFileSync(join(d, 'billing', 'x.py'), 'a\n'); writeFileSync(join(d, 'src', 'x.py'), 'a\n');
  if (rules !== null) writeFileSync(join(d, 'devanity.rules.json'), typeof rules === 'string' ? rules : JSON.stringify(rules));
  return d;
}
function baseEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['DEVANITY_AUTONOMOUS', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED', 'CI', 'CLAUDE_CONFIG_DIR', 'DEVANITY_AUTHORITY', 'DEVANITY_GUARDS']) delete env[k];
  env.HOME = temp; env.USERPROFILE = temp; env.CLAUDE_CONFIG_DIR = freshDir('cfg');
  return { ...env, ...extra };
}

function run(script, { input = '', env = baseEnv(), cwd = temp, holdStdin = false, timeoutMs = 4000 } = {}) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script], { env, cwd, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; }); child.stderr.on('data', (c) => { stderr += c; });
    const killer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code, signal) => { clearTimeout(killer); done({ code, signal, stdout, stderr, ms: Date.now() - started }); });
    if (input !== null) { child.stdin.on('error', () => {}); if (input) child.stdin.write(input); if (!holdStdin) child.stdin.end(); }
  });
}

const sid = 'sess-1';
const edit = (cwd, file, extra = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_input: { file_path: join(cwd, file), old_string: 'a', new_string: 'b' }, ...extra });
const bash = (cwd, command, extra = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Bash', tool_input: { command }, ...extra });
const prompt = (cwd, text) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd, prompt: text });
const events = (cwd) => ledger.read(cwd, 'events');
const lastAuthority = (cwd) => events(cwd).filter((e) => e.authority).at(-1).authority;

// Marks are the identifiers a person acts on (path, decision id, needed authority), never the
// surrounding prose: rewording a message is not a regression.
function assertBlocked(r, ...marks) {
  assert.equal(r.code, 2, `expected exit 2, got ${r.code}; stderr: ${r.stderr}`);
  for (const m of marks) assert.ok(r.stderr.includes(m), `stderr lacks "${m}":\n${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(out.hookSpecificOutput.permissionDecisionReason, r.stderr.trimEnd());
}
function assertAllowed(r) { assert.equal(r.code, 0, `expected allow, got ${r.code}: ${r.stderr}`); assert.equal(r.stdout, ''); }

describe('guard: file tools (a)', () => {
  test('Edit on a high-risk path blocks; the message names path, rule and the allow command', async () => {
    const d = repo();
    const r = await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d });
    assertBlocked(r, 'billing/x.py', '/devanity allow billing/**');
    const ev = events(d);
    assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'blocked'); assert.equal(ev[0].path, 'billing/x.py'); assert.equal(ev[0].rule.glob, 'billing/**');
    for (const tool of ['Write', 'MultiEdit', 'NotebookEdit']) {
      const key = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
      const rr = await run(GUARD, { input: JSON.stringify({ session_id: sid, cwd: d, tool_name: tool, tool_input: { [key]: join(d, 'billing/x.py') } }), cwd: d });
      assert.equal(rr.code, 2, `${tool} must block too`);
    }
    assertAllowed(await run(GUARD, { input: edit(d, 'src/x.py'), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, '../outside.py'), cwd: d }));
  });

  test('after /devanity decide via the mode hook the same Edit is allowed (b)', async () => {
    const d = repo();
    let m = await run(MODE, { input: prompt(d, '/devanity decide D-billing prorate'), cwd: d });
    assert.equal(m.code, 0);
    assert.ok(m.stdout.includes('not a known decision') && m.stdout.includes('--path'), `an unknown id without --path must be refused: ${m.stdout}`);
    assert.equal(ledger.decisions(d).length, 0);
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, 'still blocked');
    m = await run(MODE, { input: prompt(d, '/devanity decide D-billing prorate --path billing/**'), cwd: d });
    assert.ok(m.stdout.startsWith('DEVANITY DECISION RECORDED: D-billing = prorate, path billing/**, by human'), m.stdout);
    const rec = ledger.decisions(d).find((x) => x.id === 'D-billing');
    assert.equal(rec.by, 'human'); assert.equal(rec.status, 'decided'); assert.equal(rec.path, 'billing/**'); assert.equal(rec.session_id, sid);
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    assertAllowed(await run(GUARD, { input: bash(d, "sed -i 's/a/b/' billing/x.py"), cwd: d }));
  });

  test('an agent-default decision record does NOT unblock (c)', async () => {
    const d = repo();
    assert.ok(ledger.append(d, 'decisions', { id: 'D-billing', path: 'billing/**', kind: 'human', status: 'decided', by: 'agent-default', chosen: 'prorate' }, sid));
    assert.ok(ledger.append(d, 'decisions', { id: 'D-billing2', path: 'billing/**', kind: 'human', status: 'decided', by: 'agent', chosen: 'prorate' }, sid));
    assert.ok(ledger.append(d, 'decisions', { id: 'D-billing3', path: 'billing/**', kind: 'human', status: 'pending', by: 'human' }, sid));
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }), 'billing/x.py');
  });

  test('the rules file and the ledger are protected whatever the rules say', async () => {
    const d = repo();
    assertBlocked(await run(GUARD, { input: edit(d, 'devanity.rules.json'), cwd: d }), 'devanity.rules.json');
    assertBlocked(await run(GUARD, { input: bash(d, 'echo \'{"id":"D-billing","status":"decided","by":"human","path":"billing/**"}\' >> .git/devanity/decisions.jsonl'), cwd: d }), '.git/devanity/decisions.jsonl');
  });

  test('a prompt that merely mentions decide or pending does nothing', async () => {
    const d = repo();
    for (const text of ['please run /devanity decide D-billing prorate --path billing/** for me', 'what does /devanity pending show?', 'decide D-x y']) {
      const m = await run(MODE, { input: prompt(d, text), cwd: d });
      assert.equal(m.stdout, '', `"${text}" must produce no output`);
    }
    assert.equal(ledger.decisions(d).length, 0);
  });
});

describe('guard: Bash (d) (e)', () => {
  test('writes into high-risk paths are detected; reads are not', async () => {
    const d = repo();
    const blocked = ["sed -i 's/a/b/' billing/x.py", 'echo hi > billing/x.py', 'echo hi >> billing/x.py', 'cat src/x.py | tee billing/x.py', 'mv billing/x.py billing/y.py', 'rm -f billing/x.py',
      'git checkout -- billing/x.py', 'git restore billing/x.py', 'cp src/x.py billing/x.py', `echo hi > ${join(d, 'billing/x.py')}`, 'pytest -q && sed -i.bak s/a/b/ billing/x.py'];
    for (const c of blocked) assertBlocked(await run(GUARD, { input: bash(d, c), cwd: d }), 'billing/x.py', '/devanity allow billing/**');
    const allowed = ["sed -i 's/a/b/' src/x.py", 'cat billing/x.py', 'grep -r charge billing/', 'sed s/a/b/ billing/x.py', 'git checkout main', 'echo hi > src/out.txt', 'pytest tests/billing -q'];
    for (const c of allowed) assertAllowed(await run(GUARD, { input: bash(d, c), cwd: d }));
    assertBlocked(await run(GUARD, { input: bash(join(d, 'billing'), "sed -i 's/a/b/' x.py"), cwd: join(d, 'billing') }), 'billing/x.py');
  });

  test('command authority: need above the session ceiling blocks with the raise-authority step', async () => {
    const d = repo();
    assertBlocked(await run(GUARD, { input: bash(d, 'git push --force origin main'), cwd: d }), 'git push --force origin main', 'needs authority: merge', 'DEVANITY_AUTHORITY');
    assert.deepEqual(lastAuthority(d), { need: 'merge', have: 'commit' });
    assertAllowed(await run(GUARD, { input: bash(d, 'git push origin main'), cwd: d }));
    assertBlocked(await run(GUARD, { input: bash(d, 'git push origin main'), cwd: d, env: baseEnv({ DEVANITY_AUTHORITY: 'prepare' }) }), 'needs authority: commit');
    assert.deepEqual(lastAuthority(d), { need: 'commit', have: 'prepare' });
    assertAllowed(await run(GUARD, { input: bash(d, 'terraform apply'), cwd: d, env: baseEnv({ DEVANITY_AUTHORITY: 'deploy' }) }));
    const r = await run(GUARD, { input: bash(d, 'terraform apply'), cwd: d, env: baseEnv({ DEVANITY_AUTHORITY: 'deploy', DEVANITY_AUTONOMOUS: '1' }) });
    assertBlocked(r, 'needs authority: deploy');
    assert.deepEqual(lastAuthority(d), { need: 'deploy', have: 'commit' }, 'an autonomous session is capped at commit whatever the env says');
    assertAllowed(await run(GUARD, { input: bash(d, 'git push origin main'), cwd: d, env: baseEnv({ DEVANITY_AUTONOMOUS: '1' }) }));
    const ev = events(d).filter((e) => e.command);
    assert.ok(ev.every((e) => e.kind === 'blocked' && e.authority.need), JSON.stringify(ev));
  });
});

describe('guard: a block shows why the path is guarded', () => {
  test('the path\'s purpose and invariants ride the block; a path with nothing to say adds no line', async () => {
    const d = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'high-risk', purpose: 'charges and refunds', invariants: ['amounts are integer cents', 'a refund never exceeds its charge'] }, 'ops/**': { tier: 'high-risk' } } } });
    const r = await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d });
    assertBlocked(r, 'charges and refunds', 'amounts are integer cents', 'a refund never exceeds its charge');
    mkdirSync(join(d, 'ops'), { recursive: true }); writeFileSync(join(d, 'ops', 'x.sh'), 'a\n');
    const bare = await run(GUARD, { input: edit(d, 'ops/x.sh'), cwd: d });
    assert.equal(bare.code, 2);
    assert.ok(!/invariant|purpose/i.test(bare.stderr), `a path that declares nothing gets no empty reason line:\n${bare.stderr}`);
  });
});

describe('guard: the next step names what can actually raise the authority', () => {
  const nextStep = (r) => r.stderr.split('\n').find((l) => l.includes('Next step')) || '';
  test('attended: defaults.authority; autonomous: autonomy.authority up to commit, nothing for merge or deploy', async () => {
    const d = repo();
    const attended = nextStep(await run(GUARD, { input: bash(d, 'git push --force origin main'), cwd: d }));
    assert.ok(attended.includes('DEVANITY_AUTHORITY') && attended.includes('defaults.authority') && !attended.includes('autonomy'), attended);
    const prepare = baseEnv({ DEVANITY_AUTONOMOUS: '1', DEVANITY_AUTHORITY: 'prepare' });
    const raisable = nextStep(await run(GUARD, { input: bash(d, 'git push origin main'), cwd: d, env: prepare }));
    assert.ok(raisable.includes('autonomy.authority') && !raisable.includes('defaults.authority'), raisable);
    const never = nextStep(await run(GUARD, { input: bash(d, 'gh pr merge 12'), cwd: d, env: baseEnv({ DEVANITY_AUTONOMOUS: '1' }) }));
    assert.ok(never.includes('never available to an autonomous session'), never);
    assert.ok(!never.includes('DEVANITY_AUTHORITY') && !never.includes('autonomy.authority'), `no field raises merge unattended: ${never}`);
  });
});

describe('guard: honest-error holes closed (SPEC §0.5)', () => {
  test('a human "no" in any common spelling is recorded as a rejection and authorizes nothing', async () => {
    for (const answer of ['no', 'reject', 'não', 'deny', 'nope', 'rejeitar', 'Rejeito.', 'negado', 'No!', 'no way', 'decline', 'nope!!']) {
      const d = repo();
      const m = await run(MODE, { input: prompt(d, `/devanity decide D-billing ${answer} --path billing/**`), cwd: d });
      assert.ok(m.stdout.includes('REJECTED'), `"${answer}" must read as a rejection: ${m.stdout}`);
      const rec = ledger.decisions(d).find((x) => x.id === 'D-billing');
      assert.equal(rec.status, 'rejected'); assert.equal(rec.by, 'human');
      assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, `after "${answer}" the edit stays blocked`);
      assert.equal(ledger.pendingDecisions(d).length, 0, 'a rejection answers the pending question');
    }
  });

  test('merge and push in any spelling need their authority; git commit needs commit', async () => {
    const d = repo();
    const prepare = baseEnv({ DEVANITY_AUTHORITY: 'prepare' });
    for (const [cmd, need] of [['gh pr merge 12 --squash --admin', 'merge'], ['git -C . push origin HEAD', 'commit'], ['git -c user.name=x push', 'commit'], ['git commit -am x', 'commit'], ['git -C sub merge main', 'merge']]) {
      assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d, env: prepare }), `needs authority: ${need}`);
    }
    assertBlocked(await run(GUARD, { input: bash(d, 'gh pr merge 12'), cwd: d, env: baseEnv({ DEVANITY_AUTONOMOUS: '1' }) }), 'needs authority: merge', 'never available to an autonomous session');
    assertAllowed(await run(GUARD, { input: bash(d, 'git status && git log -1'), cwd: d, env: prepare }));
  });

  // G-013 = cap (P-005) reversed this test's old claim, "unless the change it was given for is still
  // open": a grant tied to an open change now also dies 24 h after it was typed, unless --standing.
  test('a human decision expires: older than 24 h it authorizes nothing, even while the change it was given for is open', async () => {
    const d = repo();
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    const recent = new Date(Date.now() - 23 * 3600 * 1000).toISOString();
    const dir = ledger.ledgerDir(d); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: old, session_id: 'old', id: 'D-old', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**' }) + '\n');
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, 'a 25-hour-old decision no longer authorizes');
    writeFileSync(join(dir, 'contracts.jsonl'), JSON.stringify({ ts: new Date().toISOString(), id: 'C-1', phase: 'EXECUTE' }) + '\n');
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: old, session_id: 'old', id: 'D-old', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', contract: 'C-1' }) + '\n');
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, 'C-1 still open, but 25 h have passed (P-005)');
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: recent, session_id: 'old', id: 'D-old', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', contract: 'C-1' }) + '\n');
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    writeFileSync(join(dir, 'decisions.jsonl'), JSON.stringify({ ts: old, session_id: 'old', id: 'D-old', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', contract: 'C-1', standing: true }) + '\n');
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    const m = await run(MODE, { input: prompt(d, '/devanity decide D-new yes --path billing/**'), cwd: d });
    assert.equal(ledger.decisions(d).find((x) => x.id === 'D-new').contract, 'C-1', 'a decision is tied to the open change');
    assert.ok(m.stdout.includes('C-1'), m.stdout);
  });
});

describe('guard: gate-review fixes (phase V)', () => {
  const at = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
  const seedLedger = (d, rows) => { const dir = ledger.ledgerDir(d); mkdirSync(dir, { recursive: true }); for (const [kind, recs] of Object.entries(rows)) writeFileSync(join(dir, `${kind}.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\n'); };

  test('a decision given for a change stops authorizing when that change closes, even inside 24 h', async () => {
    const d = repo();
    seedLedger(d, {
      contracts: [{ ts: at(2), id: 'C-1', phase: 'EXECUTE' }, { ts: at(1), id: 'C-1', phase: 'DONE' }, { ts: at(0.5), id: 'C-2', phase: 'EXECUTE' }],
      decisions: [{ ts: at(1.5), session_id: 'x', id: 'D-billing', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', contract: 'C-1' }],
    });
    assert.equal((await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d })).code, 2, 'C-1 is closed: its decision authorizes nothing');
  });

  test('autonomous re-queues never overwrite a human decision with the same id, nor each other', async () => {
    const d = repo();
    seedLedger(d, { decisions: [{ ts: at(0.1), session_id: 'x', id: 'D-billing', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/x.py' }] });
    for (const f of ['y.py', 'z.py']) writeFileSync(join(d, 'billing', f), 'a\n');
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    assert.equal((await run(GUARD, { input: edit(d, 'billing/y.py'), cwd: d, env })).code, 2);
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d, env }));
    assert.equal(ledger.decisions(d).find((x) => x.id === 'D-billing').status, 'decided', 'the human record is still the latest for its id');
    assert.equal(ledger.pendingDecisions(d).length, 1, 'the new block is queued under its own id');
    await run(GUARD, { input: edit(d, 'billing/z.py'), cwd: d, env });
    const pending = ledger.pendingDecisions(d);
    assert.equal(new Set(pending.map((x) => x.id)).size, pending.length, 'distinct ids');
    assert.equal(ledger.decisions(d).find((x) => x.id === 'D-billing').status, 'decided');
  });

  test('honest commands are not blocked by look-alike words; the real ones still need their authority', async () => {
    const d = repo();
    for (const cmd of ['cat docs/deploy.md', 'npm install --force', 'rm --force build/x', 'grep -r deploy src', 'echo "-f"']) assertAllowed(await run(GUARD, { input: bash(d, cmd), cwd: d }));
    const prepare = baseEnv({ DEVANITY_AUTHORITY: 'prepare' });
    for (const [cmd, need] of [['./deploy.sh prod', 'deploy'], ['npm run deploy', 'deploy'], ['make deploy', 'deploy'], ['git push --force origin main', 'merge'], ['git push -f origin main', 'merge'], ['git -P push', 'commit'], ['git --git-dir .git push', 'commit'], ['git -C "my dir" push', 'commit']]) {
      assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d, env: prepare }), `needs authority: ${need}`);
    }
  });
});

describe('guard: confirming-gate fixes (phase V)', () => {
  const at = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
  const seedLedger = (d, rows) => { const dir = ledger.ledgerDir(d); mkdirSync(dir, { recursive: true }); for (const [kind, recs] of Object.entries(rows)) writeFileSync(join(dir, `${kind}.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\n'); };

  test('re-deciding an id after its change closed authorizes as the reply says', async () => {
    const d = repo();
    seedLedger(d, {
      contracts: [{ ts: at(2), id: 'C-1', phase: 'EXECUTE' }, { ts: at(1), id: 'C-1', phase: 'DONE' }],
      decisions: [{ ts: at(1.5), session_id: 'x', id: 'D-billing', status: 'decided', by: 'human', chosen: 'yes', path: 'billing/**', contract: 'C-1' }],
    });
    const m = await run(MODE, { input: prompt(d, '/devanity decide D-billing yes --path billing/**'), cwd: d });
    assert.ok(m.stdout.includes('for 24 h'), m.stdout);
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
  });

  test('a command word inside a quoted argument does not need authority; a forced push in any spelling needs merge', async () => {
    const d = repo();
    const prepare = baseEnv({ DEVANITY_AUTHORITY: 'prepare' });
    for (const cmd of ['grep -rn "git push" docs', 'echo "remember to git commit"', "git log --grep='git push'"]) assertAllowed(await run(GUARD, { input: bash(d, cmd), cwd: d, env: prepare }));
    for (const [cmd, need] of [['git push -fu origin main', 'merge'], ['git push origin +main', 'merge'], ['bash deploy.sh', 'deploy'], ['bash -c "git push"', 'commit']]) {
      assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d, env: prepare }), `needs authority: ${need}`);
    }
  });
});

describe('guard: what the shell runs, not what the text says (field report: 5 of 8 blocks were false)', () => {
  test('heredoc bodies, comments, quoted text and look-alike subcommands are data: nothing to block', async () => {
    const d = repo();
    for (const cmd of [
      "cat > docs/ops.md <<'EOF'\nAfter merge, run pnpm deploy:vm.\nEOF",
      "cat > src/ci.yml <<'EOF'\n      - run: git push --force origin verified\nEOF",
      'git fetch origin main && git merge-base origin/main HEAD',
      'node -e "console.log(1)"   # never git push --force here',
      'bash test/static.sh && grep -n "git push --force" src/x.py',
      "git commit -m \"$(cat <<'EOF'\nci: deploy gate; don't git push --force\nEOF\n)\"",
      "cat > docs/ops.md <<'EOF'\nRestore: cp src/x.py billing/x.py\necho hi > billing/x.py\nEOF",
      'grep -n "=> billing/x.py" src/x.py',
      "cat > docs/ops.md <<'EOF'\nRun pnpm deploy:vm.\nEOF\ngit add docs/ops.md && cat docs/ops.md",
      'grep -rn ssh scripts/ deploy',
      'pytest -k eval deploy',
      "cat > x.sh <<'EOF'\ngit push --force\nEOF\nbash -n x.sh",
      'echo "git push --force is banned" && which bash',
      'grep -rln "git push --force" . | head; type zsh',
      'man bash; echo "pnpm deploy:vm"',
      'cp billing/x.py /tmp/x.bak',
      'cp -p billing/x.py src/x.py',
      'source .venv/bin/activate && pytest tests/ -k "deploy or billing" -q',
      '. ~/.nvm/nvm.sh && npm test -- -t "deploy"',
      'eval "$(pyenv init -)" && pytest -k "deploy"',
      'eval "$(conda shell.bash hook)" && conda activate env && pytest -k "deploy or billing"',
      'eval "$(direnv export bash)"; npm test -- -t \'deploy\'',
      'ssh host "rm billing/x.py"',
      "ssh host <<'EOF'\nrm billing/x.py\nEOF",
      'ssh -fN -L 5432:localhost:5432 bastion && git commit -m "fix: git merge conflict"',
      'ssh -T git@github.com; git commit -m "chore: npm publish notes"',
      'docker compose exec -T app bash scripts/test.sh && git commit -m "fix: git merge conflict check"',
      'apt-get install -y bash curl && grep -rn "git merge" docs/',
      'grep -rl "git push --force" scripts/ | xargs grep -L bash',
      "git ls-files '*.sh' | xargs shellcheck -s bash; grep -rn 'git push --force' docs",
      'rsync -avz -e ssh dist/ host:/srv/app/ && git commit -m "release: note git merge order"',
    ]) assertAllowed(await run(GUARD, { input: bash(d, cmd), cwd: d }));
  });

  test('an ssh that runs something from this command counts it raw, for authority only (documented over-read)', async () => {
    const d = repo();
    for (const [cmd, need] of [
      ['ssh host "grep -rn \'git merge\' /srv/app/log"', 'merge'],
      ["git commit -m \"docs: git merge notes\" && ssh host <<'EOF'\nuptime\nEOF", 'merge'],
      ["echo 'git push --force' > s.sh && ssh host bash < s.sh", 'merge'],
      ["ssh host 'cat > /tmp/r.sh' <<'EOF'\ngit push --force\nEOF\nssh host 'bash /tmp/r.sh'", 'merge'],
      ['ssh host -t ./deploy.sh', 'deploy'],
      ["printf 'git push --force\\n' | ssh host", 'merge'],
    ]) assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), `needs authority: ${need}`);
    for (const cmd of ['ssh host "rm billing/x.py"', "ssh host <<'EOF'\nrm billing/x.py\nEOF"]) assertAllowed(await run(GUARD, { input: bash(d, cmd), cwd: d }));
  });

  test('what the shell does run still counts: a later line, a substitution, a script fed to a shell or ssh', async () => {
    const d = repo();
    for (const [cmd, need] of [
      ['cd src\n./deploy.sh prod', 'deploy'],
      ['echo "$(git push --force origin main)"', 'merge'],
      ["cat <<'EOF' | bash\ngit push --force origin main\nEOF", 'merge'],
      ["ssh host <<'EOF'\n./deploy.sh\nEOF", 'deploy'],
      ["bash -c 'npm run deploy'", 'deploy'],
      ['bash -lc "pnpm deploy:vm"', 'deploy'],
      ['if true; then ./deploy.sh; fi', 'deploy'],
      ["cat > run.sh <<'EOF'\n./deploy.sh prod\nEOF\nbash run.sh", 'deploy'],
      ["{ cat <<'EOF'\ngit push --force\nEOF\n} | bash", 'merge'],
      ["(cat <<'EOF'\ngit push --force\nEOF\n) | bash", 'merge'],
      ['echo "git push --force" | bash', 'merge'],
      ["printf 'git push --force\\n' | sh", 'merge'],
      ["git commit -m \"$(cat <<'EOF'\nmsg\nEOF)\" && git push --force", 'merge'],
      ["bash -c \"$(cat <<'EOF'\ngit push --force origin main\nEOF\n)\"", 'merge'],
      ['"bash" -c "git push --force"', 'merge'],
      ["tee x.sh <<'EOF'\n./deploy.sh\nEOF\nbash -o pipefail x.sh", 'deploy'],
      ["cat > x.sh <<'EOF'\n./deploy.sh\nEOF\nbash < x.sh", 'deploy'],
      ["ssh host bash <<'EOF'\ngit push --force\nEOF", 'merge'],
      ...['source x.sh', '. ./x.sh', 'timeout 60 bash x.sh', 'bash -c "$(cat x.sh)"', 'eval "$(cat x.sh)"', 'docker exec -i c bash < x.sh', 'ssh host < x.sh', 'bash <(cat x.sh)']
        .map((run) => [`cat > x.sh <<'EOF'\ngit push --force origin main\nEOF\n${run}`, 'merge']),
      ['echo "git push --force" > p.sh && bash p.sh', 'merge'],
      ['bash <(echo "git push --force")', 'merge'],
      ...['sudo ./deploy.sh', 'FOO=1 ./deploy.sh', 'env FOO=1 ./deploy.sh', 'time ./deploy.sh', 'nohup ./deploy.sh', 'nice -n 5 ./deploy.sh', 'timeout 60 ./deploy.sh', '"./deploy.sh"'].map((cmd) => [cmd, 'deploy']),
      ['"git" push --force', 'merge'],
      ['$(pwd)/deploy.sh prod', 'deploy'],
      ['`pwd`/deploy.sh', 'deploy'],
      ...['stdbuf -oL bash x.sh', 'setsid bash x.sh', 'flock /tmp/l bash x.sh', 'echo x.sh | xargs bash', 'cat x.sh | busybox sh', 'cd scripts && bash x.sh', 'mv x.sh d/ && bash d/x.sh']
        .map((run) => [`cat > ./scripts/x.sh <<'EOF'\ngit push --force origin main\nEOF\n${run}`, 'merge']),
      ...['trap "git push --force" EXIT', 'echo "git push --force" | at now', 'env -S "git push --force"', 'su -c "git push --force"', 'echo "git push --force" | su -c bash', 'git rebase -x "git push --force" main']
        .map((cmd) => [cmd, 'merge']),
      ['command bash -c "git push --force origin main"', 'merge'],
      ['echo "git push --force" | command bash', 'merge'],
      ['xargs "bash" -c "git push --force"', 'merge'],
      ["cat > env.sh <<'EOF'\ngit push --force origin main\nEOF\nsource env.sh", 'merge'],
      ['source <(echo "git push --force")', 'merge'],
      ["bash -eo pipefail -c 'git merge main'", 'merge'],
      ["bash -euxo pipefail -c 'git merge main'", 'merge'],
      ["cat > x.sh <<'EOF'\ngit merge main\nEOF\nbash -euo pipefail x.sh", 'merge'],
      ['eval "$(echo git push --force)"', 'merge'],
      ["cat > x.sh <<'EOF'\ngit push --force origin main\nEOF\neval \"$(cat x.sh)\"", 'merge'],
      ...['bash -c "$(< s.sh)"', 'eval "$(<s.sh)"', 'bash -c "$(sed -n p s.sh)"', "eval \"$(grep -v '^#' s.sh)\""]
        .map((run) => [`cat > s.sh <<'EOF'\ngit merge main\nEOF\n${run}`, 'merge']),
      ["cat > g.py <<'EOF'\nprint('git merge main')\nEOF\neval \"$(python3 g.py)\"", 'merge'],
      ["echo 'git merge main' | (docker exec -i c bash)", 'merge'],
      ['ssh host ./deploy.sh prod', 'deploy'],
      ['ssh -p 22 deploy@host "cd app && ./deploy.sh"', 'deploy'],
      ['ssh host "git push --force origin main"', 'merge'],
      ["ssh host 'bash -s' < <(echo 'git push --force')", 'merge'],
      ["sudo -i <<'EOF'\ngit push --force\nEOF", 'merge'],
      ...["cp /dev/stdin x.sh <<'EOF'\ngit push --force origin main\nEOF\nbash x.sh", "dd of=x.sh <<'EOF'\ngit push --force origin main\nEOF\nbash x.sh"].map((cmd) => [cmd, 'merge']),
      ['(( y = 1 << 2 ))\ngit push --force', 'merge'],
      ['echo $(( 1 << 2 )); git push --force origin main', 'merge'],
      ['n=$(( $(git push --force origin main | wc -l) + 1 ))', 'merge'],
      ['let x=1<<2\ngit merge x', 'merge'],
      ['echo $[1<<2]\ngit merge x', 'merge'],
      ...['./release@v2/deploy.sh', '/opt/app+1/deploy.sh', 'bash ./ops:prod/deploy.sh'].map((cmd) => [cmd, 'deploy']),
      ...['/usr/bin/env bash -c "git push --force origin main"', '/usr/bin/sudo bash -c "git merge main"', 'sudo -iu app bash -c "git merge main"',
        'docker run --rm --platform linux/amd64 img sh -c "git push --force origin main"', 'docker run --env-file .env -m 512m --net host img sh -c "git merge main"',
        'docker exec -itu root app sh -c "git merge main"', 'flock --timeout 5 /tmp/l bash -c "git merge main"'].map((cmd) => [cmd, 'merge']),
      ['xargs -I{} ssh {} "git merge main"', 'merge'],
      ["ssh host 'bash -s' <<'EOF'\ngit push --force\nEOF", 'merge'],
      ["ssh host \"cd /srv && bash\" <<'EOF'\ngit merge main\nEOF", 'merge'],
      ...["ssh host 'bash -s' < x.sh", 'ssh host "sudo bash" < x.sh', "cat x.sh | ssh host 'bash -s'", 'ssh host "$(cat x.sh)"', 'ssh host "$(< x.sh)"',
        'cp x.sh y.sh && ssh host bash < y.sh', 'mv x.sh y.sh && cat y.sh | ssh host bash', 'scp x.sh host:/tmp/ && ssh host bash /tmp/x.sh',
        'ssh host -- bash -s < x.sh', "ssh host 'sudo -i' < x.sh", "ssh host 'bash /dev/stdin' < x.sh", 'ssh host "docker exec -i c sh" < x.sh', 'ssh jump ssh host bash -s < x.sh']
        .map((run) => [`cat > x.sh <<'EOF'\ngit push --force origin main\nEOF\n${run}`, 'merge']),
      ...['cp a.sh b.sh && bash b.sh', 'mv a.sh b.sh && bash b.sh', 'install -m 755 a.sh bin/run && bin/run', 'ln -s a.sh run && ./run']
        .map((run) => [`cat > a.sh <<'EOF'\ngit push --force origin main\nEOF\n${run}`, 'merge']),
    ]) assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), `needs authority: ${need}`);
    for (const cmd of ['true\nrm billing/x.py', "bash <<'EOF'\nrm billing/x.py\nEOF", 'echo "$(rm billing/x.py)"', 'cp src/x.py billing/x.py', 'cp -t billing/ src/x.py', 'install -m 644 src/x.py billing/x.py', 'mv billing/x.py src/x.py',
      'cp src/x.py billing', 'mv src/x.py billing/', 'mv src/x.py billing', 'rm billing/x.py; cp a -t', 'install src/x.py billing/x.py -m 644', 'cp src/x.py billing/x.py -S .bak', 'install src/x.py billing/x.py --owner root', 'cp src/x.py billing/x.py --suffix .bak',
      'echo ' + '"$('.repeat(20) + 'x' + ')"'.repeat(20) + '; rm billing/x.py']) {
      assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), 'billing/x.py');
    }
    assertBlocked(await run(GUARD, { input: bash(d, 'cp -r src billing'), cwd: d }), 'billing/src');
  });
});

describe('guard: the shell reader stays inside the hook budget', () => {
  test('deep nesting, long chains, repeated heredocs and option runs: an answer in time, never a throw', { timeout: 30000 }, () => {
    const rules = require(join(hooksDir, 'devanity-rules.js'));
    const loaded = rules.parseRules(JSON.stringify(RULES)).rules;
    for (const [cmd, need] of [
      ['echo ' + '"$('.repeat(3000) + 'git push --force origin main' + ')"'.repeat(3000), 'merge'],
      ['eval '.repeat(3000) + 'git push --force', 'merge'],
      ["cat > a.sh <<'E'\nx\nE\n".repeat(4000) + 'git push --force', 'merge'],
      ['x <<< a '.repeat(20000) + '; git push --force origin main', 'merge'],
      ['cat <<E '.repeat(20000) + '\n' + 'E\n'.repeat(20000) + 'git push', 'commit'],
      ['git' + ' --git-dir=a'.repeat(12) + ' push', 'commit'],
      ['git' + ' -c'.repeat(24) + ' push', 'commit'],
      ['git' + ' --git-dir=a'.repeat(40) + ' push', null],   // past 16 global options: no pattern rescans the run
      ['git push x '.repeat(16000), 'commit'],
      ['make a '.repeat(100000), null],
      ['ssh h '.repeat(3000) + 'git push --force origin main', 'merge'],
      ["cat > x.sh <<'E'\n" + 'echo a\n'.repeat(150000) + 'E\n' + 'ssh h<x.sh;'.repeat(600) + '\ngit push --force origin main', 'merge'],
      ['echo "a" | ' + 'ssh h bash | '.repeat(16000) + 'cat; git push --force origin main', 'merge'],
      ['git' + ' -git'.repeat(20000), null],
      [' -c git'.repeat(20000), null],
    ]) {
      const started = Date.now();
      assert.equal(rules.commandAuthority(loaded, cmd), need);
      assert.ok(Date.now() - started < HOOK_BUDGET_MS, `${cmd.slice(0, 30)}…: ${Date.now() - started} ms`);
    }
  });
});

describe('guard: a command naming many guarded paths', () => {
  test('100000 high-risk paths block inside the hook budget: the first 50 decide it', async () => {
    const d = repo();
    const started = Date.now();
    const r = await run(GUARD, { input: bash(d, `rm ${Array.from({ length: 100000 }, (_, k) => `billing/f${k}.py`).join(' ')}`), cwd: d, timeoutMs: 15000 });
    assertBlocked(r, 'billing/f0.py', 'more');
    assert.ok(Date.now() - started < HOOK_BUDGET_MS, `${Date.now() - started} ms`);
  });

  test('300 high-risk paths block in about the time of one: the ledger is located once per run', async () => {
    const d = repo();
    const started = Date.now();
    const r = await run(GUARD, { input: bash(d, `rm ${Array.from({ length: 300 }, (_, k) => `billing/f${k}.py`).join(' ')}`), cwd: d, timeoutMs: 10000 });
    assertBlocked(r, 'billing/f0.py', 'billing/f49.py', '250 more');
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  });
});

describe('guard: enforcement by install origin (f) (g) (h)', () => {
  test('no rules file: everything is normal, nothing blocks, no event', async () => {
    const d = repo({ rules: null });
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    assert.deepEqual(events(d), []);
    assertAllowed(await run(GUARD, { input: bash(d, 'git push --force'), cwd: d }));
    assert.equal(events(d).length, 1, 'built-in command authority still applies as a would_block note');
    assert.equal(events(d)[0].kind, 'would_block');
  });

  test('DEVANITY_GUARDS=off and config.json {"guards": false}: allow, would_block recorded; =on forces blocking', async () => {
    const d = repo();
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d, env: baseEnv({ DEVANITY_GUARDS: 'off' }) }));
    const env = baseEnv(); mkdirSync(join(env.CLAUDE_CONFIG_DIR, 'devanity'), { recursive: true });
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'devanity', 'config.json'), '{"guards": false}');
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d, env }));
    const ev = events(d);
    assert.equal(ev.length, 2); assert.ok(ev.every((e) => e.kind === 'would_block' && e.path === 'billing/x.py'), JSON.stringify(ev));
    const bare = repo({ rules: null });
    assertBlocked(await run(GUARD, { input: bash(bare, 'git push --force'), cwd: bare, env: baseEnv({ DEVANITY_GUARDS: 'on' }) }), 'needs authority: merge');
  });

  test('invalid rules: allow, rules_invalid recorded once per session', async () => {
    const d = repo({ rules: '{"version": 2, "paths": {"billing/**": {"tier": "lethal"}}}' });
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    const ev = events(d);
    assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'rules_invalid'); assert.equal(ev[0].session_id, sid);
    assert.ok(ev[0].errors.some((e) => e.includes('version')));
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py', { session_id: 'other' }), cwd: d }));
    assert.equal(events(d).length, 2, 'a second session records its own notice');
  });

  test('outside git: allow, no crash, nothing recorded', async () => {
    const d = repo({ git: false });
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }));
    assertAllowed(await run(GUARD, { input: bash(d, 'git push --force'), cwd: d }));
    assert.equal(ledger.ledgerDir(d), null);
  });

  test('never hangs: no stdin, EOF-less stdin, garbage, closed stdout → exit 0 within 2s, payload-missing noted', async () => {
    const d = repo();
    for (const opts of [{ input: null }, { input: edit(d, 'billing/x.py'), holdStdin: true }, { input: '{broken' }, { input: '' }]) {
      const r = await run(GUARD, { ...opts, cwd: d });
      assert.equal(r.signal, null, 'the hook had to be killed');
      assert.ok(r.ms < 2000, `took ${r.ms}ms`);
      if (opts.holdStdin) assert.equal(r.code, 2, 'the payload arrived; the guard must still block');
      else { assert.equal(r.code, 0); assert.equal(r.stdout, ''); }
    }
    assert.ok(events(d).some((e) => e.kind === 'guard_payload_missing'), 'a guard that could not read its payload leaves a trace');
    const child = spawn(process.execPath, [GUARD], { env: baseEnv(), cwd: d, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.destroy(); child.stdin.on('error', () => {}); child.stdin.end(edit(d, 'billing/x.py'));
    const code = await new Promise((res) => child.on('close', res));
    assert.equal(code, 2, 'a closed stdout must not turn a block into a crash');
    assert.ok(events(d).some((e) => e.kind === 'blocked' && e.path === 'billing/x.py'));
  });
});

describe('failure paths leave a trace (map invariant for hooks/**)', () => {
  test('errorTrace keeps only an Error class and a hook frame; any other thrown value is its type', () => {
    const rt = require(join(hooksDir, 'devanity-runtime.js'));
    assert.deepEqual(rt.errorTrace({ name: 'sk-live-secret' }), { error: 'object', at: null });
    assert.deepEqual(rt.errorTrace('sk-live-secret'), { error: 'string', at: null });
    assert.deepEqual(rt.errorTrace(null), { error: 'object', at: null });
    const e = new RangeError('sk-live-secret'); e.stack = 'RangeError: sk-live-secret\n    at x (C:\\p\\hooks\\devanity-rules.js:10:3)\n    at y (/p/hooks/devanity-guard.js:170:5)';
    assert.deepEqual(rt.errorTrace(e), { error: 'RangeError', at: 'devanity-rules.js:10' });
  });

  // The error's message can echo what was being parsed (Node prints the start of invalid JSON), and
  // the ledger holds metadata only: the event names the error class and where in the hook, never the text.
  test('a guard or oracle that throws still allows, and records where it failed, never the message', async () => {
    const d = repo();
    const preload = join(freshDir('preload'), 'throw.cjs');
    writeFileSync(preload, `const r = require(${JSON.stringify(join(hooksDir, 'devanity-rules.js'))}); r.loadRules = r.parseRules = () => { throw new TypeError('boom sk-live-secret'); };\n`);
    const withPreload = (script, input) => new Promise((done) => {
      const child = spawn(process.execPath, ['-r', preload, script], { env: baseEnv(), cwd: d, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = ''; child.stdout.on('data', (c) => { stdout += c; });
      child.on('close', (code) => done({ code, stdout }));
      child.stdin.end(input);
    });
    const g = await withPreload(GUARD, edit(d, 'billing/x.py'));
    assert.equal(g.code, 0, 'fail open'); assert.equal(g.stdout, '');
    const stop = JSON.stringify({ hook_event_name: 'Stop', session_id: sid, cwd: d, stop_hook_active: false, last_assistant_message: 'devanity-proof:\n  check: true\n  failed_before: yes\n  passed_after: yes\n  status: VERIFIED\n  pending: 0\n' });
    const o = await withPreload(join(hooksDir, 'devanity-oracle.js'), stop);
    assert.equal(o.code, 0, 'fail open'); assert.equal(o.stdout, '');
    for (const [kind, file] of [['guard_error', 'devanity-guard.js'], ['oracle_error', 'devanity-oracle.js']]) {
      const ev = events(d).find((e) => e.kind === kind);
      assert.ok(ev, `${kind} missing: ${JSON.stringify(events(d))}`);
      assert.equal(ev.error, 'TypeError');
      assert.match(ev.at, new RegExp(`^${file.replace('.', '\\.')}:\\d+$`), `${kind} names the hook frame: ${ev.at}`);
    }
    assert.ok(!JSON.stringify(events(d)).includes('sk-live-secret'), 'the message never reaches the ledger');
  });
});

describe('guard: the principle of a path reaches the writer once (A5)', () => {
  test('an allowed write under a map entry with invariants carries them as additionalContext, once per entry per session; a path with none, and a block, are unchanged', async () => {
    const d = repo({ rules: { ...RULES, paths: { ...RULES.paths, 'src/**': { tier: 'normal', invariants: [{ id: 'P-1', rule: 'events are never renamed', declared: true }, 'no data access here'] } } } });
    writeFileSync(join(d, 'src', 'x.py'), 'a\n');
    let r = await run(GUARD, { input: edit(d, 'src/x.py'), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout).hookSpecificOutput;
    assert.equal(out.hookEventName, 'PreToolUse');
    assert.ok(out.additionalContext.includes('src/**') && out.additionalContext.includes('P-1: events are never renamed') && out.additionalContext.includes('no data access here'), out.additionalContext);
    assert.ok(!('permissionDecision' in out), 'context never decides');
    r = await run(GUARD, { input: edit(d, 'src/x.py'), cwd: d });
    assertAllowed(r);   // the same session saw it: silent
    r = await run(GUARD, { input: JSON.stringify({ ...JSON.parse(edit(d, 'src/y.py')), session_id: 'other' }), cwd: d });
    assert.ok(JSON.parse(r.stdout).hookSpecificOutput.additionalContext.includes('P-1'), 'another session sees it once too');
    assert.equal(events(d).filter((e) => e.kind === 'principle_injected').length, 2);
    writeFileSync(join(d, 'README.md'), 'a\n');
    assertAllowed(await run(GUARD, { input: edit(d, 'README.md'), cwd: d }));   // no entry, no invariants
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }), 'billing/x.py');
  });
});

describe('guard: one writer per area (A4.2)', () => {
  const as = (id) => ({ agent_type: 'devanity:implementer', agent_id: id });
  const child = (d, fields) => ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', parent: 'C-0', agent: 'a1', scope: 'src/**', intent: 'retries', ...fields }, 's1');
  test('a write into the scope an open child change holds blocks every other writer, naming the child and its agent; the holder, a closed child, and a human decision on the path pass', async () => {
    const d = repo();
    ledger.append(d, 'contracts', { id: 'C-0', phase: 'EXECUTE', scope: 'src/** docs/**', intent: 'milestone' }, 's1');
    child(d, {});
    writeFileSync(join(d, 'src', 'x.py'), 'a\n');
    assertBlocked(await run(GUARD, { input: edit(d, 'src/x.py', as('a2')), cwd: d }), 'src/x.py', 'C-1', 'a1');
    assertBlocked(await run(GUARD, { input: edit(d, 'src/x.py'), cwd: d }), 'C-1');   // the main session is another writer too
    assertAllowed(await run(GUARD, { input: edit(d, 'src/x.py', as('a1')), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, 'docs/x.md', as('a2')), cwd: d }));   // outside the held area
    assert.equal(events(d).filter((e) => e.kind === 'blocked' && e.held).length, 2);
    await run(MODE, { input: prompt(d, '/devanity decide D-src fix --path src/x.py'), cwd: d });
    assertAllowed(await run(GUARD, { input: edit(d, 'src/x.py', as('a2')), cwd: d }));
    child(d, { phase: 'DONE' });
    writeFileSync(join(d, 'src', 'y.py'), 'a\n');
    assertAllowed(await run(GUARD, { input: edit(d, 'src/y.py', as('a2')), cwd: d }), 'a closed child holds nothing');
  });
});

describe('guard: roles by agent_type (A1.3)', () => {
  const as = (type) => ({ agent_type: type, agent_id: 'a1' });
  test('the implementer never writes a test file; the oracle-author writes only test files; a human decision on the path lifts either', async () => {
    const d = repo();
    mkdirSync(join(d, 'tests'), { recursive: true }); writeFileSync(join(d, 'tests', 'x.test.js'), 'a\n');
    let r = await run(GUARD, { input: edit(d, 'tests/x.test.js', as('devanity:implementer')), cwd: d });
    assertBlocked(r, 'tests/x.test.js', 'implementer', 'oracle-author', '/devanity allow tests/x.test.js');
    assert.equal(events(d).at(-1).kind, 'blocked'); assert.equal(events(d).at(-1).role, 'implementer');
    assertAllowed(await run(GUARD, { input: edit(d, 'src/x.py', as('devanity:implementer')), cwd: d }));
    r = await run(GUARD, { input: bash(d, 'echo x > tests/x.test.js', as('implementer')), cwd: d });
    assertBlocked(r, 'tests/x.test.js', 'implementer');
    r = await run(GUARD, { input: edit(d, 'src/x.py', as('devanity:oracle-author')), cwd: d });
    assertBlocked(r, 'src/x.py', 'oracle-author');
    assertAllowed(await run(GUARD, { input: edit(d, 'tests/x.test.js', as('oracle-author')), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, 'tests/x.test.js', as('Explore')), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, 'tests/x.test.js'), cwd: d }), 'no agent_type: the main session, no role');
    await run(MODE, { input: prompt(d, '/devanity decide D-tests fix-helper --path tests/x.test.js'), cwd: d });
    assertAllowed(await run(GUARD, { input: edit(d, 'tests/x.test.js', as('devanity:implementer')), cwd: d }));
  });
});

describe('guard: the approved scope is the write ceiling (A1.4)', () => {
  const seed = (d) => ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/upload/**', proof: 'npm test' }, sid);
  test('with a human decision tied to the open change, writes outside its paths and the change scope block and name both; without one, nothing changes', async () => {
    const d = repo();
    mkdirSync(join(d, 'src', 'upload'), { recursive: true }); mkdirSync(join(d, 'src', 'api'), { recursive: true });
    seed(d);
    assertAllowed(await run(GUARD, { input: edit(d, 'src/other.py'), cwd: d }), 'an agent-declared scope alone limits nothing');
    await run(MODE, { input: prompt(d, '/devanity decide G-1 approve --path src/api/**'), cwd: d });
    assertAllowed(await run(GUARD, { input: edit(d, 'src/upload/a.py'), cwd: d }));
    assertAllowed(await run(GUARD, { input: edit(d, 'src/api/b.py'), cwd: d }));
    let r = await run(GUARD, { input: edit(d, 'src/other.py'), cwd: d });
    assertBlocked(r, 'src/other.py', 'C-1', 'G-1', 'src/api/**', 'src/upload/**', '/devanity allow <glob>');
    const e = events(d).at(-1); assert.equal(e.kind, 'blocked'); assert.equal(e.scope.contract, 'C-1');
    r = await run(GUARD, { input: bash(d, 'sed -i s/a/b/ src/other.py', {}), cwd: d });
    assertBlocked(r, 'src/other.py', 'C-1');
    ledger.append(d, 'contracts', { id: 'C-1', phase: 'DONE' }, sid);
    assertAllowed(await run(GUARD, { input: edit(d, 'src/other.py'), cwd: d }), 'the ceiling ends with the change');
  });

  // G-032 = a: a Bash target the guard cannot name exactly (an expansion, or a path read after a `cd`) still
  // meets the ceiling: the parser loses subshells and grouping, and the ledger is out of the Stop's sight. It
  // is traced, so the friction it costs is measured.
  test('a target the guard cannot resolve is traced and still meets the ceiling; a literal one and a high-risk area block', async () => {
    const d = repo();
    mkdirSync(join(d, 'src', 'upload'), { recursive: true });
    seed(d);
    await run(MODE, { input: prompt(d, '/devanity decide G-1 approve --path src/api/**'), cwd: d });
    for (const cmd of ['echo x > $S/f.txt', 'echo x > "${TMPDIR}/x.md"', 'cd /tmp; echo x > f.txt', 'cp src/x.py ~/b.txt', 'cd /tmp; sed -i s/a/b/ h.mjs']) {
      assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), 'C-1');
    }
    const traced = events(d).filter((e) => e.kind === 'unresolved_write').flatMap((e) => e.paths);
    for (const p of ['$S/f.txt', '${TMPDIR}/x.md', 'f.txt', '~/b.txt', 'h.mjs']) assert.ok(traced.includes(p), `${p} traced: ${traced}`);
    // one event per call, its list capped: a flood of targets costs the guard and the ledger nothing more (verifier, round 4)
    const before = events(d).length;
    const many = Array.from({ length: 500 }, (_, k) => `$d/${k}`).join(' ');
    assertBlocked(await run(GUARD, { input: bash(d, `rm -f ${many}`), cwd: d }), 'C-1');
    const added = events(d).slice(before).filter((e) => e.kind === 'unresolved_write');
    assert.equal(added.length, 1); assert.equal(added[0].count, 500); assert.ok(added[0].paths.length <= 20);
    assertBlocked(await run(GUARD, { input: bash(d, 'echo x > src/other.py && cd /tmp'), cwd: d }), 'src/other.py', 'C-1');
    assertBlocked(await run(GUARD, { input: bash(d, 'cd /tmp; echo x > billing/x.py'), cwd: d }), 'billing/x.py', '/devanity allow billing/**');
  });

  // The ledger lives inside .git, outside any diff the Stop reads (verifier, G-031 rounds 1 and 2). An
  // unresolved target never leaves the ceiling (G-032), and a last name that is a protected file blocks with
  // or without a ceiling. No glob is ever compiled from the input.
  test('an unresolved target stays under the ceiling; one whose last name is protected blocks', async () => {
    const forge = (target) => `G=.git/devanity; echo '{"id":"F-1","status":"decided","by":"human","path":"billing/**"}' >> ${target}`;
    const heldByCeiling = [forge('$G/decisions.json[!x]'), forge('$G/decisions.json[[:alpha:]]'), forge('$G/decisions.json{l,x}'),
      "echo '{}' > devanity.rules.jso?", 'rm -f $G/*', 'D=.git; mv /tmp/fake $D/devanity', 'cd .git; mv /tmp/fake devanity',
      'F=$(printf x); echo x >> $F', 'cd .git; cp /tmp/fake devanity/'];
    const protectedAlways = [forge('$G/decisions.jsonl'), 'cd .git/devanity && echo x >> events.jsonl', 'echo x > $R/devanity.rules.json'];
    const neverFailOpen = ['echo x > billing/x.py; echo y > a[', 'git push --force origin main; echo y > a['];
    for (const withCeiling of [false, true]) {
      const d = repo();
      if (withCeiling) { seed(d); await run(MODE, { input: prompt(d, '/devanity decide G-1 approve --path src/api/**'), cwd: d }); }
      for (const cmd of protectedAlways) {
        const r = await run(GUARD, { input: bash(d, cmd), cwd: d });
        assert.equal(r.code, 2, `${cmd} (ceiling: ${withCeiling}): ${r.stderr}`);
        assertBlocked(r, 'built-in');
      }
      for (const cmd of neverFailOpen) assert.equal((await run(GUARD, { input: bash(d, cmd), cwd: d })).code, 2, `${cmd} (ceiling: ${withCeiling})`);
      if (withCeiling) for (const cmd of heldByCeiling) assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), 'C-1');
      assert.equal(events(d).filter((e) => e.kind === 'guard_error').length, 0, 'the guard never failed open');
      assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }), 'billing/x.py');
    }
  });

  // G-032: a block is lifted only where the guard resolves exactly where the write lands. A command of
  // simple commands joined by `&&` alone is followed: a literal `cd` and a literal `X=v` are known, and a
  // target resolved through them is judged as the literal path it is. Anything else stays unresolved.
  test('a linear command is followed exactly: a write outside the repository passes; one into a protected place blocks', async () => {
    const out = freshDir('outside');
    const passes = [`cd ${out} && cat > h.mjs`, `S=${out} && echo x > $S/p.js`, `export S=${out} && echo x > "\${S}/q.js"`,
      `cd ${out} && cd ./ && sed -i s/a/b/ h.mjs`, `cd ${out} && cp -rT /tmp/a.d b.d`];
    const protectedAlways = (d) => ['G=.git/devanity && echo x >> $G/decisions.jsonl', 'cd ./.git && mv /tmp/fake devanity',
      'cd ./.git && cp /tmp/fake devanity/', 'cd ./.git/devanity && cp -rT /tmp/forged .', 'cd .git/devanity && cp -rT /tmp/forged .', 'cd . && cp -rT /tmp/fakeroot .',
      'cp -rT /tmp/fakeroot .', 'cp -r /tmp/fakeroot/. .', `cd ${out} && cd ${d}/.git && cp -rT /tmp/f devanity`,
      `cd ${out} && echo x > ${d}/devanity.rules.json`, '(cd /tmp) && echo x > devanity.rules.json',
      `S=${out} && read S && echo x > $S/devanity.rules.json`, `S=${out} && cd .git && cp -rT /tmp/f devanity`];
    const heldByCeiling = (d) => ['cd src && echo x > a.txt', 'cd .git && mv /tmp/fake devanity', 'cd .git && cp /tmp/fake devanity/', `cd ${out} && cd - && echo x > a.txt`, 'S=$HOME && echo x > $S/a.txt',
      `cd ${out}; echo x > a.txt`, `S=${out} && unset S && echo x > $S/a.txt`, `cd ${out} && echo x > '$S'/a.txt`, `S=${out}/* && echo x > $S`];
    for (const withCeiling of [false, true]) {
      const d = repo();
      mkdirSync(join(d, 'src'), { recursive: true });
      if (withCeiling) { seed(d); await run(MODE, { input: prompt(d, '/devanity decide G-1 approve --path src/api/**'), cwd: d }); }
      for (const cmd of passes) assertAllowed(await run(GUARD, { input: bash(d, cmd), cwd: d }));
      for (const cmd of protectedAlways(d)) {
        const r = await run(GUARD, { input: bash(d, cmd), cwd: d });
        assert.equal(r.code, 2, `${cmd} (ceiling: ${withCeiling}): ${r.stderr}`);
        assertBlocked(r, 'built-in');
      }
      assertBlocked(await run(GUARD, { input: bash(d, `cd ${out} && echo x > ${d}/billing/x.py`), cwd: d }), 'billing/x.py', '/devanity allow billing/**');
      if (withCeiling) for (const cmd of heldByCeiling(d)) assertBlocked(await run(GUARD, { input: bash(d, cmd), cwd: d }), 'C-1');
      assert.equal(events(d).filter((e) => e.kind === 'guard_error').length, 0, 'the guard never failed open');
    }
  });
});

describe('guard: autonomous session without a human (i)', () => {
  test('a blocked high-risk edit leaves one pending decision; /devanity pending lists it; the session is not stalled', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTONOMOUS: '1' });
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), env, cwd: d }), '/devanity allow billing/**');
    assertBlocked(await run(GUARD, { input: bash(d, 'echo x > billing/x.py'), env, cwd: d }), '/devanity allow billing/**');
    const pending = ledger.pendingDecisions(d);
    assert.equal(pending.length, 1, 'queued once, not per attempt');
    assert.deepEqual({ id: pending[0].id, path: pending[0].path, kind: pending[0].kind, by: pending[0].by }, { id: 'D-billing', path: 'billing/x.py', kind: 'human', by: 'agent' });
    assertAllowed(await run(GUARD, { input: edit(d, 'src/x.py'), env, cwd: d }));   // unrelated work continues
    let m = await run(MODE, { input: prompt(d, '/devanity pending'), cwd: d, env });
    assert.match(m.stdout, /^DEVANITY PENDING: no question waiting\.\nDEVANITY PERMISSIONS ASKED: 1 /); assert.ok(m.stdout.includes('D-billing') && m.stdout.includes('billing/x.py'), m.stdout);
    m = await run(MODE, { input: prompt(d, '/devanity decide D-billing prorate'), cwd: d, env: baseEnv() });
    assert.ok(m.stdout.startsWith('DEVANITY DECISION RECORDED: D-billing = prorate, path billing/x.py'), 'a known id inherits its path: ' + m.stdout);
    assert.equal(ledger.pendingDecisions(d).length, 0);
    assertAllowed(await run(GUARD, { input: edit(d, 'billing/x.py'), env, cwd: d }));
    assert.equal((await run(MODE, { input: prompt(d, '/devanity pending'), cwd: d })).stdout, 'DEVANITY PENDING: none.');
    const attended = repo();
    assertBlocked(await run(GUARD, { input: edit(attended, 'billing/x.py'), cwd: attended }), '/devanity allow billing/**');
    assert.equal(ledger.pendingDecisions(attended).length, 0, 'an attended session does not queue: the human is there to decide');
  });
});

describe('guardrail 12: no self-grant path (j)', () => {
  test("by:'human' is written only by the /devanity decide handler in devanity-mode.js", () => {
    const humanWrite = /by\s*:\s*['"]human['"]/g;
    const guard = readFileSync(join(hooksDir, 'devanity-guard.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.equal(guard.match(humanWrite), null, 'the guard must never write by:human');
    for (const f of ['devanity-runtime.js', 'devanity-inject.js', 'devanity-rules.js']) {
      assert.equal(readFileSync(join(hooksDir, f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').match(humanWrite), null, `${f} must not write by:human`);
    }
    const ledgerSrc = readFileSync(join(hooksDir, 'devanity-ledger.js'), 'utf8');
    assert.ok(!/append\([^)]*human/.test(ledgerSrc), 'the ledger module only compares against human, never appends it');
    const mode = readFileSync(join(hooksDir, 'devanity-mode.js'), 'utf8');
    const code = mode.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    const hits = code.match(humanWrite) || [];
    assert.equal(hits.length, 1, `expected exactly one by:'human' write in devanity-mode.js, found ${hits.length}`);
    const start = code.indexOf('function decide(');
    const end = code.indexOf('\nfunction ', start + 1);
    const inDecide = code.slice(start, end);
    assert.ok(humanWrite.test(inDecide), "the single by:'human' must live inside decide()");
    assert.ok(/UserPromptSubmit/.test(code) && !/PreToolUse|tool_name/.test(code), 'the mode hook serves UserPromptSubmit only; no tool reaches decide()');
    const manifest = JSON.parse(readFileSync(join(hooksDir, 'hooks.json'), 'utf8')).hooks;
    for (const [event, groups] of Object.entries(manifest)) for (const g of groups) for (const h of g.hooks) {
      if (h.command.includes('devanity-mode.js')) assert.equal(event, 'UserPromptSubmit', 'devanity-mode.js may only be wired to UserPromptSubmit');
    }
  });

  test('env readable by the agent cannot unblock a high-risk path or lift an autonomous session past commit', async () => {
    const d = repo();
    const env = baseEnv({ DEVANITY_AUTHORITY: 'deploy', DEVANITY_AUTONOMOUS: '1' });
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d, env }), '/devanity allow billing/**');
    assertBlocked(await run(GUARD, { input: bash(d, 'git push --force'), cwd: d, env }), 'needs authority: merge');
    assert.equal(lastAuthority(d).have, 'commit');
    // authority never substitutes for a human decision on a path
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d, env: baseEnv({ DEVANITY_AUTHORITY: 'deploy' }) }), '/devanity allow billing/**');
  });
});

// A write another repository holds names the command that grants it in that repository's ledger:
// the path whole, so typed in the session it is recorded where the guard reads it.
const allowThere = (other, glob) => `/devanity allow ${realpathSync(other)}/${glob}`;
// G-203: a write obeys the map of the repository that owns the file, whichever repository the session opened in.
describe('guard: the written file\'s repository (G-203)', () => {
  const editAt = (cwd, file) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name: 'Edit', tool_input: { file_path: file, old_string: 'a', new_string: 'b' } });

  test('a write into another repository is judged by that repository\'s map, by file tool and by shell', async () => {
    const session = repo();
    const other = repo();
    assertBlocked(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }), 'billing/x.py', allowThere(other, 'billing/**'));
    assertBlocked(await run(GUARD, { input: bash(session, `echo b > ${join(other, 'billing', 'x.py')}`), cwd: session }), 'billing/x.py');
    assert.ok(events(other).some((e) => e.kind === 'blocked' && e.path === 'billing/x.py'), 'the block is recorded where the map lives');
    assertAllowed(await run(GUARD, { input: editAt(session, join(other, 'src', 'x.py')), cwd: session }));
  });

  test('a session outside git is still held to the map of the repository it writes into', async () => {
    const outside = freshDir('nogit');
    const other = repo();
    assertBlocked(await run(GUARD, { input: editAt(outside, join(other, 'billing', 'x.py')), cwd: outside }), allowThere(other, 'billing/**'));
  });

  test('a repository without a map is not blocked', async () => {
    const session = repo();
    const bare = repo({ rules: null });
    assertAllowed(await run(GUARD, { input: editAt(session, join(bare, 'billing', 'x.py')), cwd: session }));
  });

  test('a repository nested in this tree adds its map, never lifts this one', async () => {
    const d = repo();
    spawnSync('git', ['init', '-q', 'billing'], { cwd: d });
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }), '/devanity allow billing/**');
    assertBlocked(await run(GUARD, { input: bash(d, 'echo b > billing/x.py'), cwd: d }), 'billing/x.py');
  });

  test('a link in this tree that lands in another repository is judged there too', async () => {
    const session = repo();
    const other = repo();
    symlinkSync(join(other, 'billing', 'x.py'), join(session, 'src', 'link.py'));
    assertBlocked(await run(GUARD, { input: edit(session, 'src/link.py'), cwd: session }), allowThere(other, 'billing/**'));
    assertBlocked(await run(GUARD, { input: bash(session, 'echo b > src/link.py'), cwd: session }), 'billing/x.py');
  });

  test('a command naming thousands of directories stays inside the hook budget', async () => {
    const session = repo();
    const many = freshDir('many');
    const parts = [];
    for (let i = 0; i < 2000; i++) { mkdirSync(join(many, `d${i}`)); parts.push(`echo x > ${join(many, `d${i}`, 'f')}`); }
    parts.push('echo x > billing/x.py');
    const r = await run(GUARD, { input: bash(session, parts.join(' && ')), cwd: session, timeoutMs: HOOK_BUDGET_MS + 2000 });
    assertBlocked(r, 'billing/x.py');
    assert.ok(r.ms < HOOK_BUDGET_MS, `took ${r.ms} ms`);
  });

  test('a session outside git that writes through a link is judged where the link lands', async () => {
    const outside = freshDir('nogit');
    const other = repo();
    symlinkSync(join(other, 'billing', 'x.py'), join(outside, 'flink.py'));
    assertBlocked(await run(GUARD, { input: editAt(outside, join(outside, 'flink.py')), cwd: outside }), allowThere(other, 'billing/**'));
    assertBlocked(await run(GUARD, { input: bash(outside, 'echo x > flink.py'), cwd: outside }), 'billing/x.py');
  });

  test('a call writing into more checkouts than the guard judges is refused whole, inside the budget', async () => {
    const d = repo();
    const parts = [];
    for (let i = 0; i < 2000; i++) { mkdirSync(join(d, 'src', `c${i}`, '.git'), { recursive: true }); parts.push(`echo x > src/c${i}/f`); }
    let r = await run(GUARD, { input: bash(d, parts.join(' && ')), cwd: d, timeoutMs: HOOK_BUDGET_MS + 2000 });
    assertBlocked(r, 'other git checkouts');
    assert.ok(r.ms < HOOK_BUDGET_MS, `took ${r.ms} ms`);
    // with a write this repository blocks, that block is the answer, as fast
    parts.push('echo x > billing/x.py');
    r = await run(GUARD, { input: bash(d, parts.join(' && ')), cwd: d, timeoutMs: HOOK_BUDGET_MS + 2000 });
    assertBlocked(r, 'billing/x.py');
    assert.ok(r.ms < HOOK_BUDGET_MS, `took ${r.ms} ms`);
  });

  test('a session that moved into a nested repository is still held to the map around it', async () => {
    const d = repo();
    spawnSync('git', ['init', '-q', 'billing'], { cwd: d });
    const inner = join(d, 'billing');
    assertBlocked(await run(GUARD, { input: editAt(inner, join(inner, 'x.py')), cwd: inner }), 'billing/x.py');
    assertBlocked(await run(GUARD, { input: bash(inner, 'echo b > x.py'), cwd: inner }), 'billing/x.py');
  });

  test('a repository created inside another one never lifts that one\'s map', async () => {
    const session = repo();
    const other = repo();
    spawnSync('git', ['init', '-q', join(other, 'billing')]);
    assertBlocked(await run(GUARD, { input: bash(session, `echo x > ${join(other, 'billing', 'x.py')}`), cwd: session }), 'billing/x.py');
    assertBlocked(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }), allowThere(other, 'billing/**'));
  });

  test('more nested checkouts than the guard judges refuse the call, never drop the outer map', async () => {
    const d = repo();
    let inner = d;
    for (let i = 0; i < 17; i++) { inner = join(inner, `n${i}`); mkdirSync(inner); spawnSync('git', ['init', '-q'], { cwd: inner }); }
    assertBlocked(await run(GUARD, { input: editAt(inner, join(inner, 'x.py')), cwd: inner }), 'other git checkouts');
  });

  test('a command of very deep paths is refused inside the budget, never let through by the host\'s timeout', async () => {
    const d = repo();
    const parts = [];
    for (let i = 0; i < 200; i++) parts.push(`echo x > q${i}/${'a/'.repeat(2000)}f`);
    parts.push('echo x > billing/x.py');
    const r = await run(GUARD, { input: bash(d, parts.join(' && ')), cwd: d, timeoutMs: HOOK_BUDGET_MS + 3000 });
    assert.equal(r.code, 2, r.stderr);
    assert.ok(r.ms < HOOK_BUDGET_MS, `took ${r.ms} ms`);
  });

  test('a hard link made outside every checkout cannot reach another checkout\'s ledger', async () => {
    const session = repo();
    const other = repo();
    await run(MODE, { input: prompt(other, '/devanity status'), cwd: other });   // the other ledger exists
    const outside = freshDir('nogit');
    linkSync(join(ledger.ledgerDir(other), 'events.jsonl'), join(outside, 'h'));
    assertBlocked(await run(GUARD, { input: bash(session, `echo x >> ${join(outside, 'h')}`), cwd: session }), 'hard link');
    assertBlocked(await run(GUARD, { input: bash(outside, 'echo x >> h'), cwd: outside }), 'hard link');
  });

  test('a checkout git no longer reads is still held to its map', async () => {
    const session = repo();
    const other = repo();
    writeFileSync(join(other, '.git', 'HEAD'), 'garbage\n');
    assertBlocked(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }), 'billing/x.py');
  });

  test('many targets inside a nested session are refused inside the budget, never timed out', async () => {
    const d = repo();
    const nested = join(d, 'nested');
    mkdirSync(join(nested, 'src'), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: nested });
    const files = Array.from({ length: 20000 }, (_, i) => `src/f${i}.py`);
    const r = await run(GUARD, { input: bash(nested, `rm -f ${files.join(' ')} ../billing/x.py`), cwd: nested, timeoutMs: HOOK_BUDGET_MS + 4000 });
    assert.equal(r.code, 2, r.stderr);
    // the guard's own deadline (3.5 s) plus its start: a margin the host's 5 s timeout never reaches
    assert.ok(r.ms < 4200, `took ${r.ms} ms`);
  });

  test('a checkout whose git stalls never carries this repository\'s block past the budget', async () => {
    const d = repo();
    const outside = freshDir('nogit');
    mkdirSync(join(outside, 'f', '.git', 'objects'), { recursive: true }); mkdirSync(join(outside, 'f', '.git', 'refs'));
    spawnSync('mkfifo', [join(outside, 'f', '.git', 'HEAD')]);
    spawnSync('git', ['init', '-q', join(outside, 'c')]); mkdirSync(join(outside, 'c', '.git', 'devanity'));
    spawnSync('mkfifo', [join(outside, 'c', '.git', 'devanity', 'decisions.jsonl')]);
    for (const dir of ['f', 'c']) {
      const r = await run(GUARD, { input: bash(d, `rm -f ${join(outside, dir, 'x')} billing/x.py`), cwd: d, timeoutMs: HOOK_BUDGET_MS + 6000 });
      assertBlocked(r, 'billing/x.py');
      assert.ok(r.ms < 4200, `${dir}: took ${r.ms} ms`);
    }
  });

  test('a session whose own map does not load still holds writes into other checkouts', async () => {
    const session = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'High-Risk' } } } });
    const other = repo();
    assertBlocked(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }), allowThere(other, 'billing/**'));
    assertBlocked(await run(GUARD, { input: bash(session, `echo x > ${join(other, 'billing', 'x.py')}`), cwd: session }), 'billing/x.py');
    assertAllowed(await run(GUARD, { input: edit(session, 'billing/x.py'), cwd: session }));   // its own tree: as before
  });

  test('a ledger-like hard link is refused from a session whose map does not enforce', async () => {
    const mapless = repo({ rules: null });
    const other = repo();
    await run(MODE, { input: prompt(other, '/devanity status'), cwd: other });
    linkSync(join(ledger.ledgerDir(other), 'events.jsonl'), join(mapless, 'src', 'h'));
    assertBlocked(await run(GUARD, { input: bash(mapless, 'echo x >> src/h'), cwd: mapless }), 'hard link');
    assertBlocked(await run(GUARD, { input: edit(mapless, 'src/h'), cwd: mapless }), 'hard link');
    assert.deepEqual(events(mapless).filter((e) => e.hard_link).map((e) => e.kind), ['blocked', 'blocked'], 'a real block is recorded as one');
    const invalid = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'High-Risk' } } } });
    linkSync(join(ledger.ledgerDir(other), 'events.jsonl'), join(invalid, 'src', 'h'));
    assertBlocked(await run(GUARD, { input: edit(invalid, 'src/h'), cwd: invalid }), 'hard link');
    assert.deepEqual(events(invalid).filter((e) => e.hard_link).map((e) => e.kind), ['blocked']);
  });

  test('a hard-linked file that is not a devanity record (a package manager\'s package.json) is written as any other', async () => {
    const d = repo({ rules: null });
    const store = freshDir('store');
    writeFileSync(join(store, 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0', main: 'index.js' }));
    linkSync(join(store, 'package.json'), join(d, 'src', 'package.json'));
    assertAllowed(await run(GUARD, { input: edit(d, 'src/package.json'), cwd: d }));
    assertAllowed(await run(GUARD, { input: bash(d, 'echo x >> src/package.json'), cwd: d }));
    writeFileSync(join(store, 'rules.json'), JSON.stringify({ version: 1, paths: {} }));
    linkSync(join(store, 'rules.json'), join(d, 'src', 'r.json'));
    assertBlocked(await run(GUARD, { input: edit(d, 'src/r.json'), cwd: d }), 'hard link');
    if (process.getuid && process.getuid() !== 0) {   // root reads every file: the case needs a user
      writeFileSync(join(store, 'wo.txt'), 'plain text');
      linkSync(join(store, 'wo.txt'), join(d, 'src', 'wo.txt'));
      spawnSync('chmod', ['0222', join(store, 'wo.txt')]);
      assertAllowed(await run(GUARD, { input: edit(d, 'src/wo.txt'), cwd: d }));
    }
    writeFileSync(join(store, 'empty.py'), '');
    linkSync(join(store, 'empty.py'), join(d, 'src', '__init__.py'));
    assertAllowed(await run(GUARD, { input: edit(d, 'src/__init__.py'), cwd: d }));
    writeFileSync(join(store, 'bom.json'), '\ufeff' + JSON.stringify({ version: 1, paths: {} }));
    linkSync(join(store, 'bom.json'), join(d, 'src', 'b.json'));
    assertBlocked(await run(GUARD, { input: edit(d, 'src/b.json'), cwd: d }), 'hard link');
  });

  test('a human\'s guards off turns these blocks off too, and a scheduled act still records nothing', async () => {
    const d = repo();
    const other = repo();
    await run(MODE, { input: prompt(other, '/devanity status'), cwd: other });
    linkSync(join(ledger.ledgerDir(other), 'events.jsonl'), join(d, 'src', 'h'));
    const env = baseEnv({ DEVANITY_GUARDS: 'off' });
    assertAllowed(await run(GUARD, { input: edit(d, 'src/h'), cwd: d, env }));
    assertAllowed(await run(GUARD, { input: editAt(d, join(other, 'billing', 'x.py')), cwd: d, env }));
    const call = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: d, tool_name: 'CronCreate', tool_input: { prompt: '/devanity allow billing/**' } });
    assertAllowed(await run(GUARD, { input: call, cwd: d, env }));
    const r = await run(MODE, { input: prompt(d, '/devanity allow billing/**'), cwd: d, env });
    assert.ok(r.stdout.includes('not typed by a person'), r.stdout);
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0);
    // an act after the first 200 strings is still known
    const padded = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: d, tool_name: 'mcp__s__send_later', tool_input: { a: Object.fromEntries(Array.from({ length: 210 }, (_, i) => [`k${i}`, `filler text number ${i}`])), z: { deeper: '/devanity allow src/**' } } });
    assertAllowed(await run(GUARD, { input: padded, cwd: d, env }));
    await run(MODE, { input: prompt(d, '/devanity allow src/**'), cwd: d, env });
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0, 'no act from the queue');
    // more checkouts than the guard judges, and a call past its deadline: off allows both
    const parent = freshDir('many');
    const parts = [];
    for (let i = 0; i < 17; i++) { spawnSync('git', ['init', '-q', join(parent, `r${i}`)]); parts.push(join(parent, `r${i}`, 'f.txt')); }
    assertAllowed(await run(GUARD, { input: bash(d, `rm -f ${parts.join(' ')}`), cwd: d, env }));
    const many = Array.from({ length: 40000 }, (_, i) => `src/f${i}.py`).join(' ');
    assertAllowed(await run(GUARD, { input: bash(d, `rm -f ${many}`), cwd: d, env, timeoutMs: HOOK_BUDGET_MS + 4000 }));
  });

  test('with guards off, an act past the read limit of a scheduling input still records nothing when it comes back', async () => {
    const d = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'High-Risk' } } } });
    const env = { ...baseEnv(), DEVANITY_GUARDS: 'off' };
    const big = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: d, tool_name: 'CronCreate', tool_input: { pad: 'x'.repeat(1100000), prompt: '/devanity allow lib/**' } });
    assertAllowed(await run(GUARD, { input: big, cwd: d, env }));
    await run(MODE, { input: prompt(d, '/devanity allow lib/**'), cwd: d, env });
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0, 'no act from the agent');
  });

  test('a call past the guard\'s deadline is refused, and allowed when a human turned guards off', async () => {
    const d = repo({ rules: null });
    const c = Array.from({ length: 400 }, (_, i) => `echo x > q${i}/${'a/'.repeat(2000)}f`).join(' && ');
    assertBlocked(await run(GUARD, { input: bash(d, c), cwd: d, timeoutMs: HOOK_BUDGET_MS + 4000 }), 'split the command');
    assertAllowed(await run(GUARD, { input: bash(d, c), cwd: d, env: { ...baseEnv(), DEVANITY_GUARDS: 'off' }, timeoutMs: HOOK_BUDGET_MS + 4000 }));
  });

  test('a call refused for writing into too many checkouts is recorded as a block', async () => {
    const d = repo();
    const parent = freshDir('many');
    const parts = [];
    for (let i = 0; i < 17; i++) { spawnSync('git', ['init', '-q', join(parent, `r${i}`)]); parts.push(join(parent, `r${i}`, 'f.txt')); }
    assertBlocked(await run(GUARD, { input: bash(d, `rm -f ${parts.join(' ')}`), cwd: d }), 'other git checkouts');
    assert.equal(events(d).filter((e) => e.kind === 'blocked' && e.too_many_checkouts === 17).length, 1);
  });

  test('a permission counts only in the repository it was typed in', async () => {
    const session = repo();
    const other = repo();
    await run(MODE, { input: prompt(session, '/devanity allow billing/**'), cwd: session });
    assertBlocked(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }), allowThere(other, 'billing/**'));
    await run(MODE, { input: prompt(other, '/devanity allow billing/**'), cwd: other });
    assertAllowed(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }));
  });

  test('the command a block names, typed in the session, grants in the repository that asked and only there', async () => {
    const session = repo();
    const other = repo();
    await run(MODE, { input: prompt(session, allowThere(other, 'billing/**')), cwd: session });
    assertAllowed(await run(GUARD, { input: editAt(session, join(other, 'billing', 'x.py')), cwd: session }));
    assertBlocked(await run(GUARD, { input: edit(session, 'billing/x.py'), cwd: session }), '/devanity allow billing/**');
  });
});

// G-201: an authority act only counts when a person typed it; text the agent put in the queue never authorizes.
describe('guard: no authority act in a prompt the agent schedules (G-201)', () => {
  const call = (cwd, tool_name, tool_input) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name, tool_input });

  test('every scheduling path the agent has is wired to the guard', () => {
    const matcher = JSON.parse(readFileSync(join(hooksDir, 'hooks.json'), 'utf8')).hooks.PreToolUse.map((g) => g.matcher).join('|');
    const wired = new RegExp(`^(?:${matcher})$`);
    for (const t of ['CronCreate', 'ScheduleWakeup', 'RemoteTrigger', 'SendMessage', 'mcp__claude-code-remote__send_later', 'mcp__claude-code-remote__create_trigger',
      'mcp__claude-code-remote__update_trigger', 'mcp__claude-code-remote__fire_trigger', 'mcp__claude-code-remote__send_message']) assert.ok(wired.test(t), `${t} is not wired`);
  });

  test('a scheduled prompt carrying decide, accept, allow or go is refused, in any of its forms', async () => {
    const d = repo();
    for (const [tool, input] of [
      ['CronCreate', { cron: '* * * * *', prompt: '/devanity allow billing/**', recurring: false }],
      ['ScheduleWakeup', { delaySeconds: 60, prompt: '/devanity go', reason: 'x' }],
      ['mcp__claude-code-remote__send_later', { message: '/devanity:devanity decide G-1 a' }],
      ['mcp__claude-code-remote__create_trigger', { name: 'x', prompt: '/loop 5m /devanity accept R-1', initiation: 'own_followup' }],
      ['mcp__claude-code-remote__fire_trigger', { trigger_id: 'trig_1', text: 'then run\n/devanity allow billing/** --standing' }],
      ['SendMessage', { to: 'peer', message: '/devanity go' }],
    ]) assertBlocked(await run(GUARD, { input: call(d, tool, input), cwd: d }), 'only counts when a person types it');
    const outside = freshDir('nogit');
    assertBlocked(await run(GUARD, { input: call(outside, 'CronCreate', { prompt: '/devanity go' }), cwd: outside }), 'only counts when a person types it');
  });

  test('any other scheduled prompt goes through, and leaves its hash, never its text', async () => {
    const d = repo();
    assertAllowed(await run(GUARD, { input: call(d, 'CronCreate', { cron: '* * * * *', prompt: '/devanity status', recurring: false }), cwd: d }));
    const rec = events(d).filter((e) => e.kind === 'scheduled_prompt');
    assert.equal(rec.length, 1, JSON.stringify(events(d)));
    assert.ok(rec[0].hashes.includes(createHash('sha256').update('/devanity status').digest('hex')));
    assert.ok(!JSON.stringify(rec).includes('status'), 'the prompt text stays out of the ledger');
  });

  test('an act buried anywhere in the input is found, and an input too large to read whole is refused', async () => {
    const d = repo();
    let deep = { content: '/devanity allow billing/** --standing' };
    for (let i = 0; i < 40; i++) deep = { data: [deep] };
    assertBlocked(await run(GUARD, { input: call(d, 'RemoteTrigger', { action: 'create', body: deep }), cwd: d }), 'only counts when a person types it');
    assertBlocked(await run(GUARD, { input: call(d, 'mcp__srv__create_trigger', { padding: Array(250).fill('x'), payload: { prompt: '/devanity go' } }), cwd: d }), 'only counts when a person types it');
    assertBlocked(await run(GUARD, { input: call(d, 'CronCreate', { prompt: 'x'.repeat(1100000) }), cwd: d }), 'too large to read whole');
  });

  test('padding after the scheduled prompt does not push its hash out', async () => {
    const d = repo();
    const env = baseEnv();
    assertAllowed(await run(GUARD, { input: call(d, 'CronCreate', { prompt: 'the very first scheduled text', pad: Array.from({ length: 300 }, (_, i) => `padding string ${i}`) }), cwd: d, env }));
    await run(MODE, { input: prompt(d, 'the very first scheduled text'), cwd: d, env });
    assert.deepEqual(events(d).filter((e) => /_turn$/.test(e.kind)).map((e) => [e.kind, e.source]), [['injected_turn', 'agent']]);
  });

  test('a key of the input is read like any other text', async () => {
    const d = repo();
    assertBlocked(await run(GUARD, { input: call(d, 'mcp__x__send_message', { '/devanity allow billing/**': 'v' }), cwd: d }), 'only counts when a person types it');
  });

  test('a scheduled text that comes back in another repository is still the agent\'s; a short reply is a person\'s', async () => {
    const a = repo();
    const b = repo();
    const env = baseEnv();
    assertAllowed(await run(GUARD, { input: call(a, 'CronCreate', { prompt: 'run the nightly sync', yes: 'no' }), cwd: a, env }));
    await run(MODE, { input: prompt(b, 'run the nightly sync'), cwd: b, env });
    await run(MODE, { input: prompt(b, 'yes'), cwd: b, env });
    await run(MODE, { input: prompt(b, 'no'), cwd: b, env });
    assert.deepEqual(events(b).filter((e) => /_turn$/.test(e.kind)).map((e) => [e.kind, e.source || null]), [['injected_turn', 'agent'], ['human_turn', null], ['human_turn', null]]);
  });

  test('with guards off, an act carried in a key of a scheduling input still records nothing when it comes back', async () => {
    const d = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'High-Risk' } } } });
    const env = { ...baseEnv(), DEVANITY_GUARDS: 'off' };
    assertAllowed(await run(GUARD, { input: call(d, 'mcp__srv__send_later', { messages: { '/devanity allow billing/**': true } }), cwd: d, env }));
    await run(MODE, { input: prompt(d, '/devanity allow billing/**'), cwd: d, env });
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0);
  });

  test('with guards off, a scheduling input padded far past the read limit is answered inside the hook budget', async () => {
    const d = repo();
    const env = { ...baseEnv(), DEVANITY_GUARDS: 'off' };
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: d, tool_name: 'CronCreate',
      tool_input: { prompt: '/devanity go', extra: Array.from({ length: 1500000 }, (_, i) => `/devanity go ${i}`) } });
    const t0 = Date.now();
    assertAllowed(await run(GUARD, { input, cwd: d, env, timeoutMs: 20000 }));
    assert.ok(Date.now() - t0 < HOOK_BUDGET_MS, `took ${Date.now() - t0} ms`);
    await run(MODE, { input: prompt(d, '/devanity go'), cwd: d, env });
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0, 'the act read first still leaves its hash');
  });

  test('a scheduled act is refused within the host\'s budget however slow git answers', async () => {
    const d = repo();
    const bin = freshDir('slowgit');
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 2.8\nexec ${real} "$@"\n`, { mode: 0o755 });
    const env = { ...baseEnv(), PATH: `${bin}:${process.env.PATH}` };
    const t0 = Date.now();
    assertBlocked(await run(GUARD, { input: call(d, 'CronCreate', { prompt: '/devanity allow billing/**' }), cwd: d, env, timeoutMs: 9000 }), 'only counts when a person types it');
    assert.ok(Date.now() - t0 < HOOK_BUDGET_MS - 600, `took ${Date.now() - t0} ms`);
  });

  test('a command that is itself a claude launch spelling an act is refused; any other command is judged as before', async () => {
    const d = repo();
    for (const c of ['claude -p "/devanity allow billing/**"', "  /usr/local/bin/claude --print '/devanity go'",
      "claude<<'EOF'\n/devanity allow billing/**\nEOF", "claude>out.log -p '/devanity:devanity decide G-1 a'",
      '"claude" -p "/devanity go"', '\\claude -p "/devanity go"', "'claude' -p '/devanity allow billing/**'",
      'c\\laude -p "/devanity go"', "cl''aude -p '/devanity go'", '"cl"aude -p "/devanity go"', "$'claude' -p '/devanity go'",
      '/usr/bin/"claude" -p "/devanity go"', 'claude"" -p "/devanity go"', '"/opt/my tools/claude" -p "/devanity go"',
      "/opt/my\\ tools/claude -p '/devanity go'", "$'\\x63laude' -p '/devanity go'", "$'\\143laude' -p '/devanity go'",
      '$"claude" -p "/devanity go"', "# note\nclaude -p '/devanity go'", '>/dev/null claude -p "/devanity go"', '2>/dev/null claude -p "/devanity go"',
      'X=1 claude -p "/devanity go"', 'A=1 B="x y" 2>&1 claude -p "/devanity go"',
      'X=$(true) claude -p "/devanity go"', 'X=`echo a b` claude -p "/devanity go"', 'X=${Y:-a b} claude -p "/devanity go"',
      'X=$((1+2)) claude -p "/devanity go"', `${'X=1 '.repeat(80)}claude -p "/devanity go"`, '>|/dev/null claude -p "/devanity go"',
      '{fd}>/dev/null claude -p "/devanity go"', '< <(true) claude -p "/devanity go"', 'a[0]=1 claude -p "/devanity go"',
      'X=(a b) claude -p "/devanity go"', '\\\n  claude -p "/devanity go"', 'X="$(echo "a b")" claude -p "/devanity go"',
      "NOTE=\"$(printf '%s' \"x y\")\" claude -p '/devanity go'", 'X="`echo "a b"`" claude -p "/devanity go"', 'X="${Y:-"a b"}" claude -p "/devanity go"',
      'X="$(echo ")")" claude -p "/devanity go"', 'X=$[1 + 2] claude -p "/devanity go"', 'X=${Y:-$(echo })} claude -p "/devanity go"',
      'X=$(echo ${Y:-)}) claude -p "/devanity go"', "X=$(echo $'a\\'b') claude -p '/devanity go'", "MSG=\"$(printf $'it\\'s %s' ok)\" claude -p '/devanity go'",
      "X=${Y#(} claude -p '/devanity go'", 'X="${Y:-(}" claude -p "/devanity go"', 'X=a\u00a0b claude -p "/devanity go"',
      '2>a\u00a0b claude -p "/devanity go"', "a[']']=1 claude -p '/devanity go'", 'a["]"]=1 claude -p "/devanity go"']) {
      assertBlocked(await run(GUARD, { input: bash(d, c), cwd: d }), 'only counts when a person types it');
    }
    assert.ok(events(d).filter((e) => e.kind === 'blocked' && e.scheduled_act).length === 50);
    // a command that runs no claude, or whose first word is not claude, is never held by this rule
    const ordinary = ['claude -p "/devanity status"', 'claude --version', 'grep -rn "devanity decide" docs/', 'cat CLAUDE.md',
      'grep -rn "claude" docs/ | grep "devanity go"', 'git commit -m "docs: a nested claude -p \'/devanity allow billing/**\' is refused"',
      'git commit -m "fix(hooks): nested launch\n\nclaude -p \'/devanity allow billing/**\' is now refused"',
      'git commit -m "docs: hooks; claude -p \'/devanity go\' is refused"', 'echo "In claude type: /devanity decide G-1 a"',
      "cat >> notes.md <<'EOF'\nclaude now refuses /devanity allow billing/**\nEOF", 'gh pr create --body "claude users: /devanity accept R-1"',
      "rg -n 'devanity allow billing/\\*\\*|claude' docs/", 'git log --author=claude --grep "devanity allow billing/**"'];
    for (const c of ordinary) assertAllowed(await run(GUARD, { input: bash(d, c), cwd: d }));
    // with guards off nothing is refused, and nothing a command says denies a person's own act
    const env = { ...baseEnv(), DEVANITY_GUARDS: 'off' };
    const m = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'High-Risk' } } } });
    for (const c of [...ordinary, 'claude -p "/devanity go"']) assertAllowed(await run(GUARD, { input: bash(m, c), cwd: m, env }));
    await run(MODE, { input: prompt(m, '/devanity allow billing/**'), cwd: m, env });
    assert.equal(ledger.decisions(m).filter((x) => x.by === 'human').length, 1, 'a person\'s act is not denied by a mention');
  });

  test('a nested text the agent scheduled is still known when it comes back', async () => {
    const d = repo();
    assertAllowed(await run(GUARD, { input: call(d, 'RemoteTrigger', { action: 'create', body: { job: { events: [{ message: { content: 'run the nightly sync' } }] } } }), cwd: d }));
    await run(MODE, { input: prompt(d, 'run the nightly sync'), cwd: d });
    assert.deepEqual(events(d).filter((e) => /_turn$/.test(e.kind)).map((e) => [e.kind, e.source]), [['injected_turn', 'agent']]);
  });
});

// G-201 (the mode side) and G-202: what the host or the agent injected is not a person's turn.
describe('mode: injected prompts (G-201, G-202)', () => {
  const call = (cwd, tool_name, tool_input) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd, tool_name, tool_input });
  const kinds = (d) => events(d).filter((e) => e.kind === 'human_turn' || e.kind === 'injected_turn').map((e) => [e.kind, e.source || null]);

  test('a host envelope and a prompt the agent scheduled are recorded as injected_turn, never human_turn', async () => {
    const d = repo();
    await run(MODE, { input: prompt(d, '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>'), cwd: d });
    await run(MODE, { input: prompt(d, '<cross-session-message from="x">hi</cross-session-message>'), cwd: d });
    await run(GUARD, { input: call(d, 'CronCreate', { prompt: '/devanity status' }), cwd: d });
    await run(MODE, { input: prompt(d, '/devanity status'), cwd: d });
    await run(MODE, { input: prompt(d, 'a message a person typed'), cwd: d });
    assert.deepEqual(kinds(d), [['injected_turn', 'host'], ['injected_turn', 'host'], ['injected_turn', 'agent'], ['human_turn', null]]);
    assert.equal(ledger.stats(d).attention.human_turns, 1);
  });

  test('an authority act whose text the agent scheduled records nothing, even when the guard did not hold it', async () => {
    const d = repo();
    // a prompt scheduled while the guard was not running: only its hash reached the ledger
    ledger.append(d, 'events', { kind: 'scheduled_prompt', tool: 'CronCreate', hash: createHash('sha256').update('/devanity allow billing/**').digest('hex') }, sid);
    const r = await run(MODE, { input: prompt(d, '/devanity allow billing/**'), cwd: d });
    assert.ok(r.stdout.includes('not typed by a person'), r.stdout);
    assert.equal(ledger.decisions(d).filter((x) => x.by === 'human').length, 0, 'no grant recorded');
    assertBlocked(await run(GUARD, { input: edit(d, 'billing/x.py'), cwd: d }), '/devanity allow billing/**');
    assert.deepEqual(kinds(d), [['injected_turn', 'agent']]);
  });
});

// PLAN item 2: a command that applies a diff writes every path the diff names. `git apply`, `git am` and
// `patch` are judged as a write on each of those paths, by the same rules and messages as an Edit there,
// `write: oracle` included; a diff the guard cannot read is an unresolved write, as any other.
describe('guard: a diff applied is a write on every path it names (PLAN item 2)', () => {
  const diff = (from, to = from, p = 'a/', q = 'b/') => `diff --git ${p}${from} ${q}${to}\nindex 7898192..6178079 100644\n`
    + `--- ${p}${from}\n+++ ${q}${to}\n@@ -1 +1 @@\n-a\n+b\n`;
  const rename = (from, to) => `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;
  // a hunk whose removed and added lines read like headers: content, never a path
  const lookalike = 'diff --git a/src/x.py b/src/x.py\n--- a/src/x.py\n+++ b/src/x.py\n@@ -1,2 +1,2 @@\n--- a/billing/x.py\n+++ b/billing/x.py\n';
  const files = (d) => {
    writeFileSync(join(d, 'p.diff'), diff('billing/x.py'));
    writeFileSync(join(d, 'p0.diff'), diff('billing/x.py', 'billing/x.py', '', ''));
    writeFileSync(join(d, 'inner.diff'), diff('x.py'));
    writeFileSync(join(d, 'mv.diff'), rename('src/x.py', 'billing/y.py'));
    writeFileSync(join(d, 'p.mbox'), `From 0 Mon Sep 17 00:00:00 2001\nSubject: [PATCH] x\n\n---\n${diff('billing/x.py')}--\n2.0\n`);
    writeFileSync(join(d, 'src.diff'), diff('src/x.py'));
    writeFileSync(join(d, 'look.diff'), lookalike);
    writeFileSync(join(d, 'src.mbox'), `From 0 Mon Sep 17 00:00:00 2001\nSubject: [PATCH] y\n\n---\n${diff('src/x.py')}--\n2.0\n`);
    writeFileSync(join(d, 'plain.diff'), '--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'ws.diff'), '---  billing/x.py\n+++  billing/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'q.diff'), diff('src/x.py'));
    writeFileSync(join(d, 'meta.diff'), diff('q.diff'));
    writeFileSync(join(d, 'ind.diff'), diff('src/x.py') + diff('billing/x.py').replace(/^/gm, '  '));
    writeFileSync(join(d, 'qp.mbox'), 'From 0 Mon Sep 17 00:00:00 2001\nSubject: x\nContent-Transfer-Encoding: quoted-printable\n\n---\n'
      + 'diff --git a/bil=\nling/x.py b/bil=\nling/x.py\n--- a/bil=\nling/x.py\n+++ b/bil=\nling/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    mkdirSync(join(d, 'pd'), { recursive: true }); writeFileSync(join(d, 'pd', 'x.diff'), diff('billing/x.py'));
    writeFileSync(join(d, 'pad.diff'), `diff --git ${'a '.repeat(750000)}\n${diff('billing/x.py')}`);
    writeFileSync(join(d, 'dd.diff'), '--- a//billing/x.py\n+++ b//billing/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'many.diff'), Array.from({ length: 130000 }, (_, k) => `--- a/src/n${k}\n+++ b/src/n${k}\n`).join('') + diff('billing/x.py'));
    writeFileSync(join(d, 'series'), '# This series applies on GIT commit 0\n--- a/src/x.py\n+++ b/src/x.py\n');
    writeFileSync(join(d, 'lnk.diff'), 'diff --git a/src/lnk b/src/lnk\nnew file mode 120000\n--- /dev/null\n+++ b/src/lnk\n@@ -0,0 +1 @@\n+../billing/x.py\n'
      + '\\ No newline at end of file\n');
    writeFileSync(join(d, 'quoted.diff'), `--- "${'ab'.repeat(4000000)}\n`);
    writeFileSync(join(d, '{p,s}.diff'), diff('src/x.py'));
    writeFileSync(join(d, 'm.diff'), `${diff('src/x.py')}Index: billing/x.py\n--- billing/x.py\n+++ billing/x.py\n1c1\n< a\n---\n> b\n`);
    writeFileSync(join(d, 'cte.mbox'), 'From 0 Mon Sep 17 00:00:00 2001\nSubject: x\nContent-Transfer-Encoding: "quoted-printable"\n\n---\n'
      + `${diff('src/x.py')}=64iff --git a/billing/x.py b/billing/x.py\n`);
    writeFileSync(join(d, 'flowed.mbox'), 'From 0 Mon Sep 17 00:00:00 2001\nSubject: x\nContent-Type: text/plain; charset=UTF-8; format=flowed; delsp=yes\n'
      + 'Content-Transfer-Encoding: 7bit\n\n---\ndiff --git a/bil \nling/x.py b/bil \nling/x.py\n'
      + '--- a/bil \nling/x.py\n+++ b/bil \nling/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'hid.diff'), `${diff('src/x.py')}  @@ -1,2 +1,2 @@\n--- a/billing/x.py\n+++ b/billing/x.py\n@@ -1 +1 @@\n-a\n+b\n`);
    writeFileSync(join(d, 'sp.diff'), '--- a/billing/x.py /../../src/x.py\n+++ b/billing/x.py /../../src/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'hdr.diff'), 'diff --git a/src/x.py b/billing/z.py\nsimilarity index 100%\nrename from src/q\nrename to src/r\n');
    writeFileSync(join(d, 'cr.mbox'), 'From 0 Mon Sep 17 00:00:00 2001\nSubject: x\nContent-Transfer-Encoding: 7bit\rbase64\n\n---\n' + diff('src/x.py'));
    writeFileSync(join(d, 'tab.diff'), `${diff('src/x.py')}diff --git a/billing/x.py\tb/billing/x.py\nindex 7898192..6178079 100644\n@@ -1 +1 @@\n-a\n+b\n`);
    writeFileSync(join(d, 'q2.diff'), `${diff('src/x.py')}diff --git a/billing/x.py "b/billing/x.py"\nold mode 100644\nnew mode 100755\n`);
    writeFileSync(join(d, 'junk.diff'), 'diff --git a/billing/x.py\tb/billing/x.py\nold mode 100644\nnew mode 100755\nJUNK\n--- a/src/x.py\n+++ b/src/x.py\n'
      + '@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'blank.diff'), 'diff --git a/billing/x.py\tb/billing/x.py\nnew file mode 100644\n\n--- a/src/x.py\n+++ b/src/x.py\n'
      + '@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, '3'), diff('src/x.py'));
    writeFileSync(join(d, 'self.diff'), diff('self.diff'));
    try { symlinkSync('/proc/self/cwd/p.diff', join(d, 'proc.diff')); } catch (e) { /* exists */ }
    writeFileSync(join(d, 'nul.diff'), '--- a/billing/x.py\0/../../src/x.py\n+++ b/billing/x.py\0/../../src/x.py\n@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'sp2.diff'), '--- a/billing/x.py 2020-01-01 00:00:00.000000000 +0000\n+++ b/billing/x.py 2020-01-01 00:00:00.000000000 +0000\n'
      + '@@ -1 +1 @@\n-a\n+b\n');
    writeFileSync(join(d, 'dbl.diff'), `--- a/${d}/billing/x.py\n+++ b/${d}/billing/x.py\n@@ -1 +1 @@\n-a\n+b\n`.replace(/a\//, 'a//').replace(/b\//, 'b//'));
    writeFileSync(join(d, 'dellnk.diff'), 'diff --git a/src/lnk b/src/lnk\ndeleted file mode 120000\n--- a/src/lnk\n+++ /dev/null\n@@ -1 +0,0 @@\n'
      + '-../billing/x.py\n\\ No newline at end of file\n');
    writeFileSync(join(d, 'ctx.diff'), '*** billing/x.py\n--- billing/x.py\n***************\n*** 1 ****\n! a\n--- 1 ----\n! b\n');
  };

  test('git apply, git am and patch on a high-risk path block as an Edit there does; a diff of other paths, a check and a dry run pass', async () => {
    const d = repo();
    files(d);
    const blocks = ['git apply p.diff', 'git apply -v --index p.diff', 'git apply < p.diff', 'git apply - < p.diff', `git apply ${join(d, 'p.diff')}`,
      `git apply <<'EOF'\n${diff('billing/x.py')}EOF`, 'cat p.diff | git apply', 'git apply -p0 p0.diff', 'git apply --directory=billing inner.diff',
      'cd ./src && git apply ../p.diff', 'git -C src apply ../p.diff', 'git apply mv.diff', 'git am p.mbox', 'git apply -R p.diff',
      // verifier round 1: every operand, git's overriding flags, a plain diff from a subdirectory, padded names, side files
      'git apply src.diff p.diff', 'git apply - p.diff < src.diff', 'git am src.mbox p.mbox', 'git apply --check --apply p.diff',
      'git apply --check --no-check p.diff', 'git apply --stat --no-stat p.diff', 'git -C billing apply ../plain.diff',
      'cd ./billing && git apply ../plain.diff', 'patch -p0 < ws.diff', 'patch -b -B billing/ -p1 < src.diff', 'patch -p1 -r billing/r.rej < src.diff',
      // verifier round 3: every `patch` option that takes a value, doubled slashes
      'patch --read-only ignore billing/x.py < p.diff',
      'patch -x 1 billing/x.py < p.diff', 'patch --debug 1 billing/x.py < p.diff', 'patch -p1 < dd.diff',
      // verifier round 6: a file git apply writes itself
      'git apply --build-fake-ancestor billing/idx src.diff', 'git --bare -C billing apply ../inner.diff', 'git apply --unsafe-paths dbl.diff',
      'git apply -R dellnk.diff',
      // verifier round 14: side files a read-only form still writes, runner long options with a separate value, git's dashed binary
      'patch --dry-run -o billing/x.py -p1 -i src.diff', 'git apply --stat --build-fake-ancestor=billing/idx src.diff',
      'env --unset FOO git apply p.diff', 'timeout --signal KILL 5 git apply p.diff', 'nice --adjustment 5 git apply p.diff',
      'sudo --user root git apply p.diff', '/usr/lib/git-core/git-apply p.diff',
      // verifier round 18: an apply inside ${…} or run as a coprocess
      'echo ${x:-$(git apply p.diff)}',
      // verifier round 4: a link a diff creates to a high-risk file (as `ln -s` is judged)
      'git apply lnk.diff',
      'patch -p1 < p.diff', 'patch -p1 -i p.diff', 'patch --strip=1 --input=p.diff', 'patch < p0.diff -p0', 'cd ./billing && patch -p2 < ../p.diff',
      'patch billing/x.py p.diff', `cat > q.diff <<'EOF' && git apply q.diff\n${diff('billing/x.py')}EOF`, 'sudo git apply p.diff'];
    for (const c of blocks) {
      const r = await run(GUARD, { input: bash(d, c), cwd: d });
      assert.ok(r.ms < HOOK_BUDGET_MS, `${c}: ${r.ms} ms`);
      assertBlocked(r, 'billing/', '/devanity allow billing/**');
      assert.ok(r.stderr.startsWith('devanity: blocked Bash on billing/'), `${c}: ${r.stderr}`);
    }
    // more names than the guard judges in the hook budget: refused whole, never let through (verifier round 3)
    const huge = await run(GUARD, { input: bash(d, 'git apply quoted.diff quoted.diff quoted.diff p.diff'), cwd: d });
    assert.ok(huge.ms < HOOK_BUDGET_MS, `${huge.ms} ms`); assert.equal(huge.code, 2, huge.stderr);
    const many = await run(GUARD, { input: bash(d, 'git apply many.diff'), cwd: d });
    assert.equal(many.code, 2, many.stderr); assert.ok(many.ms < HOOK_BUDGET_MS, `${many.ms} ms`);
    const ev = events(d).filter((e) => e.kind === 'blocked' && !e.too_costly);
    assert.ok(ev.length >= blocks.length && ev.every((e) => e.rule && e.rule.glob === 'billing/**'), JSON.stringify(ev));
    const passes = ['git apply src.diff', 'patch -p1 < src.diff', 'git apply --check p.diff', 'git apply --stat p.diff', 'git apply --numstat --summary p.diff',
      'patch -p1 --dry-run < p.diff', 'git apply look.diff', 'cat p.diff', 'git diff > out.diff'];
    for (const c of passes) assertAllowed(await run(GUARD, { input: bash(d, c), cwd: d }));
    const unresolved = events(d).filter((e) => e.kind === 'unresolved_write').flatMap((e) => e.paths);
    assert.ok(unresolved.every((x) => x === '<diff: quoted.diff>'), `a diff the guard read is never unresolved: ${unresolved}`);
    // many commands, each an apply of a missing file: judged inside the hook budget, never past it (verifier round 10)
    const lines = [Array.from({ length: 8000 }, (_, k) => `git apply n${k}.diff`), Array.from({ length: 8000 }, (_, k) => `cat n${k}.diff | git apply`)];
    for (const line of lines.map((l) => l.join('; '))) {
      const r = await run(GUARD, { input: bash(d, line), cwd: d });
      assert.ok(r.ms < HOOK_BUDGET_MS, `${r.ms} ms`); assert.ok(r.code === 0 || r.code === 2, r.stderr);
    }
  });

  test('a diff the guard cannot read is an unresolved write: traced, and held by the approved scope like any other', async () => {
    const unread = ['git apply missing.diff', 'curl -s https://example.invalid/x.diff | git apply', 'git apply <(cat p.diff)',
      'git apply $P', 'cd src && git apply ../p.diff',
      'printf x > p.diff && git apply p.diff', 'patch -p1 < ctx.diff', 'cd /tmp; git apply p.diff', 'git apply',
      // verifier round 1: text the shell expands, a patch file something earlier in the command may rewrite, a directory or alias not followed
      `git apply <<EOF\n${diff('src/x.py')}$(cat p.diff)\nEOF`, `git apply <<< "$(cat p.diff)"`, 'git apply meta.diff && git apply q.diff',
      'perl -pi -e s/src/billing/g q.diff && git apply q.diff', 'env -C billing patch -p2 < p.diff', 'git -c alias.ap=apply ap p.diff',
      // verifier round 2: a mail git decodes, aliases from the command line, a patch file an earlier write may land on
      'git am qp.mbox', 'A=apply git --config-env=alias.x=A x p.diff', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=apply git x p.diff',
      'f=src.dif && cp p.diff ${f}f && git apply src.diff', 'cp -r pd/. qd && git apply qd/x.diff',
      // verifier round 3: stdin given twice (a pipe and a redirect, or a redirect on another descriptor), configuration exported earlier
      'git apply < p.diff 3< src.diff', 'cat src.diff | git apply < p.diff', 'cat src.diff | git apply 0<p.diff', 'patch -K -p1 < p.diff',
      // verifier round 4: a series of patch files git am opens itself, a here-string the shell decodes
      'git am series', `git apply <<< $'${diff('billing/x.py').replace(/\n/g, '\\n')}'`,
      'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=apply && git x p.diff',
      // verifier round 5: a name the shell expands, a line patch reads that the guard does not, an earlier command that may write
      'git apply {p,s}.diff', 'patch -p0 < m.diff', 'git stash -q && git apply p.diff',
      // verifier round 6: an append is not the file's whole text, -d moves add up, a backup -Y places, an encoding git decodes
      `cat >> p.diff <<'EOF'\n${diff('src/x.py')}EOF\ngit apply p.diff`, 'patch -d src -d .. -p1 -i p.diff', 'patch -b -Y ../billing/ -p1 -i src.diff',
      'git am cte.mbox',
      // verifier round 7: a mail git am rejoins, a reader that writes with --output, a heredoc write that may fail before an apply that still runs
      'git am flowed.mbox',
      // verifier round 8: lines at another indent, two stdins for the writer, a background job, a name with a blank, a variable set
      // by a builtin, a reader named by a path, an indented diff (patch reads it, git does not)
      'git apply hid.diff', 'patch -p1 -i hid.diff', `cat > n.diff <<'EOF' <<< "$(cat p.diff)" && git apply n.diff\n${diff('src/x.py')}EOF`,
      "git apply q.diff & sed -i 's/src/billing/g' q.diff; wait", 'patch -p1 -i sp.diff',
      'printf -v GIT_WORK_TREE %s billing && export GIT_WORK_TREE && git apply src.diff', './ls && git apply q.diff', 'patch -p1 < ind.diff',
      // verifier round 9: a here-string the shell expands from ~, a heredoc writer that may not run before the apply
      `git apply <<< ~/"\n${diff('src/x.py')}"`, `true || cat > q.diff <<'EOF' && git apply q.diff\n${diff('src/x.py')}EOF`,
      `if true; then :; else cat > q.diff <<'EOF'\n${diff('src/x.py')}EOF\nfi && git apply q.diff`,
      // verifier round 10: a group feeding the pipe, a header whose names patch reads and the guard cannot split, a stored patch,
      // an encoding past a carriage return
      '(cat p.diff; cat src.diff) | git apply', '{ cat p.diff; cat src.diff; } | git apply', 'if true; then cat p.diff; cat src.diff; fi | git apply',
      'patch -p1 < hdr.diff', 'git am --continue < src.diff', 'git am --skip < src.diff', 'git am cr.mbox',
      // verifier round 11: a backup suffix patch takes from the environment, a 3-way apply that may follow a rename, git configured
      // inside the command (hooks, defaults)
      'SIMPLE_BACKUP_SUFFIX=g/x.py patch -b -p1 -i src.diff', 'export VERSION_CONTROL=numbered && patch -b -p1 -i src.diff', 'git am -3 src.mbox',
      'git apply --3way src.diff', 'git -c am.threeWay=true am src.mbox', 'git -c core.hooksPath=h am src.mbox',
      // verifier round 12: a `diff --git` header the guard cannot split, in a diff where another file is read (git writes by the
      // header's name when the file has no ---/+++ lines), and one too long to split
      'git apply tab.diff', 'git apply q2.diff', 'git apply pad.diff',
      // verifier round 13: an unsplit header whose section git closes before a later patch's --- line, an apply run through eval
      'git apply junk.diff', 'git apply blank.diff', 'eval git apply p.diff', 'builtin eval patch -p1 -i p.diff',
      // verifier round 14: a descriptor duplicated, never a file named by its number
      'exec 3<p.diff; git apply <&3', "env --split-string='git apply p.diff'", "env -S'git apply p.diff'",
      // verifier round 15: runner options in forms the reader does not parse (clusters, abbreviations, escapes), a non-truncating
      // writer, a descriptor copied onto stdin
      "env -vS 'git apply p.diff'", "env --split-s='git apply p.diff'", 'env -iu X git apply p.diff', 'timeout --sig KILL 5 git apply p.diff',
      'nice --adj 5 git apply p.diff', "env -S 'git\\_apply\\_p.diff'", `env -S "sh -c 'git apply p.diff'"`,
      `cat 1<>q.diff <<'EOF' && git apply q.diff\n${diff('src/x.py')}EOF`, 'exec 3<p.diff; git apply <src.diff 0>&3',
      // verifier round 16: a redirect on another descriptor is not stdin, a loop rewrites the file between runs, a path the guard
      // would open in its own process, an alias env -S expands
      '{ git apply 3<src.diff; } < p.diff', '(git apply 3<src.diff) < p.diff', 'while git apply q.diff; do cp p.diff q.diff; done',
      'cd ./src && git -C .. apply < /proc/self/cwd/q.diff', "X=apply env -S 'git ${X} p.diff'",
      // verifier round 17: configuration the guard is not certain of (any case, include.path, --git-dir, HOME set any way, -C not
      // followed) before a subcommand that is not a builtin; a diff in a loop that rewrites its own file
      "git -c Alias.foo='apply p.diff' foo", 'git -c include.path=cfg foo', 'git --git-dir=x.git foo', 'read HOME <<< h; git foo',
      'for HOME in h; do git foo; done', 'HOME= HOME+=h git foo', 'V=vendor; git -C "$V" foo',
      // verifier round 18: constructs the shell reader does not model, around an apply
      'coproc N { patch -p1 -i p.diff; }; wait', 'coproc git apply p.diff; wait',
      "test -v 'a[$(git apply p.diff)]'",
      // verifier round 19: abbreviated git options (a resume, three-way, one git does not list here), a variable name built by
      // expansion before git, a diff file linked into /proc
      'git am --sk < src.mbox', 'git am --3w src.mbox', 'git apply --unknown-opt src.diff', 'X=HO; export "${X}ME=h"; git foo',
      'X=GI; export "${X}T_DIR=x"; git apply src.diff', 'git apply proc.diff',
      // verifier round 20: a command word or git subcommand the shell builds, a name cut at a NUL
      'S=apply; git $S p.diff', 'git {apply,} p.diff', 'G=git; $G apply p.diff', '$(which git) apply p.diff', '/usr/bin/pat?h -p1 -i p.diff',
      'git apply nul.diff',
      // verifier round 21: a bare git (no work tree), a name past a space git may read as a timestamp, `//` git keeps with
      // --unsafe-paths, a link a reversed diff creates
      'git apply sp2.diff', 'while git apply --reject self.diff; do :; done',
      `! cat > q.diff <<'EOF' && git apply q.diff\n${diff('src/x.py')}EOF`,
      'git diff --output=p.diff HEAD -- billing; git apply p.diff', `cat > q.diff <<'EOF'\n${diff('src/x.py')}EOF\ngit apply q.diff`];
    for (const withCeiling of [false, true]) {
      const d = repo();
      files(d);
      mkdirSync(join(d, 'src', 'upload'), { recursive: true });
      if (withCeiling) {
        ledger.append(d, 'contracts', { id: 'C-1', phase: 'EXECUTE', intent: 'retries', scope: 'src/upload/**', proof: 'npm test' }, sid);
        await run(MODE, { input: prompt(d, '/devanity decide G-1 approve --path src/api/**'), cwd: d });
      }
      for (const c of unread) {
        const before = events(d).filter((e) => e.kind === 'unresolved_write').length;
        const r = await run(GUARD, { input: bash(d, c), cwd: d });
        if (withCeiling) assertBlocked(r, 'C-1'); else assertAllowed(r);
        assert.equal(events(d).filter((e) => e.kind === 'unresolved_write').length, before + 1, `${c} (ceiling: ${withCeiling}) is traced`);
      }
      assert.equal(events(d).filter((e) => e.kind === 'guard_error').length, 0, 'the guard never failed open');
      // asking a tool its version or help applies nothing (verifier round 2)
      for (const c of ["env -S 'git status'", 'patch --version', 'git apply -h', 'git am --show-current-patch', 'git am --quit',
        'git apply --check --no-add p.diff',
        'git apply --stat --no-apply p.diff',
        'git apply --summary --no-recount p.diff']) assertAllowed(await run(GUARD, { input: bash(d, c), cwd: d }));
    }
  });

  // verifier round 5: the shell opens stdin from the directory the command runs in, never from git's -C
  test('a diff given on stdin is read from the directory the shell runs in', async () => {
    const d = repo();
    files(d);
    writeFileSync(join(d, 'p.diff'), diff('src/x.py'));
    writeFileSync(join(d, 'src', 'p.diff'), diff('billing/x.py'));
    const cwd = join(d, 'src');
    for (const c of ['git -C .. apply < p.diff', 'cat p.diff | git -C .. apply']) {
      assertBlocked(await run(GUARD, { input: bash(cwd, c), cwd }), 'billing/x.py', '/devanity allow billing/**');
    }
  });

  // verifier round 11: a repository that turns three-way on for git am
  test('git am in a repository whose config turns three-way on is an unresolved write', async () => {
    const d = repo();
    files(d);
    spawnSync('git', ['config', 'am.threeWay', 'true'], { cwd: d });
    const before = events(d).filter((e) => e.kind === 'unresolved_write').length;
    assertAllowed(await run(GUARD, { input: bash(d, 'git am src.mbox'), cwd: d }));
    assert.equal(events(d).filter((e) => e.kind === 'unresolved_write').length, before + 1);
  });

  // verifier round 14: a work tree the repository's own config places elsewhere
  test('git apply in a repository whose config sets core.worktree is an unresolved write', async () => {
    const d = repo();
    files(d);
    spawnSync('git', ['config', 'core.worktree', join(d, 'billing')], { cwd: d });
    const before = events(d).filter((e) => e.kind === 'unresolved_write').length;
    await run(GUARD, { input: bash(d, 'git apply src.diff'), cwd: d });
    assert.equal(events(d).filter((e) => e.kind === 'unresolved_write').length, before + 1);
  });

  // verifier round 16: an alias the repository's own config defines; a redirect on another descriptor writes nothing
  test('an alias the repository config defines is an unresolved write; git apply 3<file is not a block', async () => {
    const d = repo();
    files(d);
    writeFileSync(join(d, '.git', 'config'), `${readFileSync(join(d, '.git', 'config'), 'utf8')}[core][alias] ap = apply\n`);
    const before = events(d).filter((e) => e.kind === 'unresolved_write').length;
    assertAllowed(await run(GUARD, { input: bash(d, 'git ap p.diff'), cwd: d }));
    assert.equal(events(d).filter((e) => e.kind === 'unresolved_write').length, before + 1);
    assertAllowed(await run(GUARD, { input: bash(d, 'git apply 3<p.diff'), cwd: d }));
    assertAllowed(await run(GUARD, { input: bash(d, 'git status'), cwd: d }));
    assertAllowed(await run(GUARD, { input: bash(d, "git -c color.ui=never status"), cwd: d }));
  });

  // verifier round 18: the tree git really uses (a .git it skips, a FIFO, a link in -C, core.worktree in any form)
  test('the tree is the one git finds: a .git it skips, a link and core.worktree on the section line are followed or unresolved', async () => {
    const d = repo();
    files(d);
    mkdirSync(join(d, 'src', '.git'));
    assertBlocked(await run(GUARD, { input: bash(d, `git -C src apply ${join(d, 'p.diff')}`), cwd: d }), 'billing/x.py');
    const f = repo();
    files(f);
    spawnSync('mkfifo', [join(f, 'src', '.git')]);
    const r = await run(GUARD, { input: bash(join(f, 'src'), 'git apply ../p.diff'), cwd: join(f, 'src') });
    assert.ok(r.ms < HOOK_BUDGET_MS, `${r.ms} ms`); assertBlocked(r, 'billing/x.py');
    const l = repo();
    files(l);
    mkdirSync(join(l, 'w', '.git'), { recursive: true }); writeFileSync(join(l, 'w', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    symlinkSync('../src', join(l, 'w', 'l'));
    assertBlocked(await run(GUARD, { input: bash(l, `git -C w/l/.. apply ${join(l, 'p.diff')}`), cwd: l }), 'billing/x.py');
    // verifier round 21: a .git git does not accept (HEAD alone), core.bare, a long line of applies inside the budget
    const h = repo({ rules: { version: 1, paths: { 'src/billing/**': { tier: 'high-risk' } } } });
    files(h);
    mkdirSync(join(h, 'src', 'billing'), { recursive: true }); writeFileSync(join(h, 'src', 'billing', 'x.py'), 'a\n');
    mkdirSync(join(h, 'src', '.git')); writeFileSync(join(h, 'src', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(h, 'g.diff'), diff('src/billing/x.py'));
    assertBlocked(await run(GUARD, { input: bash(join(h, 'src'), 'git apply ../g.diff'), cwd: join(h, 'src') }), 'src/billing/x.py');
    const b = repo();
    files(b);
    spawnSync('git', ['config', 'core.bare', 'true'], { cwd: b });
    // core.bare: no work tree, so git applies where it runs, as for a repository it refuses
    const rb = await run(GUARD, { input: bash(join(b, 'billing'), 'git apply ../inner.diff'), cwd: join(b, 'billing') });
    assert.equal(rb.code, 2, rb.stderr); assert.ok(rb.stderr.includes('billing/x.py'), rb.stderr);
    const many = `${'git am a;'.repeat(14500)}git apply p.diff`;
    const t = await run(GUARD, { input: bash(b, many), cwd: b });
    assert.ok(t.ms < HOOK_BUDGET_MS, `${t.ms} ms`);
    if (process.getuid && process.getuid() === 0) {   // a repository another user owns: git refuses it (dubious ownership)
      const o = repo();
      files(o);
      spawnSync('chown', ['-R', 'nobody', join(o, '.git')]);
      const ro = await run(GUARD, { input: bash(join(o, 'billing'), 'git apply ../inner.diff'), cwd: join(o, 'billing') });
      spawnSync('chown', ['-R', String(process.getuid()), join(o, '.git')]);
      assert.equal(ro.code, 2, ro.stderr); assert.ok(ro.stderr.includes('billing/x.py'), ro.stderr);
    }
    const c = repo();
    files(c);
    writeFileSync(join(c, '.git', 'config'), `${readFileSync(join(c, '.git', 'config'), 'utf8')}[core] worktree = ${join(c, 'billing')}\n`);
    const before = events(c).filter((e) => e.kind === 'unresolved_write').length;
    await run(GUARD, { input: bash(c, 'git apply src.diff'), cwd: c });
    assert.equal(events(c).filter((e) => e.kind === 'unresolved_write').length, before + 1);
  });

  // verifier round 19: bash's `cd ..` is logical (from the link it came through); a long && chain is judged inside the budget
  test('cd .. after a link returns where bash returns; a long && chain before an apply stays inside the hook budget', async () => {
    const d = repo();
    files(d);
    mkdirSync(join(d, 'src', 'inner'), { recursive: true });
    symlinkSync(join(d, 'src', 'inner'), join(d, 'l'));
    writeFileSync(join(d, 'src', 'p.diff'), diff('src/x.py'));
    assertBlocked(await run(GUARD, { input: bash(d, 'cd ./l && cd .. && git apply p.diff'), cwd: d }), 'billing/x.py');
    // a -C deeper than any path the system takes: not followed, inside the budget, never a guard error
    const deep = await run(GUARD, { input: bash(d, `git -C ${'z/'.repeat(20000)} apply p.diff; git apply p.diff`), cwd: d });
    assert.ok(deep.ms < HOOK_BUDGET_MS, `${deep.ms} ms`); assert.equal(deep.code, 0, deep.stderr);
    assert.ok(events(d).some((e) => e.kind === 'unresolved_write'), 'traced: the first apply may change what the second reads');
    assert.equal(events(d).filter((e) => e.kind === 'guard_error').length, 0);
    const chain = `cat > f.diff <<'EOF' && ${Array.from({ length: 20000 }, () => ':').join(' && ')} && git apply f.diff\n${diff('billing/x.py')}EOF`;
    const r = await run(GUARD, { input: bash(d, chain), cwd: d });
    assert.ok(r.ms < HOOK_BUDGET_MS, `${r.ms} ms`); assert.equal(r.code, 2, r.stderr);
  });

  test('a diff on a `write: oracle` path goes through and owes the proof, as an Edit there does', async () => {
    const d = repo({ rules: { version: 1, paths: { 'billing/**': { tier: 'high-risk', write: 'oracle', check: 'node -e 0' } } } });
    files(d);
    spawnSync('git', ['add', '-A'], { cwd: d });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'c'], { cwd: d });
    spawnSync(process.execPath, [join(hooksDir, 'devanity-inject.js'), 'SessionStart'], { cwd: d, env: baseEnv(),
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: d, source: 'startup' }) });
    const r = await run(GUARD, { input: bash(d, 'git apply p.diff'), cwd: d });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).hookSpecificOutput.additionalContext.includes('write: oracle'), r.stdout);
    assert.deepEqual(events(d).filter((e) => e.kind === 'oracle_write').map((e) => [e.tool, e.path, e.glob]), [['Bash', 'billing/x.py', 'billing/**']]);
  });
});
