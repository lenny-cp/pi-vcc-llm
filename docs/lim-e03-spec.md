# E03 — Reliable and bounded hybrid compaction

Status: proposed normative implementation contract; not shipped or accepted.
Baseline: feature/lim-sandbox-endpoint at 5fda7a8e0b86dd39250fa84b7daf828c8b153581. Pi 1.8.0 is the sole required SDK/host acceptance baseline for E03. Operator decision (2026-12-08): Pi 1.5.0 is retired from active acceptance; preserve historical evidence and lock artifacts only. Read [roadmap](lim-roadmap.md), [telemetry contract](lim-evaluation-contract.md), [memory quality](lim-memory-quality.md), [context budget](lim-context-budget.md), [report v1](lim-compaction-report.md) and [SDK compatibility](lim-pi-compatibility.md) before implementation.

MUST denotes an acceptance requirement; SHOULD denotes a preferred design that can be changed with documented justification. This spec controls E03 only. Existing unrelated behavior and historical acceptance records remain unchanged.

## 1. Evidence, risks and fixed experimental profile

E02 observed six persisted compactions (four fresh, one empty, one failed with stale fallback). The empty HTTP-200 response used 13 reported completion tokens; schema repair created a valid but content-empty candidate, and the hook appended it as a new custom memory immediately before its compaction. The following memory lookup therefore selected the empty state. A separate HTTP 502 classified as structured_output_failed left earlier memory stale. Five successful HTTP responses accounted for 4,337 completion tokens; failed-request usage unknown. Last summary 20,897 characters, including 17,103 deterministic characters. No autonomous recall calls. The four fresh passes are not a complete cost denominator. Different E01/E02 tasks and thinking settings preclude causal comparison.

E03 experimental profile (not new defaults): declared context 97,280; declared max output 24,576; Pi native reserve 28,672; requested keepRecent 20,000; native automatic compaction enabled; VCC proactive threshold not configured; agent thinking high; semantic thinking off; semantic max output 2,000 per attempt; maxInputChars 80,000; maxToolOutputChars 12,000; maxThinkingChars 0; timeout 120,000 ms total per semantic operation; temperature 0.1; failureMode vcc-only. Model/provider/engine/quantization and exact runtime version must be recorded locally. The model metadata and nominal trigger 68,608 are not hard request or physical KV limits. Keep E02 profile unchanged except explicitly recorded E03 feature flags. Preserve native Pi trigger ownership, existing LIM endpoint restrictions, model selection, RTK and engine lifecycle.

## 2. E03-A — Last-known-good memory integrity (P0)

A1. Candidate validation MUST occur after JSON decode, schema validation/repair, normalization and evidence filtering, and before any memory append. Reject structurally invalid, truncated, semantically empty (no nonblank current state and no renderable nonblank item in any category), or unrenderable candidates. A schema-valid empty object repaired to empty memory is not success. Do not invent a current state to pass validation. Nonempty is necessary but not a proof of semantic correctness.

A2. A rejected candidate MUST NOT append a replacement semantic memory or hide earlier valid memory. With last known good (LKG), render explicitly stale memory plus current deterministic summary; without LKG, deterministic only. New empty-candidate outcomes use report status failed with failureCode empty-candidate and memory stale/none, not legacy status empty. Preserve historical reader support for empty. Never report fresh after a failed append or abort. Preserve deterministic-only behavior and failureMode vcc-only.

A3. LKG selection MUST use active ancestry, not global chronological order, and ignore invalid/empty/orphan candidate entries. In the observed Pi 1.8 trace a successful custom memory is the direct parent of a persisted VCC compaction. Use that relationship only after confirming the supported SDK lifecycle on the exact locked Pi 1.8.0 baseline. Require a compatible VCC success report (legacy semanticCompaction success if report absent) and nonempty parseable memory. For older ambiguous records, fail closed (no inferred fresh memory) and document compatibility. If the SDK does not guarantee this relation, implement an explicit durable correlation and document the versioned format before changing it. Both semantic input and stale rendering MUST resolve the same LKG. No rewrite of old JSONL, no cross-fork lookup, no inference from timestamp alone.

