# V2 — Pi SDK compatibility

## SDK baseline (2026-12-25)

The 0.8.19 integration uses the upstream Pi 1.10.0 lock for development and offline CI.
The fork keeps its version-aware host probe, E04 lifecycle checks and opt-in
semantic settings. Changing these development pins does not update an installed
Pi host or enable inference. Live acceptance still requires the selected runtime,
profile and persisted branch history.

## E03 baseline (2026-12-10)

The operator selected Pi 1.9.0 as the active host and SDK baseline for E03. CI ran
the exact root lock, typecheck, unit tests, regression tests and the Pi 1.9.0
host lifecycle. The real-workload acceptance run must verify persistence on the
selected ancestry and record the effective profile. Pi 1.5.0 and Pi 1.8.0 results
below document earlier runtime baselines.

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

## E03-B/C implementation status (on top of 827b85b, offline)

E03-B (bounded structured-output reliability) and E03-C (attempt telemetry) are implemented on `feature/e03-reliable-bounded-vcc` on top of 827b85b (which contains E03-A plus the two E03-A.1 follow-up fixes). Mapping of requirement IDs to code and tests:

- **B1** — `src/semantic/client.ts` classifies HTTP status, allowlisted provider code (`structured_output_failed` only; anything else is stored as `null`), truncation (`finish_reason: length`), network, timeout, abort, invalid-JSON, schema-validation, empty-response and empty-candidate separately. A dispatched-request boundary distinguishes pre-dispatch rejections (not a request) from transport failures (still a dispatched attempt). The HTTP error body is parsed only to compare against the allowlist and to extract reported usage; raw provider text, prompts, headers, URLs and credentials never reach telemetry (leak controls in `tests/semantic-retry.test.ts` and the real-host probe assert the serialized report contains neither `SECRET` nor non-allowlisted provider strings).
- **B2** — `semanticCompaction.maxAttempts` (integer 1|2, default 1) in `src/core/settings.ts`; every other value (0, 3, negatives, non-integers, strings, booleans, objects) normalizes to 1 (`tests/semantic-settings.test.ts`). All attempts share one absolute deadline (`timeoutMs` remaining per attempt, no per-attempt reset) and the parent `AbortSignal`; attempts are sequential, never concurrent, and no hidden extra model call is possible (`tests/semantic-retry.test.ts` shared-deadline and parent-abort scenarios; the real-host probe asserts the faux provider call count is unchanged across semantic passes).
- **B3** — at most one additional attempt, only for HTTP 502 **and** `structured_output_failed`, `invalid-json`, `schema-validation`, `empty-response` or `empty-candidate`; truncation, other 5xx, network, timeout, abort, endpoint-policy and persistence failures are terminal (`src/semantic/memory.ts`). The retry re-dispatches the identical request built from the same previous good memory — the host probe asserts `deepEqual` of both captured request bodies; a failed candidate is never fed back and never appended. A structurally valid repaired candidate is accepted with `schemaRepair` telemetry; a repair cannot establish truth.
- **B4** — terminal failures use the unchanged A2 behavior (stale LKG rendering, `failureMode: vcc-only`), request/response size bounds are unchanged and no new dependencies are added.
- **C1** — `report.semanticAttempts` is an additive, independently versioned extension (`schemaVersion` literal 1) in `src/core/compaction-report.ts`, emitted only after the strict internal reader validates it; legacy `report.semantic.httpRequests` stays `0|null` and is never backfilled.
- **C2** — attempts distinguish dispatched request (`request-failed`), valid HTTP response with rejected candidate (`candidate-rejected`) and accepted candidate (`candidate-valid`); `candidateDisposition` describes the hook outcome only (`accepted-for-commit`, `rejected`, `no-candidate`, `persistence-failed`). `requestCount` is the actual dispatch count; usage from error responses with valid usage counts is preserved; `usageComplete` is true only when every dispatched request carries all three valid counts (vacuously true for zero requests); unknown is `null`, never zero; no counts are inferred from elapsed time; terminal failures retain earlier attempt observations. A canceled hook without a persisted checkpoint creates no fake compaction — absent telemetry is a coverage limitation, matching the contract.
- **C3** — sanitization keeps only allowlisted codes, mapped finish reasons and verbatim usage counts; the reader distinguishes missing / unknown-version / malformed / valid (`readSemanticAttempts`), unknown extensions never invalidate a valid checkpoint, and 16+ malformed negative controls are covered by `tests/semantic-attempts-contract.test.ts`. Existing session files are not sanitized or rewritten.

