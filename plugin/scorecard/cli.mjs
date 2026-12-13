#!/usr/bin/env node
// The registry from a terminal or an agent's shell. Who writes is decided here, never by the
// caller's word alone: inside an agent session every write is the agent's.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DIR, RegistryError, ReadError, floor, history, list, load, loadAt, openProposals, openRegistry, period, readScorecard, series, verify,
} from './core/index.mjs';
import { observationsFromBalance, ProviderError } from './providers/balance.mjs';
import { observationsFromLedger } from './providers/devanity.mjs';
import { signals } from './signals.mjs';
import { applyPack, readPack, PackError } from './packs/apply.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const USAGE = `devanity scorecard: a registry of scorecards

  read <scorecard> --period <p> [--subject <key>] [--as-of <instant>] [--floor] [--json]
  series <subject> <measure> [--as-of <instant>] [--json]
  signals <subject> <measure> [--as-of <instant>] [--json]   the series as a process chart
  history <key> [--json]
  list [--kind <k>] [--subject <key>] [--scorecard <key>] [--measure <key>] [--json]
  proposals [--json]
  record <file.json | ->                 a draft, or a list of drafts, written as you
  propose <file.json | -> --rationale <why>
  accept <proposal-id>
  pack apply <pack> --subject <key> [--scorecard <key>] [--with-criteria]
  import balance <assessment.json | -> --subject <key> --period <p>
  import devanity --subject <key> --period <p>   this repository's Devanity ledger
  verify [--base <git ref>]

  --registry <dir>   default ${DEFAULT_DIR}
  --as <kind:id>     who writes, outside an agent session: human:<id> or tool:<id>
                     (or DEVANITY_PRINCIPAL); inside one, every write is the agent's

