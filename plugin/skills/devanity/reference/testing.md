# testing

How a software claim becomes an oracle, shared by `plan` (PROVE) and `audit tests`. Whether an oracle is good enough (relevance, independence, domain coverage, determinism, a defective implementation still passing) belongs to the `verifier`, not here.

## Obligation

claim → plausible failure → observable effect → existing evidence → evidence gap → the cheapest method that can falsify the claim. No gap, no obligation: the answer can be that no new test is justified.

Obligations come from three sources, which are axes for deriving them, never categories to fill:

- **contract / behavior**: accepted requirements, invariants, public behavior, ADR or spec intent;
- **structure / execution**: branches, states, boundaries or paths whose behavior has no evidence;
- **fault / regression**: an observed failure, a plausible fault, an exception or state-sequence failure, a surviving mutant where the repository already runs mutation tooling.

Coverage senses the second axis only. A covered line is not a proven behavior, and an uncovered line is not an obligation until one of the three axes makes it one.

## Method ladder

The cheapest method that can fail for the right reason:

1. types, schemas, static rules;
2. a focused unit, contract or integration test;
3. property-based tests, only for an authoritative invariant over a broad domain;
4. state-machine or metamorphic tests;
5. selective mutation testing, to show that an important test catches a plausible fault;
6. a live run, when no local substitute can fail;
7. manual observation, last.

A test that restates the implementation, or passes while the claim is false, is not an oracle. Watch a new oracle fail before the fix (kernel rung 3). If no failure is reachable, say so.
