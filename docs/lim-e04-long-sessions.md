# E04 long sessions — dev5 trial

The installed runtime at 7880689 includes G (b943f91), F (64cba63) and H (7880689). Existing Pi processes load the package with `/reload`. The user profile enables `fileIndex` and both `semanticCompaction.lifecycle` and `semanticCompaction.incremental`. These settings default to off. The prior config is backed up in the guest. The update preserves the model and inference service.

## E04-I — Compaction status

The two-line notification for native cuts and `/pi-vcc` uses the latest persisted VCC checkpoint on the active branch. The first line shows the branch count, summarized entries, retained entries and estimated tokens, VCC preparation time and unique indexed paths. The second shows the update mode, memory outcome, known semantic completion tokens including retries, and summary size in UTF-16 units. Additional flags identify retries, reduced input and cold-prefix retention. The active theme supplies success, accent, warning and error colors.

An older memory, a retry or at least 90% of the summary budget triggers a warning. A missing memory after failure, consecutive failures or an infeasible budget takes priority as an error. Disabled semantics use the accent color. The VCC cut can still succeed when semantic memory fails.

`/pi-vcc-status` reads the active branch without adding to the conversation or running inference. Full and delta counts require an explicit plan. The fresh percentage covers classified semantic outcomes only. Unknown usage stays separate from known token sums. Duration includes VCC processing and semantic attempts through preparation of the result. It excludes Pi persistence and rendering. Only timed checkpoints enter the average and total. Optional next-request usage includes new input and cache counters, so it cannot establish exact post-cut size. The next mode is a prediction from the current model, config and committed state.

## Recall

| Pi command | What to expect |
| --- | --- |
| `/pi-vcc-recall source:memory` | Working state and durable session items from the last successful snapshot, including age in VCC cuts |
| `/pi-vcc-recall source:history:1` | First page of ten committed snapshots, newest first |
| `/pi-vcc-recall source:history:1:backend api` | Snapshots containing both terms, case insensitive |
| `/pi-vcc-recall source:at:<id>` | Bounded historical rendering, explicitly marked as potentially outdated |
| `/pi-vcc-recall source:at:<id>:list` | Evidence keys for a past snapshot |
| `/pi-vcc-recall source:at:<id>:<key>` | Earlier source excerpts limited to the branch prefix at that checkpoint |
| `/pi-vcc-recall source:files:1` | Ten recent or pending paths, with observed read offsets and limits |
| `/pi-vcc-recall source:files:1:client.ts` | Filter file activity by a literal path fragment |

The agent can use the same selectors through the source parameter of vcc_recall. Historical lookup follows successful linked memory on the current ancestry, including compatible E03 records. It never silently promotes an old task to current status. It cannot restore information never recorded by the model or source entries. File pages begin with the first indexed checkpoint.

## Files

Each checkpoint stores file activity events. Folding branch events recovers earlier paths without serializing the entire index on every cut. A short overview prioritizes pending work and reports how many entries are available only in the index. The first migration interprets the previous comma-separated path list on a best-effort basis. Legacy path boundaries can be ambiguous.

Fingerprints cover the returned text of specific read ranges. A changed range or observed write invalidates prior read evidence. External changes remain invisible until observed. A passing path-specific validate_file, check_file or test_file tool is distinguished from a successful edit. General shell test results do not prove validation of an individual file. The index never suppresses a requested read.

## Incremental memory

A full baseline or model change uses the full schema. Continuations request a current state and scoped changes plus optional item updates and explicit archive IDs. The runtime merges a detached copy, preserves omitted items and rejects conflicting or overflowing patches. Existing commit correlation, stale fallback, and retry rules still apply. The model sees turns since the last successful cut, including gaps due to failure, subject to input limits. After four successful deltas, a full reconciliation revisits a bounded recent history. A schema or JSON failure also triggers full reconciliation on the next cut.

Mistral 5 Nano deltas use at most 1,600 tokens, reverting to the configured ceiling after truncation. Full passes retain the configured 2,000-token ceiling in dev5. Two consecutive same-model timeout or truncation failures of the same kind halve the next input allowance subject to the 1,000-character minimum. No extra inference job is scheduled.

## Evidence and limits

- Typecheck, 670 Bun tests excluding external real sessions, 27 regressions and Pi 1.9.0 lifecycle passed. A synthetic 50-pass test used ten full snapshots and forty deltas.
- In an isolated Pi 1.10.0 guest profile, two copied session intervals with loopback fixture responses produced fresh full and delta records, 47 and 17 file observations, and four successful recall commands. A fixture assumption about always having a new user turn initially caused a transport failure and stale fallback. The corrected fixture accepted tool-only progress.
- Replacing only the old file section in six oversized historical summaries with the new overview produced estimated totals of 16,491, 16,707, 15,972, 19,640, 15,981 and 22,966 UTF-16 units. The other sections were held fixed. This is a counterfactual size estimate. The largest case still exceeds the 20,000-unit target.
- Real model accuracy, usage and latency remain unverified. Run `python3 scripts/audit-e04.py ~/.pi/agent/sessions` inside the guest repository for aggregate full and delta outcomes, known completion tokens, missing usage, file counts and infeasible summaries. Keep raw logs local.