A4. Treat the hook append as preparation, not atomic commit with the Pi checkpoint. Cancellation after candidate append, persist failure, fork after candidate and process termination MUST not cause an uncommitted candidate to become LKG. Check parent abort before append. Test the actual host sequence, not just mocked callbacks. A prepared report is not evidence that Pi committed a checkpoint. Do not claim storage transaction atomicity the SDK cannot provide.

A5. A legitimate task transition may replace current state and close old goals; no rule requires preserving every prior item. Keep current constraints and still-active decisions in the labelled regression oracle. Completed goal closure and new next action must remain possible. Stable entity identities, explicit constraint schema, evidence entailment and general-purpose semantic change detection are E04, not solved by this structural gate.

## 3. E03-B — Bounded structured-output reliability (P0)

B1. Keep schema-constrained requests, active-model endpoint policy and existing reasoning-off behavior. Classify HTTP status and allowlisted provider error code, truncation, network, timeout, abort, parse/schema, empty response and empty candidate separately. Never persist arbitrary response text, prompts, headers, URLs, credentials or provider error messages in normal telemetry.

B2. Add optional semanticCompaction.maxAttempts (integer 1 or 2, default 1). E03 retry experiment explicitly enables 2. All attempts share the configured total timeout deadline and parent AbortSignal; no per-attempt timeout reset, no concurrent attempts, no hidden extra model calls, no switch of model/engine, no unstructured or thinking-on fallback. Before any retry, check remaining deadline and abort.

B3. At most one additional attempt, and only for HTTP 502 + allowlisted structured_output_failed, invalid-json, schema-validation, empty-response, or empty-candidate. Truncation is terminal at unchanged output budget; arbitrary 5xx, network, timeout, abort, authentication, endpoint-policy, insufficient-context, response-too-large and persistence failures are terminal in E03. An eligible retry rebuilds the same semantic request using the same previous good memory and sources; never use the failed candidate as previous memory. No retry loop on fallback or persistence. A nonempty structurally valid repaired candidate can be accepted with repair telemetry; a repair cannot establish truth.

B4. On terminal failure, use A2. Existing endpoint security and deterministic mode MUST remain unchanged. Preserve request/response size bounds. No new required dependencies or global installs.

## 4. E03-C — Telemetry (P0)

C1. Implement the precise [telemetry contract](lim-evaluation-contract.md) as an additive independently versioned extension of report v1. Keep existing report fields and types compatible, including legacy httpRequests (0 or null). New extension carries exact locally observed request count and per-attempt usage/coverage. No assumption that provider-reported usage equals measured tokenization.

C2. Distinguish attempted request, valid HTTP response, candidate rejection, accepted candidate, append failure, and persisted checkpoint. Preserve counts and available usage for failed and retried attempts. No double-counting. Unknown is null. Do not change tokensAfter from null without a measurement. No telemetry I/O, engine management, network polling or dependency on Python evaluator/LIM sidecar.

C3. Sanitized metadata only. Usage, allowlisted codes, schema repair flag and timing are sufficient. Existing session files are not sanitized by this change. Maintain consumer compatibility and test old/new/malformed/unknown versions.

## 5. E03-D — Bounded deterministic summary (separate P0 increment)

D1. Implement only after A/B/C review. Introduce opt-in summaryBudget settings (enabled false by default; maxChars 20,000; semanticMaxChars 6,000 when enabled; finite positive integers, semanticMaxChars <= maxChars). The units are JS UTF-16 code units, not exact tokens. Count final summary including markers/separators. The proposed 5,000 estimated-token envelope at four chars/token is an experiment, not measured tokenizer capacity.

