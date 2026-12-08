# E03-D acceptance record — bounded summary & final feature increment

Status: implemented locally; CI gates pending. This record covers D1–D4 only.
Baseline: `eb09875` (C2 preflight fix: `a4708b8`), branch
`feature/e03-reliable-bounded-vcc`. D implementation commit: `d7253a2`.

## Requirement coverage

| ID | Requirement (docs/lim-e03-spec.md §5) | Implementation | Evidence |
| --- | --- | --- | --- |
| D1 | Opt-in `summaryBudget` settings; disabled by default; `maxChars` 20000, `semanticMaxChars` 6000; finite positive integers; `semanticMaxChars <= maxChars`; UTF-16 code units, not tokens | `src/core/settings.ts` (`SummaryBudgetSettings`, `normalizeSummaryBudgetSettings`; invalid values fall back to defaults, semantic limit clamped to max) | `tests/summary-budget.test.ts` — "summary budget settings (D1)" (5 cases) |
| D2 | Mandatory content prioritized; historical accumulation bounded first; whole records only; recall over unchanged JSONL | `src/core/summary-budget.ts`: `MANDATORY_SECTIONS` (preamble + Session Goal, User Preferences, Outstanding Context, Files And Changes, Commits) never pruned; `OPTIONAL_DROP_PRIORITY` (brief transcript → Earlier Turns → Type Catalog); records dropped oldest-first whole; parse/render round-trip byte-identical; hook never rewrites the session | "summary budget: parse/render round-trip" (3) and "bounded-when-feasible" cases; hook tests assert no session mutation path added |
| D3 | Explicit infeasibility with actual lengths; no silent truncation; bounded-when-feasible, not a hard cap; no cut/threshold/scheduler changes | `applySummaryBudget` returns `status: "infeasible"` with the full coherent composition unchanged and `droppedHistoricalUnits: 0`; semantic section skipped whole (never cut) when only coexistence fails | "mandatory overflow…", "semantic overflow…", "semantic skipped whole…" cases; `git diff --stat` shows no cut/threshold code touched |
| D4 | Versioned `report.summaryBudget` telemetry per contract; repeated compactions, oversized records, duplicate history, memory modes, recall of trimmed history | `src/core/compaction-report.ts`: `SummaryBudgetV1`, strict `readSummaryBudget`, emission only when valid and consistent with `summaryChars`; hook emits via `composeSummary` on all semantic outcomes (success/failed/LKG/disabled) | "readSummaryBudget (D4 reader)" (8), "buildCompactionReport summaryBudget emission (D4)" (4), repeated-compaction / oversized-record / duplicate-history / recall cases |

Deviations: none from the contract field list. `policy: "legacy"` and
`status: "not-applied"` are defined in the contract type but not emitted by
this producer (the extension is absent when the policy did not run, which is
the contract's "readers infer the split" path).

## D.1 acceptance corrections (R10–R13)

Baseline `499ca47` on the same branch; official CI run 48096870305 passed the
D implementation before these corrections.

- **R10 — semantic preservation on coexistence overflow.** When the semantic
  section and the deterministic summary cannot coexist inside `maxChars`, the
  semantic memory is preserved and the deterministic history is dropped
  first (per `OPTIONAL_DROP_PRIORITY`); only if the mandatory composition plus
  the semantic section alone still exceeds `maxChars` is the composition
  reported `infeasible` with the semantic section intact and
  `droppedHistoricalUnits` unchanged by the overflow itself. The failed
  semantic pass keeps the last-known-good memory rendered (marked stale)
  inside the budget; a failed pass never persists.
- **R11 — pruning priority enforced independent of section order.**
  `OPTIONAL_DROP_PRIORITY` (brief transcript → Earlier Turns → Type Catalog)
  is enforced by record category, not by section order in the compiled
  summary: the Type Catalog may only be dropped once all Earlier Turns
  records are gone. `compile()` output order (Type Catalog before Earlier
  Turns) no longer influences what is pruned.
- **R12 — language-neutral evidence and memory-mode coverage.**
  New data-only fixtures `tests/fixtures/summary-budget/cases.json` (+
  README) pin the reader contract: valid, infeasible (contract permits
  exceeding maxima), non-BMP UTF-16 accounting (asserted against a literal
  sample string), malformed sums, status-integrity contradictions, missing
  extension, unknown schema version, and legacy `null` limits (unknown stays
  `null`, never coerced to zero). `tests/summary-budget-contract-fixtures.test.ts`
  replays every case through `readSummaryBudget` and
  `buildCompactionReport`. The hook level now exercises the budget with
  fresh, stale (failed pass + LKG) and absent semantic memory against a real
  local `node:http` endpoint ("before-compact hook: summary budget with
  fresh, stale and absent semantic memory", 4 cases).
- **R13 — budget status integrity in the strict reader.**
  `readSummaryBudget` rejects a `within-budget` report whose `totalChars`
  exceeds `maxChars` or whose `semanticChars` exceeds `semanticMaxChars` as
  `malformed`; `infeasible` remains the contract's explicit permit to exceed
  the maxima, and `null` limits are never compared against zero. Contradictory
  reports are therefore dropped by the emission rule and never persisted.

## Unit accounting

All counts are JavaScript UTF-16 code units (`String.length`), never tokens,
bytes or measured tokenizer capacity. Non-BMP characters count as two units
and are never split: records and the semantic section are dropped/included
whole. Verified with 🚀 fixtures ("non-BMP characters counted as UTF-16 units
and never split", lone-surrogate scan).

## Commands and results (local guest)

No bun/tsc locally (no network for `npm install`); tests ran through the
node type-strip runner; typecheck deferred to CI.

```
node --experimental-transform-types --import ./scripts/node-runner/register-hooks.mjs \
  --test tests/summary-budget.test.ts
# 44 pass / 0 fail

… --test tests/summary-budget-contract-fixtures.test.ts
# 21 pass / 0 fail

… --test tests/*.test.ts   # full suite (D.1 corrections)
# 649 tests / 646 pass / 3 fail — the 3 failures are the identical
# pre-existing baseline failures on the unmodified worktree:
#   tests/normalize.test.ts (SDK streamFn not configured in guest)
#   tests/deep-extraction.test.ts: "includes Type Catalog section…"
#   tests/deep-extraction.test.ts: "Type Catalog is volatile (fresh only)…"
```

Disabled-policy compatibility: hook tests assert no `summaryBudget` extension
when disabled, and an unpruned budgeted summary is byte-for-byte the unbounded
composition (round-trip tests).

## Open risks / not tested locally

- `tsc --noEmit`, knip, bun suites and the Pi 1.8.0 host lifecycle must be
  confirmed by CI for the D.1 correction commit.
- The 5,000 estimated-token envelope (four chars/token) remains an experiment,
  not a measured capacity; no adaptive retention, cache-aware policy or
  trigger changes are in scope for D.