# V2 — Pi SDK compatibility

Status: initial dual-version CI passed; real semantic lifecycle and dependency-lock preservation in follow-up. Not production acceptance.
Base: `len` 1a6f8f2; V1 endpoint commit 89d46e2; baseline CI run
[47530926650](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47530926650)
passed locked install, typecheck, unit/regression suites and offline Pi 1.5.0 host lifecycle.

## Design

- Keep committed package.json and bun.lock at the proven 1.5.0 development baseline until the candidate has evidence.
- Resolve the three exact 1.8.0 SDK packages together in a disposable CI checkout, never use latest or silently mix versions. The existing pinned TypeBox is initially unchanged; a peer/runtime mismatch must be investigated, not suppressed.
- Parameterize the existing real-host lifecycle probe using PI1_EXPECTED_VERSION. Assert exact manifest and installed SDK versions, host version and existing module identity/TypeBox contracts. Do not weaken assertions to obtain a green job.
- Separate baseline and candidate jobs: failures in resolution, typecheck, unit tests or real-host lifecycle are distinct evidence.
- No publish, secrets, real session data, live inference requests or changes to the workstation. The semantic hook integration uses synthetic fixtures and a local test server.

## Acceptance

- [x] V1 baseline CI passed.
- [x] Add an exact Pi 1.8.0 candidate job and version-aware host probe.
- [x] Inspect dependency resolution and TypeBox compatibility: run 47532634712 resolved all three Pi 1.8.0 SDKs and passed TypeBox 1.3.27 identity/version checks.
- [x] Initial SDK/hook/type compatibility: no source adaptation was needed for the tested contracts.
- [x] Confirm full unit/regression suite and host lifecycle on both versions: nested tools, Codemode, deterministic compaction without model call, Fabric delegation, raw provider events, abort/recovery, reload.
- [ ] Establish semantic-pass lifecycle and threshold behavior on the actual Pi 1.8 host; mocked hooks alone do not prove this.
- [ ] Review and commit a reproducible 1.8.0 dependency lock (or documented dual-version lock strategy) after validation.
- [ ] Verify pinned offline package installation, real guest extension loader, actual LIM provider/model switching, timeout/fallback and no accidental router autoload on dev-work-v4.
- [ ] Explicit approval before merge into len, updating the parent pi-extensions gitlink, or enabling semantic compaction.

This CI experiment is not a full compatibility certification. The candidate lock is ephemeral; no production dependency pin, extension installation or runtime defaults are changed.

## Follow-up evidence

[Dual-version CI run 47532634712](https://github.com/lenny-cp/pi-vcc-llm/actions/runs/47532634712) passed both jobs. The 1.8.0 job log confirms Bun 1.4.5, 453 Bun tests, 27 Vitest tests and one SDK host lifecycle test. No production Pi installation was changed. The new host regression exercises a successful hybrid compaction with real branch-entry evidence, persisted semantic state, a truncated semantic response retaining stale state, and disabled mode with zero extra calls. All ordinary model calls use the faux provider; the semantic endpoint is a temporary loopback HTTP fixture. This test remains pending until CI confirms it. Candidate lock artifacts are uploaded only after the candidate passes; manifest/lock checksums and runner provenance are recorded. The committed baseline still stays at 1.5.0 until the candidate lock is reviewed and adopted.
