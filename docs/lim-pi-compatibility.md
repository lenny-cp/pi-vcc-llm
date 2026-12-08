# V2 ÔÇö Pi SDK compatibility

## Active support policy (2026-12-08)

Operator decision: Pi 1.8.0 is the sole required SDK and host lifecycle baseline for E03; no rollback to Pi 1.5.0 is planned. The 1.5.0 lifecycle, dependency refresh and CI gates are retired, not failed or pending. Keep the historical lock pair and evidence below as reference only. The E03 offline CI runs the exact root lock, typecheck, unit/regression suites and real Pi 1.8.0 host lifecycle. The requirement for active-lineage, cancellation and orphan protection is unchanged. Future SDK upgrades require an explicit acceptance decision. Historical JSONL reader compatibility remains independent of runtime SDK support.

## Historical V2 evidence

Status: initial dual-version and hybrid lifecycle CI passed. Exact tested 1.8.0 lock adopted as the root development baseline; frozen dual-lock CI confirmation pending. Not production acceptance.
Base: `len` 1a6f8f2; V1 endpoint commit 89d46e2; baseline CI run
[47530926650](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47530926650)
passed locked install, typecheck, unit/regression suites and offline Pi 1.5.0 host lifecycle.

## Design

- Initially keep the 1.5.0 root baseline until the 1.8.0 candidate has evidence. After the candidate passes, use its exact tested manifest/lock at the root and retain the original 1.5.0 pair under compat/pi-1.5.0.
- Initial candidate resolution used all three exact 1.8.0 SDK packages together. Subsequent CI installs both committed dependency sets using --frozen-lockfile, with Bun 1.4.5. TypeBox stays at the tested 1.3.27.
- Parameterize the existing real-host lifecycle probe using PI1_EXPECTED_VERSION. Assert exact manifest and installed SDK versions, host version and existing module identity/TypeBox contracts. Do not weaken assertions to obtain a green job.
- Separate baseline and candidate jobs: failures in resolution, typecheck, unit tests or real-host lifecycle are distinct evidence.
- No publish, secrets, real session data, live inference requests or changes to the workstation. The semantic hook integration uses synthetic fixtures and a local test server.

## Acceptance

- [x] V1 baseline CI passed.
- [x] Add an exact Pi 1.8.0 candidate job and version-aware host probe.
- [x] Inspect dependency resolution and TypeBox compatibility: run 47532634712 resolved all three Pi 1.8.0 SDKs and passed TypeBox 1.3.27 identity/version checks.
- [x] Initial SDK/hook/type compatibility: no source adaptation was needed for the tested contracts.
- [x] Confirm full unit/regression suite and host lifecycle on both versions: nested tools, Codemode, deterministic compaction without model call, Fabric delegation, raw provider events, abort/recovery, reload.
- [x] Establish hybrid semantic-pass success, persistence, truncated response fallback, disabled mode on both real SDK host lifecycles with a synthetic HTTP server (run 47539225228).
- [ ] Establish proactive threshold behavior on the actual Pi 1.8 host; mocked hooks alone do not prove this.
- [x] Review and commit reproducible 1.8.0 root manifest/lock and retained 1.5.0 reference pair.
- [x] Confirm frozen dual-lock CI after adoption: run 47539780832 passed both exact locked dependency sets.
- [ ] Verify pinned offline package installation, real guest extension loader, actual LIM provider/model switching, timeout/fallback and no accidental router autoload on dev-work-v4.
- [ ] Explicit approval before merge into len, updating the parent pi-extensions gitlink, or enabling semantic compaction.

This CI experiment is not a full compatibility certification. Development dependency pins change only on the feature branch; no production extension installation or runtime defaults are changed.

## Follow-up evidence