Verification (offline environment): `tests/semantic-retry.test.ts` (26 tests, real local HTTP server, observed dispatch counts), `tests/semantic-attempts-contract.test.ts` (contract fixtures and reader matrix) and `tests/semantic-contract-fixtures.test.ts` (shared cross-language fixtures, R09) pass; the full `tests/` suite under the Node shim runner is 581 tests / 578 pass with the same 3 pre-existing baseline failures documented above. The real Pi 1.8.0 host probe `node scripts/pi1-host.mjs` passes with outcomes `success, truncated, empty-candidate, abort-orphan, recovery, retry-success, terminal-error, retry-exhausted, disabled` (10 semantic dispatches): the retry scenario proves a 502 `structured_output_failed` retried once with the identical request on the real SDK lifecycle, persists the exact two-attempt telemetry in the committed checkpoint (`usageComplete: false` for a usage-less error response, verbatim usage for the valid response), and makes the retried candidate the new proven LKG; the terminal scenario proves a non-allowlisted 502 is terminal at one dispatch with `providerErrorCode: null` and stale LKG retained; the exhaustion scenario (R07) proves two consecutive allowlisted 502s at `maxAttempts: 2` dispatch exactly two identical requests, persist both observations with disposition `rejected`, append no replacement memory, retain the stale Last Known Good memory and leave the last proven LKG untouched. No live LIM endpoints are contacted in CI.

Official gates `bun test`, `tsc --noEmit` and `vitest run __tests__` could not run in this environment (bun/vitest/tsc absent); shim and host-probe results are labeled non-official accordingly and do not replace the canonical bun gate. Local real-engine acceptance with the exact E03 experimental profile remains a follow-up gate after review.

Documented deviations and ambiguities (no interface changes made unilaterally):

- Deadline classification: when the shared deadline fires, the failure is deterministically classified `timeout` even if the linked abort is observed first; the contract names `timeout` and `aborted` as distinct codes but does not fix the race, so the implementation removes the nondeterminism with an explicit deadline flag.
- `candidateDisposition` is computed at the hook boundary only, per the contract's "describes hook outcome only"; an abort between successful attempt and SDK append yields no persisted checkpoint (abort-orphan scenario) rather than a rejected-checkpoint record.
- The contract's requirement to preserve usage from error responses was not in the initial B1 slice and was added in this slice with a dedicated test; the client now also carries usage on `truncated`/`empty-response` classifications for the same reason.
- Real-host retry/terminal scenarios use the faux OpenAI-compatible localhost server (official host probe, simulated inference); no live provider evidence is claimed.

## E03-B/C.1 review hardening (on top of 1c1b212, offline)

Independent-review findings R04–R09 against baseline `1c1b212`:

