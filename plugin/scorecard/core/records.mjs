// The record: the one thing the registry holds. Every kind is validated here and nowhere else, so
// a reader, a writer and `verify` cannot disagree on what a record may say.
import { createHash, randomBytes } from 'node:crypto';

export const SCHEMA = 'devanity.scorecard/1';

// Versioned by key: what is wanted. Each new version is a new record that supersedes the last.
export const DEFINITIONS = ['subject', 'scorecard', 'element', 'measure', 'link', 'criterion'];
// Appended once and never versioned: what was observed, judged, reviewed or proposed.
export const EVENTS = ['observation', 'judgment', 'review', 'proposal'];
export const KINDS = [...DEFINITIONS, ...EVENTS];

export const PRINCIPALS = ['human', 'agent', 'tool'];
export const ORIGINS = ['extracted', 'claimed', 'attested', 'observed', 'judged'];
export const VERDICTS = ['met', 'watch', 'missed'];
export const ELEMENT_TYPES = ['perspective', 'theme', 'objective', 'initiative'];
export const SCALES = ['ratio', 'interval', 'ordinal', 'nominal', 'boolean'];
export const LINK_TYPES = ['measures', 'supports', 'cascades', 'hypothesis'];
export const HYPOTHESIS_STATUSES = ['declared', 'testing', 'supported', 'refuted'];
export const OPERATORS = ['lt', 'le', 'gt', 'ge', 'eq', 'ne', 'in'];
export const ACTIONS = ['reaffirm', 'adjust', 'replace', 'retire', 'decline'];
export const GRAINS = ['year', 'quarter', 'month', 'week', 'day'];

const ENVELOPE = ['schema', 'id', 'kind', 'at', 'by', 'digest'];
const VERSIONING = ['key', 'supersedes', 'retired', 'accepts', 'note'];
const ID = /^\d{8}T\d{9}Z-[0-9a-f]{8}$/;
const KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT = 200;
const LONG = 4000;

export class RecordError extends Error {}

// ---------- periods: a value with a grammar, never an entity ----------

/** The half-open UTC interval a period names, or null when it names none. */
export function period(text) {
  if (typeof text !== 'string') return null;
  let m;
  // Date.UTC reads a year below 100 as 19xx; setUTCFullYear takes the year as written.
  const utc = (y, mo, d) => {
    const t = new Date(0);
    t.setUTCFullYear(y, mo, d);
    return t;
  };
  const valid = (d, y, mo, day) => d.getUTCFullYear() === y && d.getUTCMonth() === mo && d.getUTCDate() === day;
  if ((m = /^(\d{4})$/.exec(text))) {
    const y = +m[1];
    return { grain: 'year', start: utc(y, 0, 1), end: utc(y + 1, 0, 1) };
  }
  if ((m = /^(\d{4})-Q([1-4])$/.exec(text))) {
    const y = +m[1], q = +m[2] - 1;
    return { grain: 'quarter', start: utc(y, q * 3, 1), end: utc(y, q * 3 + 3, 1) };
  }
  if ((m = /^(\d{4})-W(\d{2})$/.exec(text))) {
    const y = +m[1], w = +m[2];
    // ISO 8601: week 1 holds the year's first Thursday, and weeks start on Monday.
    const jan4 = utc(y, 0, 4);
    const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 864e5);
    const start = new Date(monday.getTime() + (w - 1) * 7 * 864e5);
    const thursday = new Date(start.getTime() + 3 * 864e5);
    if (w < 1 || thursday.getUTCFullYear() !== y) return null;
    return { grain: 'week', start, end: new Date(start.getTime() + 7 * 864e5) };
  }
  if ((m = /^(\d{4})-(\d{2})$/.exec(text))) {
    const y = +m[1], mo = +m[2] - 1;
    if (mo < 0 || mo > 11) return null;
    return { grain: 'month', start: utc(y, mo, 1), end: utc(y, mo + 1, 1) };
  }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text))) {
    const y = +m[1], mo = +m[2] - 1, d = +m[3];
    const start = utc(y, mo, d);
    if (!valid(start, y, mo, d)) return null;
    return { grain: 'day', start, end: new Date(start.getTime() + 864e5) };
  }
  return null;
}

// ---------- identity and integrity ----------

