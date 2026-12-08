# Pi Session Evaluation Kit v0.2 — offline analysis specification

Status: planned parallel cloud implementation. Baseline portable v0.1.1 profiler/reviewer; no dependency on VCC runtime, Pi SDK, LIM, a tokenizer server, or external services. Standard-library Python; preserve existing CLI and output semantics where possible. New metrics must be versioned and documented. [Roadmap](lim-roadmap.md), [E03 runtime spec](lim-e03-spec.md), [shared telemetry contract](lim-evaluation-contract.md).

## K1 — canonical ingest, lineage and inference accounting (P0)

K1.1 Read Pi JSONL, select explicit leaf (default last valid leaf, report selection), follow parentId, flag broken/cyclic lineage and exclude sibling branches. Distinguish header/non-ancestry entries. Malformed/truncated input must be reported; no silent claim of complete data. Record source SHA256, profiler version, profile and coverage. Read-only inputs, local outputs.

K1.2 Keep native assistant usage, native compaction usage and external semantic attempts separate. Read old native Pi, legacy VCC report v1, E02 sidecar and versioned E03 extension. Prefer canonical attempts; correlate historical sidecar only if unambiguous, otherwise retain unmatched/ambiguous observations separately. Record observed lower bounds and missing counts per metric, not zero-filled totals. Show request/fresh/empty/failed denominators. Do not double count retries or sidecars. Record actual finish reason and output limit separately.

K1.3 Extract pre-cut Pi count, requested retention, report estimate source, effective profile when supplied, planned trigger/overshoot, first subsequent assistant request and reported cache read/input. Logical prompt is reported uncached + cacheRead only when both available; no inference of physical KV. Use JS UTF-16 units for report comparisons, label chars/4 as estimate. Split semantic/deterministic summary and inspect historical growth.

## K2 — memory and provenance (P0)

K2.1 Correlate custom entries with committed compactions on selected ancestry. Distinguish fresh, stale, empty reset, orphan, missing and malformed. Preserve observed history even for invalid candidates; do not present invalid memory as accepted LKG. Track item additions/removals/changes by category/id and flag same-ID text changes as possible identity reuse, not proven task completion. Compare state transitions and user constraints against human-labelled evidence.

K2.2 Audit evidence IDs for existence, ancestry, prior timestamp/order, source role, and age in cycles. Flag duplicates, missing/foreign/future IDs; membership is not entailment. Tool success, assistant assertion, and user instruction have different roles. Do not score semantic correctness by existence alone. Human review records supported/contradicted/insufficient evidence, with original source reference kept local.

## K3 — access patterns and reasoning (P1)

K3.1 Native exact reads (path/range/content identity) separate from shell/RTK heuristic access. Categorize likely shell reads, searches, writes, tests, compound/unknown; parse only conservative supported patterns, do not execute commands. Confidence labels and unparsed counts mandatory. Distinguish reread after file mutation from identical prior output. No heuristic count equated with confirmed file reads.

K3.2 Measure thinking lengths, explicit repeated line/formula patterns, output-limit stop reasons and per-request/cycle distribution. Thresholds documented, no assertion of causal reasoning quality. Segment multiple tasks by explicit user boundaries or analyst annotations; label inferred segments. Keep raw-context absence, summary awareness and semantic content retention distinct.

## K4 — comparisons and gates (P0/P1)

K4.1 E01/E02/E03 comparisons include model/quant/engine/profile, workload, selected lineage, duration, request/compaction counts, observed/incomplete costs, normalized denominators and separate human quality review. No causal inference from distinct tasks/settings, no physical-cache claim, no inferred throughput from semantic latency alone. Controlled trials E05.

K4.2 Automated regression: legacy CLI/outputs, forks, missing/cyclic parents, malformed/truncated JSONL, unknown report versions, orphan/empty memory, retries, incomplete usage, sidecar ambiguity/duplicate detection, non-BMP summary counts, reasoning and shell negative controls. Use synthetic fixtures in Git. Re-run private E01/E02 reference archives locally, compare known aggregates, document corrected measurements and coverage. No source sessions, private paths, tool bodies or sidecars committed.

Deliver increments K1 then K2 then K3; K4 gates each increment. Include README, schema/field dictionary, synthetic tests and reproducible commands. Runtime and evaluator share only the versioned contract and synthetic fixtures, never imports. Changes to required semantics are reviewed with runtime owner before integration. Operator approves publishing or production use separately.