[Dual-version CI run 47532634712](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47532634712) passed both jobs. The 1.8.0 job log confirms Bun 1.4.5, 453 Bun tests, 27 Vitest tests and one SDK host lifecycle test. No production Pi installation was changed. The new host regression exercises a successful hybrid compaction with real branch-entry evidence, persisted semantic state, a truncated semantic response retaining stale state, and disabled mode with zero extra calls. All ordinary model calls use the faux provider; the semantic endpoint is a temporary loopback HTTP fixture. This test remains pending until CI confirms it. Candidate lock artifacts are uploaded only after the candidate passes; manifest/lock checksums and runner provenance are recorded. The committed baseline still stays at 1.5.0 until the candidate lock is reviewed and adopted.

## Exact tested lock adoption

[CI run 47539225228](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47539225228) completed successfully for both versions; 1.8.0 logs explicitly record semanticLifecycle=pass, two HTTP fixture requests and outcomes success/truncated/disabled. The artifact [15940517353](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47539225228/artifacts/15940517353) was retrieved and verified independently.

- Source commit: 40ab2a8ff8f31d5d09ed304f3e6ee6a3c24fefc4
- Bun: 1.4.5; Node: v24.22.3
- ZIP SHA256: bf00cf3268a70dfb65d9785a6276ed7904c034f061a1926d9aed7bf0f0cf872d
- package.json SHA256: 14a2c8b0bb981b24a56d77a71f1f81547f9b88513b42ca61334d398d4860c1ab; Git blob: 31b6a047e90b722bca6f8133b7466dd5d999c657
- bun.lock SHA256: 8ca9311c97d2899ad0bc0b3e6b87fe58e260140805a5e973c8d5caa16f372c5f; Git blob: e258bbb7414d341df276971e4322774002dc4c16

The committed root blobs exactly match the verified artifact. The original 1.5.0 pair remains unchanged at compat/pi-1.5.0 and is selected only in the disposable CI checkout. No live dependency resolution, no second lock migration and no artifact-expiry dependency in future CI. The compatibility pair is excluded from npm packaging. When intentionally updating other development dependencies or scripts, review and refresh both dependency sets; do not silently treat an obsolete control as current.

## V2.3 proactive request lifecycle (implementation, pending CI)

The former 3-second cooldown was not a request lifetime: a slow compaction could be triggered again after it elapsed, and rejected requests had no callback-based cleanup. VCC now holds one request lease until its own Pi onComplete/onError callback or session reset, protects newer requests from stale callbacks, handles synchronous rejection and ignores missing/nonfinite/negative usage. session_compact still updates the cooldown but cannot release a different request. Manual/native compaction is never cancelled by this lease. Existing Codex recovery dispatch remains separate. Unit tests cover long pending operations, errors, old callbacks, unavailable compact method and invalid usage; the real host probe adds an actual proactive compaction using a faux provider with native auto-compaction disabled. This does not yet prove arbitration against concurrently enabled Pi-core auto-compaction or real-engine latency. Those remain explicit gates.

CI run 47541012236: unit/typecheck suites passed, but both real host jobs failed the new proactive event-count assertion (no extra session_compact event). The fixture armed the threshold immediately after a manual compaction, without allowing the established three-second cooldown to expire. Follow-up separates the scenarios with a real cooldown interval before arming the threshold. This is a test-setup hypothesis pending CI, not a confirmed product defect or accepted lifecycle test. No production cooldown or assertions were relaxed.

CI run [47541376749](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47541376749) passed both frozen SDK sets after fixture isolation: 467 Bun tests, 27 Vitest tests, one real SDK host lifecycle each. Proactive lease tested with native auto-compaction disabled. Core/VCC arbitration with both enabled remains open.

## E02 follow-up / E03

Local Pi 1.8.0 deterministic and hybrid smoke and real-workload compactions were observed. Native automatic compaction was used; this does not establish competing VCC proactive-trigger arbitration or Pi 1.5.0 real-engine acceptance. [E03](lim-e03-spec.md) requires locked Pi 1.8.0 host lifecycle evidence for memory/checkpoint correlation and orphan/cancel behavior. Pi 1.5.0 is historical only.

## E03-A implementation status (feature/e03-reliable-bounded-vcc, offline)