/** Canonical JSON: keys sorted at every depth, so a digest names content, not formatting. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function digestOf(record) {
  const { digest, ...rest } = record;
  return `sha256:${createHash('sha256').update(canonical(rest)).digest('hex')}`;
}

/** An id that sorts by the time it was made: the order of ids is the order of the registry. */
export function newId(at, random = randomBytes(4).toString('hex')) {
  return `${at.replace(/[-:.]/g, '')}-${random}`;
}

/** The instant an id was made, as its `at` must say. */
export const atOfId = (id) => id.slice(0, 19).replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/, '$1-$2-$3T$4:$5:$6.$7Z');

// ---------- validation ----------

function checker(errors, where) {
  const fail = (field, why) => errors.push(`${where}${field}: ${why}`);
  const c = {
    errors,
    fail,
    string(obj, field, { required = false, max = SHORT } = {}) {
      const v = obj[field];
      if (v === undefined) return required ? fail(field, 'is required') : undefined;
      if (typeof v !== 'string' || v.trim() === '') return fail(field, 'must be a non-empty string');
      if (v.length > max) fail(field, `must be at most ${max} characters`);
    },
    key(obj, field, { required = false } = {}) {
      const v = obj[field];
      if (v === undefined) return required ? fail(field, 'is required') : undefined;
      if (typeof v !== 'string' || !KEY.test(v)) fail(field, 'must be a key: lowercase letters, digits, dot, dash or underscore');
    },
    oneOf(obj, field, values, { required = false } = {}) {
      const v = obj[field];
      if (v === undefined) return required ? fail(field, 'is required') : undefined;
      if (!values.includes(v)) fail(field, `must be one of ${values.join(', ')}`);
    },
    boolean(obj, field) {
      if (obj[field] !== undefined && typeof obj[field] !== 'boolean') fail(field, 'must be a boolean');
    },
    strings(obj, field, { required = false, max = SHORT } = {}) {
      const v = obj[field];
      if (v === undefined) return required ? fail(field, 'is required') : undefined;
      if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || s.trim() === '' || s.length > max)) fail(field, 'must be a list of non-empty strings');
    },
    period(obj, field, { required = true } = {}) {
      const v = obj[field];
      if (v === undefined) return required ? fail(field, 'is required') : undefined;
      if (!period(v)) fail(field, 'must be a period: 2026, 2026-Q4, 2026-12, 2026-W50 or 2026-12-12');
    },
    only(obj, allowed) {
      for (const k of Object.keys(obj)) if (!allowed.includes(k)) fail(k, 'is not a field of this record');
    },
  };
  return c;
}

const VALUE_TYPES = 'a number, a boolean or a short string (a declared level)';
/** A value is a number, a boolean or a level: never a structure, so nothing individual fits in one. */
export const isValue = (v) => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || (typeof v === 'string' && v.length > 0 && v.length <= 64);

const FIELDS = {
  subject: ['name', 'parent', 'operators', 'description'],
  scorecard: ['subject', 'title', 'cadence', 'mission'],
  element: ['scorecard', 'type', 'title', 'parent', 'owner', 'description'],
  measure: ['title', 'attribute', 'method', 'scale', 'unit', 'direction', 'levels', 'formula', 'source'],
  link: ['type', 'from', 'to', 'sign', 'lag', 'rationale', 'status'],
  criterion: ['subject', 'measure', 'rules', 'else'],
  observation: ['subject', 'period', 'activity', 'origin', 'items'],
  judgment: ['subject', 'measure', 'instance', 'period', 'status', 'reason'],
  review: ['scorecard', 'held', 'periods', 'participants', 'hypotheses', 'decisions', 'notes'],
  proposal: ['proposes', 'rationale'],
};

