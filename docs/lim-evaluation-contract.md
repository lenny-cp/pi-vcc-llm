# E03 / Evaluation Kit — shared telemetry contract

Status: proposed contract revision 1 for review, normative once approved. The TypeScript producer and offline Python consumer must agree on this document before implementation. This extends [report v1](lim-compaction-report.md); it does not change session-format version or require the evaluator at runtime.

## Canonical placement and compatibility

The persisted Pi JSONL entry with type compaction and details.compactor pi-vcc is the checkpoint. Its details.report schemaVersion 1 and stage prepared remain unchanged. A report in isolation is not proof of persistence. Follow parentId ancestry from selected leaf; do not attribute sibling-branch or orphan custom entries to the active checkpoint. Existing report.semantic fields and types remain compatible (including legacy httpRequests 0|null). New optional report.semanticAttempts has its own schemaVersion 1. report.summaryBudget is an independent optional extension. Neither changes tokensAfter (null) or budgetPlan (advisory).

Legacy native Pi, historical VCC and E02 diagnostic sidecars are supported by the reader. A reader must distinguish missing, unknown version, malformed and valid fields; unknown extensions do not invalidate an otherwise valid checkpoint. Null is unknown/unavailable, not zero. Negative or non-integral token/count values are invalid. Do not infer request counts from elapsed time.

## Semantic attempts — exact field contract

semanticAttempts is an object:

| Field | Type / meaning |
| --- | --- |
| schemaVersion | literal 1 |
| requestCount | integer 0..2; actual HTTP dispatch attempts, not planned retries |
| attempts | ordered array of length requestCount, ordinals contiguous from 1 |
| candidateDisposition | accepted-for-commit, rejected, no-candidate, persistence-failed; describes hook outcome only |
| usageComplete | boolean; true only when every dispatched request has all three valid usage counts (vacuously true for zero requests) |

Each attempt is an object with the following fields (all required; use null for unavailable nullable fields):

| Field | Type / meaning |
| --- | --- |
| ordinal | integer 1..2 |
| durationMs | nonnegative integer elapsed for this attempt; null if unavailable |
| outcome | candidate-valid, candidate-rejected, request-failed |
| failureCode | null or one of aborted, timeout, network, http, empty-response, response-too-large, truncated, invalid-json, schema-validation, empty-candidate, internal |
| httpStatus | integer 100..599 or null |
| providerErrorCode | structured_output_failed or null (allowlist; do not copy unknown raw strings) |
| finishReason | stop, length, tool_calls, content_filter, other or null |
| schemaRepair | true, false or null (not reached/unknown) |
| usage | object with promptTokens, completionTokens, totalTokens each nonnegative integer or null |

A dispatched request is counted when the local HTTP transport invocation begins; a pre-dispatch abort/policy/context rejection is not a request. Count a transport failure after dispatch even when no HTTP response exists. A 200 response may produce candidate-rejected (e.g. empty-candidate); it is not an accepted memory. candidate-valid means passed structural/content gate, not evidence entailment. An append exception changes candidateDisposition to persistence-failed without rewriting the attempt's outcome. If an abort occurs between successful attempt and append, disposition rejected, report failure aborted. Legacy report.semantic.failureCode represents terminal hook outcome, not intermediate retry failures. Legacy report.semantic.httpRequests remains 0 for proven no-request paths and null otherwise; exact new count is in semanticAttempts.requestCount. Do not backfill fabricated counts into old reports.

Optional `usage.reasoningTokens` records the provider's nonnegative integer
`usage.completion_tokens_details.reasoning_tokens`. Absence means unknown.
This detail is excluded from the three-count completeness test and must
never be added to completion tokens as extra cost. No reasoning text is stored
in the attempt report.

Usage comes from the response's usage fields if present, including error responses with valid usage. Do not derive missing total from components in the canonical record; readers may separately compute known component sums. Do not assume total equals prompt+completion or that all reasoning is reported. Preserve inconsistent provider-reported values and flag inconsistency in evaluation. All totals across attempts must indicate incomplete coverage when any component is missing. Zero-request operations are known zero external cost; missing telemetry is unknown. A terminal failure must retain earlier retry-attempt observations. For canceled hooks with no persisted checkpoint, do not create a fake compaction; absence of telemetry is a coverage limitation.

Example (synthetic): first request returns structured-output error, second produces valid candidate.

```json
{
  "schemaVersion": 1,
  "requestCount": 2,
  "attempts": [
    {
      "ordinal": 1, "durationMs": 900, "outcome": "request-failed",
      "failureCode": "http", "httpStatus": 502,
      "providerErrorCode": "structured_output_failed", "finishReason": null,
      "schemaRepair": null,
      "usage": {"promptTokens": null, "completionTokens": null, "totalTokens": null}
    },
    {
      "ordinal": 2, "durationMs": 1100, "outcome": "candidate-valid",
      "failureCode": null, "httpStatus": 200,
      "providerErrorCode": null, "finishReason": "stop", "schemaRepair": false,
      "usage": {"promptTokens": 1200, "completionTokens": 300, "totalTokens": 1500}
    }
  ],
  "candidateDisposition": "accepted-for-commit",
  "usageComplete": false
}
```

The example has 300 known completion tokens and incomplete total coverage, not 300 total measured cost. Only the containing persisted compaction plus active-ancestry memory correlation establishes checkpoint and fresh memory acceptance.

## Bounded summary extension (E03-D)

Optional report.summaryBudget object: schemaVersion literal 1; policy bounded-chars or legacy; status within-budget, infeasible or not-applied; unit utf16-code-units; maxChars and semanticMaxChars positive integer or null; semanticChars, deterministicChars, separatorChars, totalChars nonnegative integer; droppedHistoricalUnits nonnegative integer or null. totalChars must equal sum of component lengths and report.summaryChars when measured from the same final string. Count marker/header as part of its component and join separator separately. Define historical unit at implementation (e.g. whole breadcrumb/record), document it; do not label it tokens. Infeasibility explicitly permits exceeding configured max when mandatory content cannot fit. Do not substitute estimates for tokenizer measurements. For legacy reports without this extension, the reader may infer summary split from marker/separator and label that inference.

## E02 sidecar correlation and privacy

Historical sidecar has one event per recorded completion/error, timestamps and partial usage, but no compaction ID. Correlate only with an unambiguous active-branch semantic interval/order and consistent event type/status; ambiguous or unmatched events remain separate. Do not count sidecar and new canonical attempts twice. Keep original sidecar local; its arbitrary errorMessage may contain sensitive text. Normal producer metadata must not contain raw content, paths, prompts, endpoint URLs, credentials, tool output, arbitrary provider messages or evidence IDs. No additional inference requests or engine polling for telemetry. Sidecar optional, not canonical for E03.

## Contract tests

Use shared synthetic JSON fixtures, not real project traces. Cover successful one/two attempts, failed then fresh, failed then stale, no request, missing/malformed usage, unknown extension version, legacy report without extension, orphan candidate, fork and cancellation, and summary length including non-BMP characters. Keep backward compatibility; any breaking change requires explicit version/review and consumer migration. No silent schema changes by either stream.