periods: 2026, 2026-Q4, 2026-12, 2026-W50, 2026-12-12`;

class UsageError extends Error {}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const booleans = new Set(['json', 'floor', 'with-criteria', 'help']);
  // A flag nobody reads is a typo, and a typo in --registry would write somewhere else in silence.
  const valued = new Set(['as', 'as-of', 'base', 'kind', 'measure', 'period', 'rationale', 'registry', 'scorecard', 'subject']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '-') positional.push(a);
    else if (booleans.has(a.slice(2))) flags[a.slice(2)] = true;
    else if (!valued.has(a.slice(2))) throw new UsageError(`${a} is no flag\n\n${USAGE}`);
    else if (i + 1 >= argv.length || argv[i + 1] === '') throw new UsageError(`${a} needs a value`);
    else flags[a.slice(2)] = argv[++i];
  }
  return { positional, flags };
}

/** Who writes. An agent session is an agent whatever it says; anyone else names themselves. */
export function principal(env, as) {
  // Set at all, even empty, is an agent session: an empty value is no way out of being one.
  if (env.CLAUDECODE !== undefined) {
    if (as && !as.startsWith('agent:')) throw new UsageError(`an agent session writes as an agent, never as ${as}: propose what a person should define`);
    return { kind: 'agent', id: as?.slice('agent:'.length) || env.DEVANITY_AGENT || 'claude-code' };
  }
  const named = as ?? env.DEVANITY_PRINCIPAL;
  const m = /^(human|tool|agent):(.+)$/.exec(named ?? '');
  if (!m) throw new UsageError('name who writes: --as human:<id> or --as tool:<id> (or set DEVANITY_PRINCIPAL)');
  return { kind: m[1], id: m[2] };
}

const readInput = (path, stdin) => {
  let text;
  try {
    text = path === '-' ? stdin() : readFileSync(path, 'utf8');
  } catch (e) {
    throw new UsageError(`${path} cannot be read: ${e.code ?? e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${path === '-' ? 'stdin' : path} is not JSON: ${e.message}`);
  }
};

// An instant as a date or a date and time, never whatever Date happens to parse: '5' is no instant.
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
function instantOf(text) {
  const m = INSTANT.exec(text);
  if (!m) return null;
  const d = new Date(text.length === 10 ? `${text}T00:00:00.000Z` : text);
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime()) || calendar.getUTCMonth() !== Number(m[2]) - 1 || calendar.getUTCDate() !== Number(m[3])) return null;
  return d;
}

// Writes a list in order; a registry only grows, so a failure part way names what already landed.
function each(input, write, label) {
  const written = [];
  for (const d of Array.isArray(input) ? input : [input]) {
    try {
      written.push(write(d));
    } catch (e) {
      if (written.length && e instanceof RegistryError) throw new RegistryError(`${e.message}\nalready written: ${written.map(label).join('; ')}`);
      throw e;
    }
  }
  return written;
}

const LABEL = { 'not-measurable': 'not measurable', 'not-applicable': 'not applicable' };
const counts = (d) => Object.entries(d).filter(([, v]) => v > 0).map(([k, v]) => `${LABEL[k] ?? k} ${v}`).join(' · ') || 'nothing observed';

function renderResult(m, r) {
  const where = r.instance ? ` [${r.instance}]` : '';
  const what = r.value !== undefined ? `${r.value}${m.unit ? ` ${m.unit}` : ''}` : r.missing ? `not measurable: ${r.missing}` : r.reason ? `not applicable: ${r.reason}` : '';
  const who = r.origin ? ` (${r.origin}, ${r.by.kind}:${r.by.id})` : '';
  const why = r.source === 'judgment' ? ` judged by ${r.judgment.by.id}: ${r.judgment.reason}${r.rule ? `; the rule says ${r.rule}` : ''}` : r.note ? ` (${r.note})` : '';
  return `${where} ${what ? `${what} → ` : ''}${r.status}${who}${why}`.trim();
}

export function renderRead(read, verdict) {
  const out = [];
  const c = read.scorecard;
  out.push(`${c.title} · subject ${c.subject} · period ${read.period}${read.asOf ? ` · as of ${read.asOf}` : ''}`);
  out.push(counts(read.distribution));
  if (verdict) out.push(`floor: ${verdict}`);
  if (read.worst.length) out.push(`worst: ${read.worst.map((w) => `${w.measure}${w.instance ? `[${w.instance}]` : ''} ${w.status}`).join(', ')}`);
  const walk = (n, depth) => {
    const pad = '  '.repeat(depth);
    out.push(`${pad}${n.title} (${n.type}${n.owner ? `, ${n.owner}` : ''}): ${counts(n.distribution)}`);
    for (const m of n.measures ?? []) {
      if (m.results.length === 1) out.push(`${pad}  - ${m.title}: ${renderResult(m, m.results[0])}`);
      else {
        out.push(`${pad}  - ${m.title}: ${counts(m.distribution)}`);
        for (const r of m.results) out.push(`${pad}      ${renderResult(m, r)}`);
      }
    }
    for (const i of n.initiatives ?? []) out.push(`${pad}  * initiative: ${i.title}${i.owner ? ` (${i.owner})` : ''}`);
    for (const ch of n.children ?? []) walk(ch, depth + 1);
  };
  for (const p of read.perspectives) walk(p, 0);
  if (read.hypotheses.length) {
    out.push('hypotheses, bets until a review tests them:');
    for (const h of read.hypotheses) out.push(`  ${h.from} → ${h.to} (${h.sign}${h.lag ? `, ${h.lag}` : ''}): ${h.status}${h.evidence ? `, ${h.evidence}` : ''}`);
  }
  if (read.proposals.length) out.push(`${read.proposals.length} open proposal(s): devanity scorecard proposals`);
  if (read.unreadable) out.push(`${read.unreadable.length} file(s) unreadable and not counted: devanity scorecard verify`);
  if (read.rejected) out.push(`${read.rejected.length} record(s) not admitted and not counted: devanity scorecard verify`);
  return out.join('\n');
}

const LEDGER = createRequire(import.meta.url)('../hooks/devanity-ledger.js');

// The ledger over the period, up to now: a period still running is read as far as it has come.
function fromLedger(cwd, state, target, at) {
  const p = period(target.period);
  if (!p) throw new UsageError(`${target.period} is no period`);
  if (p.start > at) throw new ProviderError(`${target.period} has not begun`);
  const until = Math.min(p.end.getTime() - 1, at.getTime());
  const stats = LEDGER.stats(cwd, until, { since: p.start.getTime() });
  if (!stats) throw new ProviderError('no ledger here: the Devanity ledger lives in a git repository');
  const window = `${p.start.toISOString()}..${new Date(until).toISOString()}`;
  return observationsFromLedger(stats, state, { ...target, window, held: p.start.getTime() >= at.getTime() - stats.window_days * 864e5 });
}


const SIDE = { above: 'upper', below: 'lower' };
function renderSignals(charts) {
  return charts.map((c) => {
    const head = `${c.instance ? `[${c.instance}] ` : ''}${c.values} values`;
    if (c.note) return `${head}: ${c.note}`;
    const lines = c.signals.map((x) => `  ${x.period}: ${x.value} ${x.rule === 'beyond' ? `beyond the ${SIDE[x.side]} limit` : `ends eight in a row ${x.side} the center`}${x.reading ? ` (${x.reading})` : ''}`);
    return [`${head}, center ${c.center}, limits ${c.lower} to ${c.upper}: ${c.signals.length ? `${c.signals.length} signal(s)` : 'no signal, the process is predictable'}`, ...lines].join('\n');
  }).join('\n');
}

/** Run one command. Returns { code, stdout, stderr } so a test drives exactly what a user runs. */
export function run(argv, { env = process.env, cwd = process.cwd(), stdin = () => readFileSync(0, 'utf8'), now = () => new Date() } = {}) {
  const out = [];
  const err = [];
  try {
    const { positional, flags } = parseArgs(argv);
    const [command, ...rest] = positional;
    if (!command || flags.help) {
      out.push(USAGE);
      return { code: command || flags.help ? 0 : 2, stdout: out.join('\n'), stderr: '' };
    }
    const ARITY = { read: 1, series: 2, signals: 2, history: 1, list: 0, proposals: 0, record: 1, propose: 1, accept: 1, pack: 2, import: 2, verify: 0 };
    if (ARITY[command] !== undefined && rest.length > ARITY[command]) throw new UsageError(`${command} takes ${ARITY[command]} argument(s); ${rest.slice(ARITY[command]).join(' ')} is one too many\n\n${USAGE}`);
    const dir = resolve(cwd, flags.registry ?? DEFAULT_DIR);
    const reg = openRegistry(dir);
    const emit = (value, text) => out.push(flags.json ? JSON.stringify(value, null, 2) : text(value));
    const need = (v, what) => {
      if (!v) throw new UsageError(`${command} needs ${what}`);
      return v;
    };
    const instant = flags['as-of'] === undefined ? undefined : instantOf(flags['as-of']);
    if (instant === null) throw new UsageError(`--as-of takes an instant, such as 2026-12-12 or 2026-12-12T15:00:00Z; ${flags['as-of']} is none`);
    const asOf = instant?.toISOString();
    // Who writes is settled before anything is read, so a refusal costs the caller nothing.
    const by = ['record', 'propose', 'accept', 'pack', 'import'].includes(command) ? principal(env, flags.as) : null;
    const write = (draft) => reg.write(draft, by, now());
    switch (command) {
      case 'read': {
        const read = readScorecard(reg.state(asOf), need(rest[0], 'a scorecard key'), { period: need(flags.period, '--period'), subject: flags.subject });
        const verdict = flags.floor ? floor(read.distribution) : undefined;
        emit(verdict ? { ...read, floor: verdict } : read, (r) => renderRead(r, verdict));
        break;
      }
      case 'series':
      case 'signals': {
        const state = reg.state(asOf);
        const rows = (command === 'series' ? series : signals)(state, need(rest[0], 'a subject'), need(rest[1], 'a measure'));
        emit(rows, command === 'series' ? (x) => x.map((p) => `${p.period}: ${p.results.map((r) => renderResult({}, r)).join('; ')}`).join('\n') : renderSignals);
        // Its value is the series, so what it could not count goes beside it, as `read` names it.
        if (state.unreadable?.length) err.push(`${state.unreadable.length} file(s) unreadable and not counted: devanity scorecard verify`);
        if (state.rejected.length) err.push(`${state.rejected.length} record(s) not admitted and not counted: devanity scorecard verify`);
        break;
      }
      case 'history':
        emit(history(reg.state(asOf), need(rest[0], 'a key')), (h) => h.versions.map((v) => `${v.id} ${v.by.kind}:${v.by.id}${v.retired ? ' retired' : ''}${v.accepts ? ` accepts ${v.accepts}` : ''}`).join('\n'));
        break;
      case 'list':
        emit(list(reg.state(asOf), { kind: flags.kind, subject: flags.subject, scorecard: flags.scorecard, measure: flags.measure }), (rs) => rs.map((r) => `${r.id} ${r.kind}${r.key ? ` ${r.key}` : ''} ${r.by.kind}:${r.by.id}`).join('\n'));
        break;
      case 'proposals':
        emit(openProposals(reg.state(asOf)), (ps) => ps.map((p) => `${p.id} ${p.proposes.kind} ${p.proposes.key} by ${p.by.kind}:${p.by.id}: ${p.rationale}`).join('\n') || 'no open proposal');
        break;
      case 'record': {
        const input = readInput(need(rest[0], 'a file, or - for stdin'), stdin);
        const written = each(input, write, (r) => `${r.id} ${r.kind}${r.key ? ` ${r.key}` : ''}`);
        emit(written, (rs) => rs.map((r) => `${r.id} ${r.kind}${r.key ? ` ${r.key}` : ''}`).join('\n'));
        break;
      }
      case 'propose': {
        const input = readInput(need(rest[0], 'a file, or - for stdin'), stdin);
        const rationale = need(flags.rationale, '--rationale');
        const written = each(input, (d) => write({ kind: 'proposal', proposes: d, rationale }), (r) => `${r.id} proposes ${r.proposes.kind} ${r.proposes.key}`);
        emit(written, (rs) => rs.map((r) => `${r.id} proposes ${r.proposes.kind} ${r.proposes.key}`).join('\n'));
        break;
      }
      case 'accept': {
        const id = need(rest[0], 'a proposal id');
        const p = reg.state().proposals.get(id);
        if (!p) throw new UsageError(`${id} is no proposal`);
        // Accepting is defining now: the version in force now is the one superseded.
        const proposed = { ...p.record.proposes, accepts: id };
        delete proposed.supersedes;
        const r = write(proposed);
        emit(r, (x) => `${x.id} ${x.kind} ${x.key} accepts ${id}`);
        break;
      }
      case 'pack': {
        if (rest[0] !== 'apply') throw new UsageError('pack apply <pack> --subject <key>');
        const pack = readPack(need(rest[1], 'a pack name or file'), join(HERE, 'packs'));
        const written = applyPack(reg, pack, { subject: need(flags.subject, '--subject'), scorecard: flags.scorecard, criteria: Boolean(flags['with-criteria']), by, now });
        emit(written, (rs) => `${rs.length} record(s) written as ${by.kind}:${by.id}${by.kind === 'human' ? '' : ': proposals, for a person to accept'}`);
        break;
      }
      case 'import': {
        const target = { subject: need(flags.subject, '--subject'), period: need(flags.period, '--period') };
        let draft;
        if (rest[0] === 'balance') draft = observationsFromBalance(readInput(need(rest[1], 'an assessment, or - for stdin'), stdin), reg.state(), target);
        else if (rest[0] === 'devanity' && rest.length === 1) draft = fromLedger(cwd, reg.state(), target, now());
        else throw new UsageError('import balance <assessment.json | -> --subject <key> --period <p> | import devanity --subject <key> --period <p>');
        const r = write(draft);
        emit(r, (x) => `${x.id} observation of ${x.items.length} item(s) for ${x.subject} in ${x.period}`);
        break;
      }
      case 'verify': {
        const { records, problems } = load(dir);
        const base = flags.base ? loadAt(dir, flags.base) : undefined;
        const all = [...problems, ...(base?.problems ?? []), ...verify(records, { base: base?.records })];
        emit(all, (ps) => (ps.length ? ps.join('\n') : `${records.length} record(s): every one well formed, admitted, and only added to${base ? ` since ${flags.base}` : ''}`));
        return { code: all.length ? 1 : 0, stdout: out.join('\n'), stderr: '' };
      }
      default:
        throw new UsageError(`unknown command ${command}\n\n${USAGE}`);
    }
    return { code: 0, stdout: out.join('\n'), stderr: err.join('\n') };
  } catch (e) {
    if (e instanceof UsageError) return { code: 2, stdout: '', stderr: e.message };
    if (e instanceof RegistryError || e instanceof ReadError || e instanceof PackError || e instanceof ProviderError) return { code: 1, stdout: '', stderr: e.message };
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, stdout, stderr } = run(process.argv.slice(2));
  if (stdout) process.stdout.write(`${stdout}\n`);
  if (stderr) process.stderr.write(`${stderr}\n`);
  process.exitCode = code;
}