/** The fields of a definition, its versioning included, checked without the envelope. */
function checkDefinition(d, c) {
  c.key(d, 'key', { required: true });
  if (d.supersedes !== null && d.supersedes !== undefined && (typeof d.supersedes !== 'string' || !ID.test(d.supersedes))) c.fail('supersedes', 'must be a record id or null');
  c.boolean(d, 'retired');
  if (d.accepts !== undefined && (typeof d.accepts !== 'string' || !ID.test(d.accepts))) c.fail('accepts', 'must be the id of a proposal');
  c.string(d, 'note', { max: LONG });
  switch (d.kind) {
    case 'subject':
      c.string(d, 'name', { required: true });
      c.key(d, 'parent');
      c.strings(d, 'operators');
      if (Array.isArray(d.operators) && d.operators.some((o) => !/^(human|agent|tool):.+$/.test(o))) c.fail('operators', 'each must be a principal: human:<id>, agent:<id> or tool:<id>');
      c.string(d, 'description', { max: LONG });
      break;
    case 'scorecard':
      c.key(d, 'subject', { required: true });
      c.string(d, 'title', { required: true });
      c.oneOf(d, 'cadence', GRAINS);
      c.string(d, 'mission', { max: LONG });
      break;
    case 'element':
      c.key(d, 'scorecard', { required: true });
      c.oneOf(d, 'type', ELEMENT_TYPES, { required: true });
      c.string(d, 'title', { required: true });
      c.key(d, 'parent');
      c.string(d, 'owner');
      c.string(d, 'description', { max: LONG });
      break;
    case 'measure':
      c.string(d, 'title', { required: true });
      c.string(d, 'attribute', { max: LONG });
      c.oneOf(d, 'method', ['objective', 'subjective'], { required: true });
      c.oneOf(d, 'scale', SCALES, { required: true });
      c.string(d, 'unit');
      c.oneOf(d, 'direction', ['up', 'down', 'none']);
      c.strings(d, 'levels', { max: 64 });
      if (['ordinal', 'nominal'].includes(d.scale) && !(Array.isArray(d.levels) && d.levels.length > 0)) c.fail('levels', `is required for an ${d.scale} scale`);
      if (d.levels !== undefined && !['ordinal', 'nominal'].includes(d.scale)) c.fail('levels', 'belongs only to an ordinal or nominal scale');
      if (Array.isArray(d.levels) && new Set(d.levels).size !== d.levels.length) c.fail('levels', 'must not repeat');
      c.string(d, 'formula', { max: LONG });
      c.string(d, 'source');
      break;
    case 'link':
      c.oneOf(d, 'type', LINK_TYPES, { required: true });
      c.key(d, 'from', { required: true });
      c.key(d, 'to', { required: true });
      if (d.from !== undefined && d.from === d.to) c.fail('to', 'must differ from from');
      if (d.type === 'hypothesis') {
        c.oneOf(d, 'sign', ['+', '-'], { required: true });
        c.string(d, 'lag');
        c.string(d, 'rationale', { required: true, max: LONG });
        // A hypothesis is born declared; only a review moves it.
        c.oneOf(d, 'status', ['declared']);
      } else {
        for (const f of ['sign', 'lag', 'status']) if (d[f] !== undefined) c.fail(f, 'belongs only to a hypothesis');
        c.string(d, 'rationale', { max: LONG });
      }
      break;
    case 'criterion':
      c.key(d, 'subject', { required: true });
      c.key(d, 'measure', { required: true });
      if (!Array.isArray(d.rules) || d.rules.length === 0) c.fail('rules', 'must be a non-empty list');
      else d.rules.forEach((r, i) => {
        const at = `rules[${i}].`;
        if (!r || typeof r !== 'object') return c.fail(`rules[${i}]`, 'must be an object');
        for (const k of Object.keys(r)) if (!['status', 'op', 'value'].includes(k)) c.fail(`${at}${k}`, 'is not a field of a rule');
        if (!VERDICTS.includes(r.status)) c.fail(`${at}status`, `must be one of ${VERDICTS.join(', ')}`);
        if (!OPERATORS.includes(r.op)) c.fail(`${at}op`, `must be one of ${OPERATORS.join(', ')}`);
        if (r.op === 'in' ? !(Array.isArray(r.value) && r.value.length > 0 && r.value.every(isValue)) : !isValue(r.value)) c.fail(`${at}value`, r.op === 'in' ? 'must be a non-empty list of values' : `must be ${VALUE_TYPES}`);
      });
      c.oneOf(d, 'else', VERDICTS, { required: true });
      break;
    default:
      c.fail('kind', `must be one of ${DEFINITIONS.join(', ')}`);
  }
}