- **R04 (typecheck, CI run 48066528632)** — `src/semantic/memory.ts` references `SemanticClientFailure` without importing it (TS2304). The type import is restored from `./client` (`SemanticClientFailure` is exported there, `src/semantic/client.ts`). The strict `tsconfig.json` is unchanged. The repository toolchain has no TypeScript binary, but a typecheck borrowed from an adjacent local checkout (TypeScript 6.0.3, non-official) reports zero errors for `tsc --noEmit -p tsconfig.json` across all of `src/`, confirming the TS2304 is gone; the canonical confirmation remains the official CI typecheck gate.
- **R05 (observed HTTP status)** — `SemanticCompletionResult` now carries the actual observed `httpStatus`; `src/semantic/memory.ts` records it verbatim in every candidate observation instead of a hardcoded `200`. Tests preserve non-200 *successful* statuses verbatim: an accepted 201 candidate and a rejected-then-valid 201/200 sequence (`tests/semantic-retry.test.ts`, R05 block); the client returns `httpStatus` from the success path unchanged.
- **R06 (absolute deadline & observation integrity)** — the shared absolute deadline is now enforced at every await boundary: the client computes one `deadlineAt` and checks wall-clock expiry after dispatch, after the response and before choice parsing (including the HTTP error-body parse path, where an expired deadline classifies as `timeout`, not `http`); `runSemanticCompaction` re-checks the deadline and the parent abort before the acceptance boundary. A gate-passing candidate that is not accepted in time is still recorded (`outcome: "candidate-valid"`) and the terminal error carries the observations. Deterministic negative controls (`tests/semantic-retry.test.ts`, R06 block): (a) response arrival with status 201 followed by deadline expiry before body resolution — terminal `timeout`, one observation preserved with `httpStatus: 201`, no second attempt; (b) a multi-megabyte candidate whose synchronous JSON parse / schema validation / repair outlasts the (delayed) timer — the acceptance boundary rejects it as `timeout` and keeps the observation; (c) a parent abort during the retry at `maxAttempts: 2` — exactly two dispatches, first attempt's `502`/`structured_output_failed` observation preserved, aborted attempt recorded with `httpStatus: null`, disposition `rejected`, no memory appended. Documented limit: JavaScript timers cannot fire during synchronous processing, so enforcement is explicit wall-clock checks, not preemption; a long synchronous decode can complete within the slice but can never be *accepted* past the deadline.
- **R07 (retry exhaustion)** — explicit two-consecutive-retryable-failure tests with and without an LKG memory (`tests/semantic-retry.test.ts`, R07 block): exactly two identical dispatches, both observations persisted, disposition `rejected`, no replacement memory, stale-LKG rendering with the memory marker (with LKG) or the deterministic VCC-only summary (without LKG). The real Pi 1.8.0 host probe adds the `retry-exhausted` scenario asserting the same on the real SDK lifecycle (request-body `deepEqual`, both observations with `providerErrorCode: structured_output_failed`, no appended memory entry, stale marker, unchanged proven LKG, no raw provider text).
- **R08 (LKG report consistency)** — `provenSemanticSuccess` in `src/semantic/memory.ts` and the independent host resolver in `scripts/pi1-host.mjs` now reject an explicit `mode: "deterministic"` report even when `semantic.status` is `success`; only `mode: "hybrid"` (or an omitted mode, i.e. terse historical records) stays compatible. Negative control on both sides: the deterministic/terse branch pair in `scripts/pi1-host.mjs` (synthetic branch, resolver-level) and the mode tests in `tests/semantic-memory.test.ts`.
- **R09 (shared contract fixtures)** — new language-neutral fixtures `tests/fixtures/semantic-attempts/cases.json` (+ `README.md`) with 17 cases covering valid records, missing vs explicit `null`, unknown vs malformed `schemaVersion` values, field validation, retry-eligibility cross-attempt invariants, outcome/failure consistency, disposition consistency, usage-coverage consistency and cross-field disposition/report checks. `tests/semantic-contract-fixtures.test.ts` executes them against the TypeScript reader (`readSemanticAttempts`, extension-only layer) and the new `validateSemanticAttemptsInReport` (cross-field layer against the containing report); the two layers are deliberately separate so an unreadable extension never invalidates an otherwise valid report. The Python evaluation kit was NOT modified; the interpretations that the contract leaves open are documented in the fixture README rather than silently codified (missing vs `null`, positive-integer-only unknown-version, the five cross-attempt invariants, vacuous usage completeness).

Requirement-to-test mapping for this slice: R04 → CI typecheck gate (blocked locally); R05 → R05 block in `tests/semantic-retry.test.ts`; R06 → R06 block (three deterministic negative controls); R07 → R07 block + host-probe `retry-exhausted`; R08 → host-resolver negative control + `tests/semantic-memory.test.ts`; R09 → `tests/semantic-contract-fixtures.test.ts` + `tests/semantic-attempts-contract.test.ts` reader updates.

Residual risks for this slice: (1) the local typecheck used a borrowed TypeScript 6.0.3 binary (non-official toolchain version) and only covers `src/` per the project tsconfig; (2) the R06 synchronous-decode control relies on wall-clock timing margins (40 ms deadline vs a multi-megabyte synchronous decode) — generous locally, but a machine-speed-dependent test in principle; (3) the exhaustion host scenario reuses the faux localhost server (no live provider); (4) fixture interpretations for R09 are proposals pending contract revision — the Python kit must adopt them explicitly or the contract must be updated, not either side silently.
