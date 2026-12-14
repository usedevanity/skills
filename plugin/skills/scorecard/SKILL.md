---
name: scorecard
description: The registry of scorecards at the core of Devanity, for any subject (a software system, a clinical service, a process agents operate, an organization). Read how a subject stands against its scorecard, query its history, import measurements (Balance), propose objectives, measures, targets and hypotheses, and prepare a review, without ever writing the bar that judges work you do. Use when asked how a subject stands, to set up or change a scorecard, to record what was measured, or to prepare a review of one.
license: CC-BY-NC-4.0
metadata:
  author: enniolopes@gmail.com
  version: 1.1.0
argument-hint: 'read <scorecard> --period <p> | propose | import balance|devanity | pack apply <pack> | review'
---

# Scorecard

The registry records what is wanted (definitions: subjects, scorecards, elements, measures, links, criteria), what was observed (observations, each with its origin), and what was decided (judgments and reviews). It never measures, and every record is a file it never rewrites. Run it as:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scorecard/cli.mjs" <command> [--json]
```

The registry is `.scorecard/` of the repository you are in, or `--registry <dir>`. Ask for `--json` and read the fields; `--help` lists every command.

## What you may write

Inside an agent session every write is yours, as an agent, whatever you pass:

| Record | You | A person |
|---|---|---|
| subject, scorecard, element, measure, link, criterion | `propose` it, with the reason | `record` it, `accept <proposal-id>`, or type `/devanity accept proposals` in the session |
| observation | `record` or `import`; your own report is origin `claimed`, never `extracted` or `attested` | `record` |
| judgment, review | never: draft it in your reply | `record` it |

Whoever is measured never sets the bar: you never write, edit or delete a file under `records/`, never weaken a criterion, and never propose a target for work you are about to do. A refusal names its reason; relay it, do not route around it.

## Reading

`read <scorecard> --period <p>` gives each element with the distribution of its measures' statuses, the worst first. Report it as it is:

- `met`, `watch`, `missed` are verdicts: of the criterion in force before the period began (`source: rule`), or of a person (`source: judgment`, with the rule's beside it).
- `unjudged` (no criterion, or one fixed after the period began), `not-measurable` (says what is missing), `not-applicable`, `absent` (nothing observed) are never failures: name what is missing.
- Never compute a mean, a score or a percentage across measures. When someone asks for one verdict, give `--floor` and say what it is: any miss fails.
- Each result carries its origin and who wrote it; a `claimed` value is a saying, not a measurement.
- Hypotheses are bets until a review moves them: say `declared`, never "drives" or "causes".
- `--as-of <instant>` reads the registry as it stood then; only the time up to `settled` (the last record) is fixed; `series <subject> <measure>` and `history <key>` show how a value and a definition moved.
- `signals <subject> <measure>` reads a series as a process: only its signals are changes; never call one period's rise or fall a trend.

## Proposing

A draft is the record without its envelope (the registry writes `id`, `at`, `by`, `digest`). Kinds and their fields:

| Kind | Fields (required in bold) |
|---|---|
| subject | **key**, **name**, parent, operators (`human:<id>`, `agent:<id>`), description |
| scorecard | **key**, **subject**, **title**, cadence (`year` … `day`), mission |
| element | **key**, **scorecard**, **type** (`perspective`, `theme`, `objective`, `initiative`), **title**, parent, owner, description |
| measure | **key**, **title**, **method** (`objective`, `subjective`), **scale** (`ratio`, `interval`, `ordinal`, `nominal`, `boolean`), unit, direction, levels, attribute, formula, source |
| link | **key**, **type** (`measures`, `supports`, `cascades`, `hypothesis`), **from**, **to**; a hypothesis adds **sign**, **rationale**, lag |
| criterion | **key**, **subject**, **measure**, **rules** (ordered `{status, op, value}`; `op` one of `lt le gt ge eq ne in`), **else** |
| observation | **subject**, **period**, **activity** (`{name, version, input}`), **origin**, **items** (`{measure, instance, value \| missing \| notApplicable, origin}`) |

`propose <file | -> --rationale <why>` takes one draft or a list. A new version of a definition is a draft with the same key. Retire with `"retired": true`; a key is never reused.

A value is a number, a boolean or a declared level, and nothing else: never put a person's data (a patient, an employee, a user) in a value, an instance, a note or a reason. Count or rate it in the system that holds it, and observe the count.

## Packs and providers

A pack is a scorecard pattern as data; applying it as an agent writes proposals and leaves the criteria to a person:

| Pack | For |
|---|---|
| `software-architecture` | a software system's structure: boundaries held and covering the code, parts depending one way, coupling that only the history shows, risky areas owned, bounded and checked; the surface (ways in, listeners, dependencies) is observed for its series and stays out of the map |
| `agent-governance` | agents changing a repository: proofs verified, false ready, a person's acts per change, repeated grants, pending decisions, recommendations matched, scope held |

```bash
node "${CLAUDE_PLUGIN_ROOT}/scorecard/cli.mjs" pack apply software-architecture --subject <key>
```

Balance observes it: run the assessment, then `import balance <assessment.json> --subject <key> --period <p>`. Each item keeps the origin Balance gave it; an indicator measured at a version other than the one its measure was defined on is recorded as not measurable until a person re-defines the measure. The Devanity ledger observes `agent-governance`: `import devanity --subject <key> --period <p>` (read over 90 days); the proof share is `claimed`.

## A review

A review is held by people. Prepare it: read every period since the last review, put each hypothesis beside the series of both its ends, list the open proposals, and draft the decisions (`reaffirm`, `adjust`, `replace`, `retire`, `decline`) with the evidence for each. Leave the record to them.
