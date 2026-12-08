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
# 37 pass / 0 fail

… --test tests/semantic-retry.test.ts tests/compaction-report.test.ts \
  tests/before-compact-hook.test.ts tests/semantic-settings.test.ts \
  tests/compile.test.ts tests/before-compact.test.ts
# 76 pass / 0 fail

… --test tests/*.test.ts   # full suite
# 614 pass / 3 fail — identical failures on the unmodified baseline worktree:
#   tests/normalize.test.ts (SDK streamFn not configured in guest)
#   tests/deep-extraction.test.ts: "includes Type Catalog section…"
#   tests/deep-extraction.test.ts: "Type Catalog is volatile (fresh only)…"
```

Disabled-policy compatibility: hook tests assert no `summaryBudget` extension
when disabled, and an unpruned budgeted summary is byte-for-byte the unbounded
composition (round-trip tests).

## Open risks / not tested locally

- `tsc --noEmit`, knip, bun suites and the Pi 1.8.0 host lifecycle must be
  confirmed by CI (run on `d7253a2`).
- The stale-semantic-memory hook path shares `composeSummary` with the fresh
  path but was not separately exercised with a budget enabled locally; the
  semantic-memory suites cover stale lifecycle independent of the budget.
- The 5,000 estimated-token envelope (four chars/token) remains an experiment,
  not a measured capacity; no adaptive retention, cache-aware policy or
  trigger changes are in scope for D.