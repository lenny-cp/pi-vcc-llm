# V6.1 — Compaction report v1 / local acceptance

The canonical producer is `compaction.details.report` in persisted Pi JSONL
compaction entries (compactor pi-vcc). Sibling `budgetPlan` is the advisory
V3.1 calculation. Existing fields remain unchanged for older consumers.
Neither field is a physical cache or tokenizer observation.

## Consumer contract

- schemaVersion 1, stage prepared: report describes the hook result.
  The containing persisted compaction entry is separate evidence that Pi
  committed a checkpoint. Do not treat a cancelled hook as a completed event.
- mode: deterministic (semantic disabled) or hybrid (pass attempted, including
  failures). triggerHint is explicit-vcc, codex-output-limit,
  codex-context-overflow, vcc-request-pending, or unspecified. The pending hint
  is not proof of native Pi's trigger reason; manual and auto can be ambiguous.
- contextWindow/maxOutputTokens: declared model metadata, not request-level limits.
  tokensBefore: Pi preparation count; source explicitly tagged. tokensAfter:
  always null until an actual measurement is available.
- retainedMessageCount/retainedTokensEstimate: VCC tail accounting,
  chars-based estimate including supported thinking/tool blocks, not tokenizer
  or image accounting. Zero is distinct from unknown (null).
- summaryChars: final summary UTF-16 code units. Do not derive a measured
  compression ratio from this or from legacy compressionRatio.
- cut.policy legacy: actual cut arguments, not guaranteed maximum retained
  tokens. compactAll means the existing sentinel cut. Compare to the separate
  advisory budgetPlan, do not confuse recommendation and applied cut.
- semantic: status, fresh/stale/no rendered memory, elapsed milliseconds,
  failure code and successful/empty schema repair flag. httpRequests is zero
  only for a known no-request path (disabled, endpoint-policy,
  insufficient-context), otherwise null; elapsed time is not token throughput.
- No raw prompt, summary, paths, evidence IDs, URLs, credentials or model text
  in this report. Existing session files still contain their ordinary sensitive
  contents; the report does not make the entire JSONL safe for sharing.
- Readers must handle missing or unsupported report versions, nulls and
  malformed fields. No live requests, polling, writes or engine control are
  needed to consume it. Branch-aware session correlation belongs to the reader.

## Next local test (not executed remotely)

1. Preserve current Pi session files and settings; record installed fork
   revision, Pi version, active provider/model and declared limits. Do not
   merge or install into the productive environment before operator approval.
2. Run an isolated fresh session with the existing inference engine settings.
   Test deterministic VCC first, semantic disabled. Use a representative
   coding task and at least one manual compaction. Compare report and budgetPlan.
3. Enable hybrid only in an isolated test configuration after verifying the
   actual active LIM destination/model residency and the request budget.
   Compare the same task and check successful and failed semantic compactions.
   Do not stop or switch a running engine just for telemetry.
4. Save local evidence: compaction count, report fields, actual output
   stopReason/usage, latency, context before/after when measured, and manual
   review of retained facts, decision status, next action and evidence.
   If a count is not measurable, report unknown.
5. Native Pi, VCC deterministic and VCC hybrid are separate test modes; keep
   workload/model/settings comparable and avoid cross-session warm-cache
   claims. The synthetic memory-quality fixture is a regression oracle, not
   a measurement of an LLM's summarization accuracy.

No adaptive thresholds, retention policy or engine routing changes in this
increment. Live model, Pi-core arbitration, physical cache, tokenizer counts,
router autoload and performance tests remain pending.

## Integrity pass

A bodyless HTTP response (204/205/304) must not throw from a Node response callback. Semantic transport now constructs null-body Responses for those statuses, bounds the actual buffered response to 4 MiB (independent of Content-Length), rejects interrupted streams and retains the structured response-too-large code. Failure still uses deterministic VCC or stale prior memory. The ceiling is an explicit transport safety choice, not a generated-token limit or measured model optimum. No extra inference request, retry, or policy change.

## E02 follow-up / E03

E02 confirmed persisted reports and exposed missing attempt usage and HTTP error classification; a repaired empty candidate also replaced earlier memory. The [E03 contract](lim-evaluation-contract.md) proposes additive independently versioned attempt and summary extensions, keeping v1 field types and historical semantics compatible. New telemetry is not implemented by this documentation change.