function checkEvent(r, c) {
  for (const f of VERSIONING) if (r[f] !== undefined) c.fail(f, `belongs only to a definition`);
  switch (r.kind) {
    case 'observation': {
      c.key(r, 'subject', { required: true });
      c.period(r, 'period');
      if (!r.activity || typeof r.activity !== 'object' || Array.isArray(r.activity)) c.fail('activity', 'is required: the name of what measured, and its version and input when known');
      else {
        for (const k of Object.keys(r.activity)) if (!['name', 'version', 'input'].includes(k)) c.fail(`activity.${k}`, 'is not a field of an activity');
        c.string(r.activity, 'name', { required: true });
        c.string(r.activity, 'version');
        c.string(r.activity, 'input', { max: 400 });
      }
      c.oneOf(r, 'origin', ORIGINS, { required: true });
      if (!Array.isArray(r.items) || r.items.length === 0) c.fail('items', 'must be a non-empty list');
      else r.items.forEach((it, i) => {
        const at = `items[${i}].`;
        if (!it || typeof it !== 'object') return c.fail(`items[${i}]`, 'must be an object');
        for (const k of Object.keys(it)) if (!['measure', 'definition', 'instance', 'value', 'missing', 'notApplicable', 'origin'].includes(k)) c.fail(`${at}${k}`, 'is not a field of an item');
        if (typeof it.measure !== 'string' || !KEY.test(it.measure)) c.fail(`${at}measure`, 'must be a key');
        if (it.definition !== undefined && (typeof it.definition !== 'string' || !ID.test(it.definition))) c.fail(`${at}definition`, 'must be the id of the measure version');
        if (it.instance !== undefined && (typeof it.instance !== 'string' || it.instance === '' || it.instance.length > SHORT)) c.fail(`${at}instance`, 'must be a non-empty string');
        const given = ['value', 'missing', 'notApplicable'].filter((k) => it[k] !== undefined);
        if (given.length !== 1) c.fail(`${at}value`, 'exactly one of value, missing or notApplicable');
        if (it.value !== undefined && !isValue(it.value)) c.fail(`${at}value`, `must be ${VALUE_TYPES}`);
        for (const k of ['missing', 'notApplicable']) if (it[k] !== undefined && (typeof it[k] !== 'string' || it[k].trim() === '' || it[k].length > LONG)) c.fail(`${at}${k}`, 'must say what is missing, in words');
        if (it.origin !== undefined && !ORIGINS.includes(it.origin)) c.fail(`${at}origin`, `must be one of ${ORIGINS.join(', ')}`);
      });
      break;
    }
    case 'judgment':
      c.key(r, 'subject', { required: true });
      c.key(r, 'measure', { required: true });
      c.string(r, 'instance');
      c.period(r, 'period');
      c.oneOf(r, 'status', VERDICTS, { required: true });
      c.string(r, 'reason', { required: true, max: LONG });
      break;
    case 'review':
      c.key(r, 'scorecard', { required: true });
      if (typeof r.held !== 'string' || !DATE.test(r.held) || !period(r.held)) c.fail('held', 'must be a date: 2026-12-12');
      if (!Array.isArray(r.periods) || r.periods.length === 0 || r.periods.some((p) => !period(p))) c.fail('periods', 'must be a non-empty list of periods');
      c.strings(r, 'participants');
      if (r.hypotheses !== undefined) {
        if (!Array.isArray(r.hypotheses)) c.fail('hypotheses', 'must be a list');
        else r.hypotheses.forEach((h, i) => {
          if (!h || typeof h !== 'object') return c.fail(`hypotheses[${i}]`, 'must be an object');
          for (const k of Object.keys(h)) if (!['link', 'version', 'status', 'evidence'].includes(k)) c.fail(`hypotheses[${i}].${k}`, 'is not a field');
          if (typeof h.link !== 'string' || !KEY.test(h.link)) c.fail(`hypotheses[${i}].link`, 'must be the key of a hypothesis');
          if (typeof h.version !== 'string' || !ID.test(h.version)) c.fail(`hypotheses[${i}].version`, 'must be the id of the link version reviewed');
          if (!HYPOTHESIS_STATUSES.includes(h.status)) c.fail(`hypotheses[${i}].status`, `must be one of ${HYPOTHESIS_STATUSES.join(', ')}`);
          if (typeof h.evidence !== 'string' || h.evidence.trim() === '' || h.evidence.length > LONG) c.fail(`hypotheses[${i}].evidence`, 'must say what was examined');
        });
      }
      if (!Array.isArray(r.decisions)) c.fail('decisions', 'must be a list, empty when the review decided nothing');
      else r.decisions.forEach((d, i) => {
        if (!d || typeof d !== 'object') return c.fail(`decisions[${i}]`, 'must be an object');
        for (const k of Object.keys(d)) if (!['action', 'text', 'refs'].includes(k)) c.fail(`decisions[${i}].${k}`, 'is not a field');
        if (!ACTIONS.includes(d.action)) c.fail(`decisions[${i}].action`, `must be one of ${ACTIONS.join(', ')}`);
        if (typeof d.text !== 'string' || d.text.trim() === '' || d.text.length > LONG) c.fail(`decisions[${i}].text`, 'must say what was decided');
        if (d.refs !== undefined && (!Array.isArray(d.refs) || d.refs.some((x) => typeof x !== 'string' || !(KEY.test(x) || ID.test(x))))) c.fail(`decisions[${i}].refs`, 'must be keys or record ids');
      });
      c.string(r, 'notes', { max: LONG });
      break;
    case 'proposal':
      if (!r.proposes || typeof r.proposes !== 'object' || Array.isArray(r.proposes)) c.fail('proposes', 'must be a definition without its envelope');
      else if (!DEFINITIONS.includes(r.proposes.kind)) c.fail('proposes.kind', `must be one of ${DEFINITIONS.join(', ')}`);
      else {
        const inner = checker(c.errors, 'proposes.');
        for (const k of ENVELOPE) if (k !== 'kind' && r.proposes[k] !== undefined) inner.fail(k, 'belongs to the envelope');
        if (r.proposes.accepts !== undefined) inner.fail('accepts', 'a proposal accepts nothing');
        inner.only(r.proposes, ['kind', ...VERSIONING, ...FIELDS[r.proposes.kind]]);
        checkDefinition(r.proposes, inner);
      }
      c.string(r, 'rationale', { required: true, max: LONG });
      break;
  }
}

