# E06 — Adaptive semantic budgets

Baseline [ca1a3f8](https://github.com/lenny-cp/pi-vcc-llm/commit/ca1a3f8571e9619a3811487c9558891745993dd4) includes E05. The December 22 roadmap records three length stops at 2,000 tokens after 118–120 seconds. Use these as replay inputs. They do not establish the output required for a successful answer.

## Contract

- **A. Scope.** Require opt-in, semantic compaction, lifecycle and incremental planning. Start from the configured global limits. Keep exact-ID token and timeout profiles on their existing policy. Keep Full and Delta history separate for each provider and model on the active branch. A reasoning-effort hint alone does not pin the budget.
- **B. Evidence.** Use only persisted VCC plans and validated attempt reports. Increase output after a length stop. Increase the shared deadline after a timeout. Do not equate missing usage with zero demand. Never add requests, change the cut boundary, or reset the retry deadline. Respect explicit ceilings and advertised capacity.
- **C. Visibility.** Persist a versioned decision alongside the E04 plan. Preview the next budget without inference. Support branch-local reset without deleting memory or changing global configuration.
- **D. Verification.** Run deterministic replays, malformed-record and profile-switch tests, the frozen regression suite and a real Pi host with a loopback fixture. Compare time to first fresh checkpoint, Delta success, fallback, token use, latency and retained evidence in paired local trials before recommending defaults.
