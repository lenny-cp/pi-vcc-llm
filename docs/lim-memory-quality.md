# V4.1 — Synthetic memory quality baseline

The fixture and deterministic oracle live in tests/support/semantic-quality.ts;
the regression is tests/semantic-quality.test.ts. This is a deliberately
small human-labelled software-development scenario, not a model benchmark
result. Mocked completions test the normalization/persistence-facing contract
and validate the oracle with negative controls.

The six checks distinguish active decision, rejected alternative not active,
validated finding, next action, expected evidence and membership of all
provided evidence in known message IDs. Do not average them into an accuracy
score: exact fixture strings are not a general semantic metric. Membership
does not imply evidence entailment; an unsupported statement can cite a real
ID. Human review remains mandatory for actual model output.

The positive fixture exercises repeated semantic passes and stale rendering.
Negative controls deliberately use valid but incorrect state, missing findings,
wrong next action, and foreign/invented IDs. The normalizer may remove unknown
IDs, but cannot repair a missing real fact.

## Local follow-up

Use the same labelled transcript to compare local models or inspect equivalent
real project sessions. Record exact model, quantization, engine, prompt
settings, session lineage, chosen test mode and commit. Check facts against
original source entries rather than treating a plausible summary as true.
Keep source data on the workstation. Record the six checks separately,
additional hallucinations, missed or stale facts, and the next-action
correctness. Include failed and truncated passes rather than filtering them
out. No live model invocation or claim of model accuracy in this CI suite.

Additional scenarios (long agentic chains, branch forks, decision changes,
tool output, multiple compactions, recall) and a reusable real-data evaluator
remain future V4 work. This small baseline is sufficient to begin local
acceptance without enabling adaptive policy.

## Integrity pass

Tool result status is tri-state: explicit failure remains failure even if its text is empty, explicit success alone permits successful tool-output excerpts, and missing status is unknown. Newly normalized evidence can refer to message entries in the supplied branch or explicit selected message sources, not arbitrary compaction/custom metadata. This tightens reference type checks but is not a claim of semantic entailment, nor a migration of stored legacy memory.

## E02 follow-up / E03

The synthetic oracle remains a baseline, not a model-quality benchmark. E02 revealed a persisted empty-memory reset after repair, possible preference overgeneralization and evidence authority/identity problems. See [E03-A](lim-e03-spec.md#2-e03-a--last-known-good-memory-integrity-p0) for the next integrity requirements and [evaluation kit K2](lim-evaluation-kit.md) for offline audit. Stable identities and entailment remain future work.
