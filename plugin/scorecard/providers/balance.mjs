// One Balance assessment, as one batch of observations. Balance measures; this only carries its
// answers, each with the origin Balance gave it. A measure is read only by the indicator version it
// was defined on: a new version means a new meaning, which a person re-defines.

const SOURCE = /^balance:([a-z0-9._-]+)@(\d+)$/;

export class ProviderError extends Error {}

/** The observation draft an assessment makes for the measures of a registry that name Balance. */
export function observationsFromBalance(assessment, state, { subject, period }) {
  if (!assessment || !Array.isArray(assessment.measurements)) throw new ProviderError('not a Balance assessment: it has no measurements');
  const byIndicator = new Map();
  for (const d of state.defs.values()) {
    if (d.kind !== 'measure' || d.head.retired) continue;
    const m = SOURCE.exec(d.head.source ?? '');
    if (m) byIndicator.set(m[1], [...(byIndicator.get(m[1]) ?? []), { key: d.head.key, version: Number(m[2]) }]);
  }
  const items = [];
  for (const [i, x] of assessment.measurements.entries()) {
    if (!x || typeof x !== 'object' || typeof x.indicator !== 'string') throw new ProviderError(`measurements[${i}] is not a measurement: it names no indicator`);
    for (const target of byIndicator.get(x.indicator) ?? []) {
    const scope = x.scope ?? { kind: 'repository' };
    if (!scope || typeof scope !== 'object' || typeof scope.kind !== 'string' || (scope.kind === 'repository' ? scope.id !== undefined : typeof scope.id !== 'string')) throw new ProviderError(`measurements[${i}]: scope must be { kind: 'repository' } or a kind with an id`);
    const item = { measure: target.key, ...(scope.kind === 'repository' ? {} : { instance: `${scope.kind}:${scope.id}` }) };
    if (x.origin && x.origin !== 'extracted') item.origin = x.origin;
    if (x.version !== target.version) item.missing = `Balance measured ${x.indicator} at version ${x.version}; ${target.key} is defined on version ${target.version}, so a person re-defines it before it is read`;
    else if (x.status === 'measured' && (typeof x.value === 'number' || typeof x.value === 'boolean')) item.value = x.value;
    else if (x.status === 'not_applicable') item.notApplicable = x.reason ?? 'Balance says it does not apply';
    else item.missing = x.remedy ?? x.reason ?? 'Balance could not measure it';
    items.push(item);
    }
  }
  if (items.length === 0) throw new ProviderError(`no measure of the registry names an indicator this assessment holds; apply a pack, or define a measure whose source is balance:<indicator>@<version>`);
  const a = assessment.analyzer;
  if (a !== undefined && (!a || typeof a !== 'object' || typeof a.id !== 'string' || !['string', 'number'].includes(typeof a.version))) throw new ProviderError('analyzer must be { id, version }');
  const commit = assessment.snapshot?.commit;
  if (commit !== undefined && (typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/.test(commit))) throw new ProviderError('snapshot.commit must be a commit id');
  const analyzer = a ? `${a.id}@${a.version}` : undefined;
  return {
    kind: 'observation',
    subject,
    period,
    activity: { name: 'balance', ...(analyzer ? { version: analyzer } : {}), ...(commit ? { input: `commit ${commit}` } : {}) },
    origin: 'extracted',
    items,
  };
}
