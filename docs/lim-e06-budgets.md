# E06 — Adaptive semantic budgets

Baseline [ca1a3f8](https://github.com/lenny-cp/pi-vcc-llm/commit/ca1a3f8571e9619a3811487c9558891745993dd4) includes E05. The December 22 roadmap records three length stops at 2,000 tokens after 118–120 seconds. Use these as replay inputs. They do not establish the output required for a successful answer.

## Contract

- **A. Scope.** Require opt-in, semantic compaction, lifecycle and incremental planning. Start from the configured global limits. Keep exact-ID token and timeout profiles on their existing policy. Keep Full and Delta history separate for each provider and model on the active branch. A reasoning-effort hint alone does not pin the budget.
- **B. Evidence.** Use only persisted VCC plans and validated attempt reports. Increase output after a length stop. Increase the shared deadline after a timeout. Do not equate missing usage with zero demand. Never add requests, change the cut boundary, or reset the retry deadline. Respect explicit ceilings and advertised capacity.
- **C. Visibility.** Persist a versioned decision alongside the E04 plan. Preview the next budget without inference. Support branch-local reset without deleting memory or changing global configuration.
- **D. Verification.** Run deterministic replays, malformed-record and profile-switch tests, the frozen regression suite and a real Pi host with a loopback fixture. Compare time to first fresh checkpoint, Delta success, fallback, token use, latency and retained evidence in paired local trials before recommending defaults.

## Policy and controls

The [configuration example](../README.md#config) is deliberately opt-in. The planner requires a known provider, model ID, positive advertised model output, and a context window above the 4,096-token margin. The adaptive ceilings must both be explicit positive integers, at most 32,768 tokens and 1,800,000 ms. Invalid or incomplete policies leave the existing planner in place. Exact-ID profiles containing any normal or recovery token or deadline field also stay on the existing policy. A reasoning-effort hint alone allows learning.

The starting values come from global semantic settings. The existing Mistral 5 Nano Delta start remains at most 1,600 tokens. These starting values are the lower bounds for cooldown, subject to all ceilings. The current model output limit, context window minus the margin and adaptive token ceiling cap planned output. The previous observed prompt size limits growth when known. It does not measure the next prompt. Context planning remains advisory and a changed prompt can still exceed available capacity.

| Last matching evidence | Next cut of the same mode |
| --- | --- |
| Validated length stop | Double output. When duration is known, reserve at least 1.25 × elapsed time × the effective output growth factor. |
| Timeout | Double the shared deadline only. |
| One accepted request with normal stop and known output and duration | Raise each limit used at 90% or more by 25%. |
| Three such successes at identical limits with both metrics at or below 60% | Lower both limits by 25%, bounded by the starting values. Require three new observations at the new limits before another decrease. |
| Other failures, missing completion usage on success or a success after retry | Hold the last effective limits, subject to current ceilings. |

Every increase is capped. A length stop is direct evidence even when token usage is unavailable. The input reduction and reconciliation schedule from E04 still applies. No extra inference or immediate retry is introduced. Existing retry admission shares one absolute deadline.

A persisted `details.updatePlan.adaptiveBudget` v1 records the provider, chosen timeout, output and deadline ceilings, reason and up to three prior observations. The same plan's `mode` and `outputTokens` and the existing semantic model ID complete the key and decision. The reason records the signal even if already capped. No endpoint, credentials, response body or separate learned-state file is added. Only recorded adaptive plans on the selected ancestry contribute. A fork inherits its common prefix. An independent session starts cold. Hosts serving the same provider and model ID share the identity, so reset after changing backend or quant under an unchanged ID.

`/pi-vcc-status` previews the next eligible decision. `/pi-vcc-status reset-budget` appends a custom marker for both modes of the selected provider and model. Older checkpoints remain available to memory and recall. Disabling learning leaves the history in place for later use.

## Offline evidence and field comparison

At 9b0672b the frozen Pi 1.10.0 suite and a compatibility worktree with the Pi 1.9.0 manifest and lock from 5f52f2c each passed typecheck, 779 Bun tests, 27 Vitest tests and the offline host lifecycle. The synthetic Delta sequence retained stale memory after a length stop at 512, then committed fresh memory at 1,024 on the next cut. Exactly two requests were dispatched for the two cuts. The separate planner replay turns a 2,000-token length stop at 120 seconds into 4,000 tokens and 300 seconds, then reaches 6,144 and 450 seconds on a second stop at 298 seconds. These are policy tests, not measured model outcomes.

For a matched trial use a fresh session per arm, the same provider, model, quant, engine, prompt sequence and context settings, and at least three repeats with alternating arm order. Keep the same semantic starting budget and reasoning effort. Enable the adaptive block only in the candidate. Keep exact-ID limit fields absent in both arms. Never mix real sessions into the repository.

Run `python3 scripts/audit-e04.py <session-directory>` on each arm separately. The audit follows the last persisted leaf per file. Compare the `budget_fixed_full_`, `budget_fixed_delta_`, `budget_adaptive_full_` and `budget_adaptive_delta_` groups. Fixed means a classified E04 plan without an adaptive block. Linked freshness checks the immediate parent type. It does not validate semantic correctness. Divide duration by timed cuts and report missing usage separately from known completion tokens including retries. Check ceiling hits and timeout or truncation counts. Record elapsed time to first linked fresh checkpoint and manually score retained goals, decisions and evidence against the same task checklist. The aggregate audit cannot establish matching profiles or memory quality.