// No field of any kind nests deeper than this; a record that does was written by hand, and reading
// it recursively would exhaust the stack.
const DEPTH = 16;
function tooDeep(value) {
  const stack = [[value, 0]];
  while (stack.length) {
    const [v, d] = stack.pop();
    if (d > DEPTH) return true;
    if (v && typeof v === 'object') for (const x of Object.values(v)) stack.push([x, d + 1]);
  }
  return false;
}
const DEEP = 'the record is nested deeper than a record ever is';

/** Every reason a record is malformed, in the record's own terms; empty when it is well formed. */
export function validate(record) {
  if (tooDeep(record)) return [DEEP];
  const errors = [];
  const c = checker(errors, '');
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['the record must be an object'];
  if (record.schema !== SCHEMA) c.fail('schema', `must be ${SCHEMA}`);
  if (typeof record.id !== 'string' || !ID.test(record.id)) c.fail('id', 'must be a record id');
  if (!KINDS.includes(record.kind)) {
    c.fail('kind', `must be one of ${KINDS.join(', ')}`);
    return errors;
  }
  if (typeof record.at !== 'string' || !AT.test(record.at) || Number.isNaN(Date.parse(record.at))) c.fail('at', 'must be an ISO instant in UTC with milliseconds');
  else if (typeof record.id === 'string' && ID.test(record.id) && atOfId(record.id) !== record.at) c.fail('id', 'must begin with the instant in at');
  if (!record.by || typeof record.by !== 'object' || !PRINCIPALS.includes(record.by.kind) || typeof record.by.id !== 'string' || record.by.id.trim() === '' || record.by.id.length > SHORT || Object.keys(record.by).some((k) => !['kind', 'id'].includes(k))) {
    c.fail('by', 'must be a principal: { kind: human | agent | tool, id }');
  }
  if (typeof record.digest !== 'string' || record.digest !== digestOf(record)) c.fail('digest', 'does not match the content: the record was changed after it was written');
  c.only(record, [...ENVELOPE, ...(DEFINITIONS.includes(record.kind) ? VERSIONING : []), ...FIELDS[record.kind]]);
  if (DEFINITIONS.includes(record.kind)) checkDefinition(record, c);
  else checkEvent(record, c);
  return errors;
}

/** A draft and its author become a sealed record. Throws RecordError with every reason it cannot. */
export function seal(draft, by, now = new Date()) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new RecordError('the draft must be an object');
  if (tooDeep(draft)) throw new RecordError(DEEP);
  const envelope = ENVELOPE.filter((k) => k !== 'kind' && draft[k] !== undefined);
  if (envelope.length) throw new RecordError(`${envelope.join(', ')}: written by the registry, never by the draft`);
  const at = now.toISOString();
  const record = { schema: SCHEMA, id: newId(at), ...draft, at, by: { kind: by?.kind, id: by?.id } };
  record.digest = digestOf(record);
  const errors = validate(record);
  if (errors.length) throw new RecordError(errors.join('; '));
  return record;
}
