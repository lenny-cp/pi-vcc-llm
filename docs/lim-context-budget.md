# V3.1 — Context budget planning

Status: implementation in CI; advisory only. V2.3 request lease is separate.
The pure resolver in src/core/context-budget.ts separates declared model
capacity, configured threshold, recommended reserve and estimated retained tail.
It rejects invalid configured proactive triggers; valid existing trigger
precedence stays reserveTokens > compactAtTokens > compactPercent.

## Formulas and provenance

- Input trigger: contextWindow - max(configured reserve, maxOutputTokens + safety margin).
- Recommended retention cap: max(0, trigger - combined overhead estimate).
- Recommended retained target: min(requested keepRecentTokens, retention cap).
- Semantic request: separate output allocation, and an upper bound on ALL input
  of contextWindow - semanticMaxOutputTokens - safety margin. Not a tokenizer
  result or conversion of maxInputChars. A semantic request may still exceed
  its actual budget because the rendered prompt and template have overhead.
- Null means unavailable or infeasible, zero means a computed empty budget.
- Invalid higher-priority threshold values are reported and not silently
  replaced with a lower-priority configured field. The independent advisory
  minimum-reserve calculation can still be displayed.

For current compaction details, the hook supplies the existing combined overhead
heuristic (20% of window, at most 32768 tokens) and the agreed experimental
4096-token extra margin. These are estimates/policy choices, not observations.
The existing keepRecentTokens fallback of 20000 remains unchanged; it is the
requested target in the advisory record, not proof of Pi's effective setting.
No default settings or engine behavior change. The existing actual retention
algorithm, including its legacy 2048-token floor and fallback behavior, is not
replaced by the advisory recommendation in this phase.

A versioned budgetPlan is stored in existing compaction.details, without
additional files, timers, network traffic, prompt content, or session text.
The legacy compressionRatio field is documented as deprecated because it is
tokensBefore/sourceMessageCount, not tokensBefore/tokensAfter. Preserve it for
existing consumers; do not use it as an actual compression ratio.

## Example: Qwen4 65536 / 24576

Margin 4096; proposed reserve 28672; trigger 36864; estimated overhead 13107;
candidate retention cap 23757; requested target 12288. A configured reserve of
8192 produces a legacy trigger of 57344 and is flagged as insufficient.

## Gates

- [x] Pure resolver and strict numeric threshold validation.
- [x] Synthetic profiles, boundary, invalid-input and invariants tests.
- [x] Advisory compaction.details projection without changing the cut policy.
- [x] Both frozen SDK CI suites: run 47541376749 passed 467 Bun tests and 27 Vitest tests per version plus real SDK host lifecycle.
- [ ] Validate Pi core effective threshold, ownership and cancellation on the
  actual host (including core auto enabled and competing thresholds).
- [ ] V3.2 explicit policy activation, zero/oversized-tail behavior, known
  summary/system/tool overhead, semantic input tokenization and fit checks.
- [ ] V6 versioned read-only consumer contract, redacted JSONL replay.
- [ ] Local real-model tests and user-approved policy changes.

No physical cache, tokenized payload, actual post-compaction token count,
or guaranteed fit is inferred from this report.

## E02 follow-up / E03

E02 used declared 97,280/24,576 context/output, native Pi reserve 28,672 and requested keepRecent 20,000. The nominal 68,608 trigger was consistent with observed pre-cut counts (68,730–73,893), not a hard request limit. No physical KV or tokenizer measurement follows. [E03-D](lim-e03-spec.md) proposes an opt-in UTF-16 summary budget independently of the unchanged cut/threshold policy.