D2. Separate semantic and deterministic lengths; prioritize current task, explicit user constraints, unresolved blockers, current validated decisions and durable source references over redundant transcript/breadcrumbs. Bound historical accumulation first. Preserve semantic rendering as coherent sections, never cut JSON, arbitrary text fragments or code mid-record. Keep recall over unchanged JSONL. Deduplicate only when equivalent content is established; do not assume semantic memory covers every deterministic fact.

D3. If semantic rendering or mandatory critical sections alone exceed the budget, do not silently truncate them or erase memory. Keep safe coherent fallback output and report explicit budget infeasibility with actual lengths. This is bounded-when-feasible, not an unconditional hard cap. Specify mandatory section selection and ordering in code/tests. Do not change actual cut policy, threshold, keepRecent or proactive scheduler in D.

D4. Emit bounded-summary metadata as defined in the telemetry contract. Test repeated compactions, oversized single records, duplicate history, fresh/stale/no semantic memory and recall of trimmed history. All defaults retain existing behavior unless E03 profile opts in.

## 6. Acceptance matrix and local-agent workflow

| ID | Required regression/validation | Evidence |
| --- | --- | --- |
| A1/A2 | HTTP 200 returning empty/missing arrays, repaired empty, whitespace-only, invalid/truncated JSON; with and without LKG; no replacement append; stale/none correct | Synthetic negative controls reproducing E02 before fix and passing after |
| A3/A4 | Active ancestry vs sibling fork, legacy empty checkpoint, invalid/orphan candidate, cancellation after append, failed append, successful fresh checkpoint | Unit + real Pi 1.8.0 host lifecycle; prove correlation |
| A5 | Two successful updates; completed goal replaced by next goal, active constraints/decision and rejected alternative retained | Human-labelled memory quality oracle; report each assertion |
| B1–B4 | Structured 502 then valid response; empty then valid; two failures; abort/deadline during retry; non-retryable status/length; no new model/endpoint; disabled retry default | Deterministic fake-server/request-count tests; no live endpoint in CI |
| C1–C3 | Disabled/pre-request failure, successful and failed/retried requests, malformed/partial/missing usage, invalid status, safe code sanitization, legacy compatibility | Contract fixtures; no raw content; count consistency |
| D1–D4 | Many compactions with bounded history; oversized mandatory content; all memory modes; preserved critical facts and old-source recall; disabled policy byte-for-byte unchanged where deterministic | Synthetic regression and measured lengths |
| Regression | Existing endpoint policy, semantic normalization, recall, Fabric, deterministic no-model path, typecheck, unit/regression suites and host lifecycle on the exact frozen Pi 1.8.0 SDK baseline | Commands/results and commit IDs; no weakened tests |
| Runtime | Isolated Pi 1.8 smoke with two fresh updates and automatic native-trigger compaction, plus controlled empty and HTTP failure injection on test double | Persisted active-lineage JSONL and report; no production-engine disruption |

Use existing repository test scripts and frozen locks. Verify available tooling first (Bun was not installed in the observed guest); record a blocked gate rather than changing SDK/dependency baseline or claiming success. No global installation without approval. Local real-engine acceptance after synthetic and host gates: use a fresh session and exact E03 profile; capture effective settings, revision, full lineage, task boundaries and complete attempt telemetry. Retain raw data locally. Compare E03 reliability and costs against E02; controlled benchmark remains E05.

Implementation sequence: A first; report tests and independent review. Then B/C together against frozen contract; then D separately. At each slice: read spec, map IDs to code/tests, implement smallest change, run gates, self-review and record deviations/blockers. Do not amend historical evidence, push, merge, install globally or edit evaluator/LIM/other projects. Commit each reviewed slice locally; report commit hash, diff summary, exact test commands/counts, failures, open risks and requirement coverage.

Out of scope: stable identity and evidence entailment redesign, adaptive retention, cache-aware cuts, source rehydration, reasoning intervention, autonomous recall policy, production deployment. These require independent designs.
