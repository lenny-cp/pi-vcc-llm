# LIM / VCC development roadmap

Status (2026-12-25) — E05 A–C merged at ca1a3f8. E06 is in development. E04 A–I remain in field trial. Real-engine acceptance is open.

## Source of truth

- [E03 runtime specification](lim-e03-spec.md) — normative requirements and acceptance matrix.
- [Evaluation telemetry contract](lim-evaluation-contract.md) — shared versioned boundary; producer and consumer are independent.
- [Evaluation kit v0.2 specification](lim-evaluation-kit.md) — offline measurement and review.
- Existing specifications: [memory quality](lim-memory-quality.md), [context budget](lim-context-budget.md), [compaction report](lim-compaction-report.md), [Pi compatibility](lim-pi-compatibility.md). Their historical observations remain intact; E03 requirements supersede conflicting behavior only when explicitly implemented and accepted.

## Evidence and delivery sequence

| Stage | Status | Exit gate |
| --- | --- | --- |
| E01 native Pi | Observed, evaluated | 18 compactions; 267,010 reported compaction output tokens; separate workload |
| E02 existing hybrid | Observed, evaluated | Six persisted compactions: four fresh, one empty, one failed/stale; 4,337 observed semantic output tokens with one unknown failed-request usage; not controlled A/B |
| E03-A/B/C reliable VCC | RC1 merged at 338364e, Pi 1.9.0 baseline at 05f2bbc | Verify model-specific failures, continuity and effective profile under the [acceptance matrix](lim-e03-spec.md) |
| E03-D bounded summary | [Implemented](lim-e03-d-acceptance.md) in d7253a2 and corrected in e2ac730 | Review six infeasible budgets and check preservation of critical state |
| Evaluation kit v0.2 | Preview contract and memory readers applied to real sessions | Resolve incomplete lineage coverage, annotate task boundaries and review memory quality |
| E04 context lifecycle manager | [P0](lim-e04-p0.md) at 1544a2d, [D and E](lim-e04-recall-retention.md) at 8668ee6 and 8df9bf3 enabled in dev5 | Confirm consecutive fresh checkpoints, source quality, scoped instructions, cache reports and retention under natural workload |
| E04 long sessions | [F, G and H](lim-e04-long-sessions.md) enabled at 7880689 | Compare full and delta failures, output usage coverage, historical task recall and file budget pressure |
| E04-I compaction status | Shared post-commit notification and [active branch statistics](lim-e04-long-sessions.md#e04-i--compaction-status) | Verify timing coverage, warning visibility and retry reporting in regular use |
| E05 VCC Core Modernization | [Core and replay criteria](lim-e05-core.md) against 33da263 | Validate call outcomes, Codemode and long-session recall without changing E04 defaults |
| E05 controlled benchmark | Final comparison | Matched tasks/model/quant/engine/profile, multiple trials, independent oracle and failure accounting |
| E06 adaptive semantic budgets | [Opt-in planning and replay](lim-e06-budgets.md) | Verify provider/model isolation, recovery, deadlines, cooldown and live quality |

## Ownership and integration

Local runtime stream: start from the approved specification commit in a separate implementation branch (suggested feature/e03-reliable-bounded-vcc). Own runtime source and tests; no evaluator imports. Implement A then B/C (shared attempt contract), then D only after separate review. Keep a clean commit per independently reviewable slice.

Cloud evaluation stream: own evaluation kit and independent code/evidence review, in a separate branch (suggested feature/eval-kit-v0.2) or portable release archive. Only synthetic fixtures in Git. Do not copy real session logs, private paths, raw tool outputs, diagnostic response bodies or credentials to the repository. No dependency on runtime TypeScript modules.

Specs first: if the implementer encounters an ambiguity, incompatible SDK behavior or a necessary deviation, record the affected requirement ID, observed evidence, proposed resolution and impact. Do not silently relax the requirement or its tests. Update the spec with reviewer/operator agreement, then implement. A progress entry must cite commit, tests, observed runtime evidence and outstanding gates; a green mock test alone is not real-engine acceptance.

No push of implementation commits, merge, publishing, changes to global Pi/LIM configuration or production promotion without operator approval. The review branch for these documents is independent of the E02 baseline. Record the precise tested revision and effective profile. Keep LIM's existing inference/engine control independent; telemetry must not require engine switching, polling or new service dependencies.

## Field review through 2026-12-21 14:11 UTC

The dev-work-v5 inventory contains 208 persisted VCC entries across 32 session files since December 10. Counts include all readable VCC checkpoint records. They describe mixed models, context windows and workloads. Only three reports match the declared 97,280 / 24,576 context and output pair. The current guest runs Pi 1.10.0. Its pre-fix LIM receipt and previous copy both identify 05f2bbc. Individual historical entries cannot establish a full runtime profile.

| Reported outcome | Count |
| --- | ---: |
| Fresh memory | 164 |
| Last good memory reused | 27 |
| Deterministic summary without memory | 17 |
| Within summary budget | 202 |
| Explicitly infeasible | 6 |

The 44 semantic failures comprise 32 length stops, 11 timeouts and one HTTP error. Both Mistral 5 Nano aliases together account for all length stops and only three fresh results in 37 checkpoints. All seven December 21 entries in this snapshot reached 2,000 completion tokens with no prior memory available.

The offline kit selected the last persisted leaf per file and ran `audit_contract(chain, True, True)`. All 198 VCC checkpoints in 31 readable trees passed structural checks, including 163 fresh candidates with confirmed shape. One file with ten checkpoints failed strict JSON parsing. Its records count only in the inventory. Across the 198 requests, 186 reported completion usage totalling 258,120 tokens. Twelve remain unknown.

## Mistral 5 Nano correction (7aeb829)

With semantic thinking disabled, the two observed Mistral 5 Nano IDs now request effort none and a reasoning cap of 250 within 2,000 output tokens. Basalt v0.10.0 maps none to low on this model. Normal agent requests and retry policy are unchanged.

An isolated Pi 1.10.0 RPC replay of the December 21 14:00 UTC cut on Basalt with Mistral 5 Nano Preview MXFP4 (165,888 context, 8,192 model output) persisted fresh memory in one attempt. Both inputs measured 10,005 tokens. The original stopped at 2,000 and the replay completed at 1,082 without schema repair. Summary length was 9,304 UTF-16 units. At 106 s with concurrent activity, latency remains close to the 120 s deadline. The replay is excluded from field counts.

Frozen Pi 1.9.0 verification in an isolated Windows copy passed typecheck, 647 Bun tests (real-sessions excluded), 27 regression tests and the host lifecycle. LIM installed the pinned commit in dev-work-v5. A new Pi 1.10.0 RPC process registered both VCC commands alongside refine. Existing interactive processes require reload.

## Development goal (2026-12-22) — adaptive semantic budgets

A previously unseen model should reach a suitable output budget and deadline
within a few compactions without a new extension release or a hand-written profile.
Three Muse Glimmer 1.5 passes stopped at 2,000 tokens in 118–120 seconds.
All three fell back to deterministic summaries and produced no fresh checkpoint.

The baseline covers exact-ID overrides and bounded next-cut recovery.
[E06](lim-e06-budgets.md) adds opt-in branch-local learning at 9b0672b and
separate audit counters at a47a303. Controlled real-model testing remains open.

- Start from global defaults. Respect explicit operator limits and model capacity.
- Use observed output, duration and finish reasons separately for Full and Delta.
  Distinguish truncation from timeouts. Reduce budgets only after sustained
  successful passes with spare capacity. Ignore missing usage when estimating demand.
- Isolate observations by provider and model. Expose decisions and support reset.
- Verify with replay and field sessions on previously unseen models. Compare
  time to first fresh checkpoint, subsequent Delta success, fallback rate,
  latency, token cost and memory quality against fixed budgets. Check that
  switching models cannot carry over another model's budget.

## Next review

Validate fresh memory across consecutive Mistral checkpoints and inspect task transitions against source evidence. Review timeouts and infeasible summaries separately. Confirm the selected host and exact E03 profile before acceptance. Keep E04 trial data separate from E03. Controlled comparisons belong to E05.