E03-A (Last Known Good Memory Integrity) is implemented on the feature branch on top of baseline 931e373: a structural content gate rejects empty candidates as failed/empty-candidate before any append (E02-C02 negative controls now pass), the hook re-checks the parent abort signal before appending, and Last Known Good memory resolves only over the active ancestry via the direct-parent relation between a persisted VCC compaction with a proven semantic success and its memory entry. Invalid, empty, orphan and failed candidates are ignored; there is no timestamp inference, no cross-fork lookup and no old-JSONL rewrite.

Verification in this offline environment: the real Pi 1.8.0 host lifecycle probe (scripts/pi1-host.mjs) proves the parent relation on the committed checkpoint (compaction.parentId === memory entry id) and the full empty-candidate rejection with stale LKG retention. Unit-level controls cover orphan candidates, abort-during-request, legacy/unknown report versions and fork isolation.

Pi 1.5.0 was not re-verified locally and is no longer an acceptance gate under the operator decision of 2026-12-08. This environment also lacks bun/vitest/tsc; the bun:test suite ran unmodified on a local Node runner shim (scripts/node-runner), 497/498 with the single pre-existing SDK 1.8.0 Agent/stream-function failure that also fails on the baseline commit.

### E03-A.1 independent-review hardening (on top of 56925e5)

Findings of the independent review of commit 56925e5, addressed here:

- R01 / spec A3 (report integrity): LKG provenance now treats a PRESENT report as authoritative and fails closed on malformed reports (non-object), non-VCC compactors, unknown/incompatible schema versions and self-contradictory reports (success outcome with stale/none memory or a failure code). The legacy `semanticCompaction` fallback applies only when the record genuinely carries no report. Historically valid VCC checkpoints — full report v1 and terse records — stay selectable. Negative controls: `tests/semantic-memory.test.ts` (R01 tests); the host-side resolution mirror in `scripts/pi1-host.mjs` implements the same rule.
- R02 / spec A4 (abort window on the real host): `scripts/pi1-host.mjs` now drives the exact E03-A4 window against the locked Pi 1.8.0 SDK: the candidate memory append is asserted to be persisted before a later `session_before_compact` handler calls the SDK's own `abortCompaction()`; the aborted pass then persists no checkpoint, the orphan candidate stays in the lineage but is never resolved as LKG, and the next successful compaction commits with the recovered memory as direct parent and becomes the new LKG. Injection uses only public SDK surfaces (inline extension factories, event ordering, public abort); no faked lifecycle evidence.
- R03 / spec A5 (incremental quality oracle): the first pass fixture now carries an active goal and an explicit constraint; the first successful memory reaches the second pass only via a validly linked compaction checkpoint, and the test asserts the actually generated request adopts it (decision, goal, constraint, rejected alternative present in the `<previous_memory>` block). The second pass closes the goal, advances the next action and retains the active decision, the constraint and the rejected alternative; the following compaction must not re-accumulate the closed goal in the previous-memory block. Human-labelled oracle assertions are reported per key (`tests/semantic-quality.test.ts`, `tests/support/semantic-quality.ts`).

Verification results (offline environment): real Pi 1.8.0 host probe `node scripts/pi1-host.mjs` passes (official runner, exact root lock, outcomes success/truncated/empty-candidate/abort-orphan/recovery/disabled). The unit suite under `tests/` ran unmodified on the Node shim runner: 499 tests, 496 pass; the 3 remaining failures (2 format-output Type-Catalog order-dependent failures, 1 normalize test requiring a Pi 1.8.0 default stream function) fail identically on the pre-change baseline and are unrelated to this hardening. Official gates `bun test`, `tsc --noEmit` and `vitest run __tests__` could not run here (bun/vitest/tsc absent); shim results are not a substitute for the canonical bun gate.

Residual risks: the abort-window injection proves the SDK-level cancel path through the VCC hook, not a crash/power loss between the appends (a crash leaves the same orphan and is covered by the fail-closed resolution rule, not by a live crash test); quality-oracle results are synthetic human-labelled fixtures, not LLM judgments (A5 gate by spec).
