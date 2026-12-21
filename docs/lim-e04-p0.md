# E04 P0 — Identity, scoped instructions and sources

Historical P0 milestone on 2026-12-21 — offline prototype on `dev/e04-p0`. E03 acceptance remains open. The subsequent [D and E field trial](lim-e04-recall-retention.md) supersedes this deployment status.

## Why this increment

The [field review](lim-roadmap.md) covers 198 structurally auditable checkpoints. The following counts use the 163 fresh records on those selected ancestries through 14:11 UTC. For each category, compare the primary field after whitespace folding to the preceding fresh record in the same file. Count occurrences separately across checkpoints.

| Category | Items | No evidence IDs | Same ID with different text |
| --- | ---: | ---: | ---: |
| Goals | 384 | 381 | 27 |
| Decisions | 609 | 324 | 22 |
| Findings | 947 | 110 | 95 |
| Preferences | 522 | 104 | 8 |

130 preferences lacked a reference to a user message, including the 104 with no references. One goal and one decision retained the same text under a different ID. These observations identify review candidates. A changed sentence may be a valid update, and a valid message ID alone cannot establish that the message supports a claim.

## Contract

Only an explicit boolean `semanticCompaction.lifecycle = true` enables E04 during a semantic pass. Leave it absent for E03. The active model, endpoint, trigger, token limits, retries, timeout and summary budgets stay under existing policy. Keep the existing v1 semantic memory as Pi's direct custom parent. Store the additive v1 lifecycle object on `compaction.details.lifecycle` alongside the existing report. There is no second append or external store.

### A — Identity

The runtime computes a 24-hex-character identifier from SHA-256 over the JSON pair of category and whitespace-normalized primary text. Casing and punctuation matter. Status and rationale can change without altering the ID. Reused model IDs cannot overwrite unrelated items. Repeated statements in one category merge. The candidate is rejected if their statuses conflict. A rewording gets a new ID. Identical statements across tasks still share a content key. No fuzzy equivalence or semantic merge is assumed.

### B — Constraints and changes of task

The model returns a required `changes` object with `add` and `release` arrays and an optional `taskStart`. Each change cites a new, visible user entry on the active ancestry and a complete sentence after whitespace normalization. Sentences split on whitespace following a period, question mark or exclamation mark. The maximum quote length is 240 characters. List items are accepted and stored with their lead-in and parent items, so "Never: / - deploy" stays "Never: deploy". A missing final punctuation mark is tolerated. Partial, ambiguous and over-long quotes are not.

- Keep up to six active constraints across checkpoints, including those omitted by the next response.
- A task switch expires task constraints. Session constraints survive until explicitly released. A release must cite an active ID. The checkpoint records released and expired IDs.
- The model proposes scope, transition and revocation. A matching quote validates origin only. Human-labelled tests must still check meaning, negation, quotations and user intent.
- Drop a change without a matching new user statement and report it in `schemaIssue`. Existing constraints stay active. A dropped new rule is not proposed again later. Reject overflow, conflicting statuses and invalid deltas as schema failures. Repair full answers, never deltas. A retry names the violated rule. The E03 retry limit, nonempty memory check and stale fallback still apply. Constraints alone cannot replace a nonempty memory.
- Only a successful checkpoint with a linked memory can contribute state. Old E03 checkpoints start with no lifecycle. Turning E04 off ignores the extension. A later successful E03 checkpoint starts a new baseline if E04 is re-enabled.

### C — Source index

Each indexed item stores category, ID and up to four references with entry ID and branch message role. Empty references mean missing evidence. User preferences require a user reference. Newly cited IDs must be visible in the selected input and correspond to real branch messages. Matching prior items can retain earlier references. Stored indexes are never used as proof of ancestry. Constraint text is included in active state and summary rendering, while the source index contains no message bodies. The old evaluator continues to see the v1 memory. E04 fields require separate review.

## Verification and release gates

Local verification of 1544a2d in an isolated Windows copy with the frozen dependencies passed `bun run typecheck`, `bun test ./tests --path-ignore-patterns '**/real-sessions.test.ts'` (657), `bun run test:regression` (27) and `bun run test:host` (one host test including two E04 checkpoints). The dead-code check remains red. Comparing tracked sources against 45c1d39 showed the same four unused exports and twelve unused exported types. Two ignored node-runner files also appear in the working copy. No inference requests were sent to LIM.

Run the frozen typecheck, Bun tests excluding real sessions, Vitest regression suite, dead-code check and `bun run test:host`. The host probe uses Pi 1.9.0, a synthetic provider and a loopback fixture. Two successful compactions must retain the same goal ID, user reference and session instruction. Negative tests cover invalid sources, partial quotes, stale replay and orphan entries.

Before enabling on a working sandbox, review labelled multi-task examples for wrong scope, unsupported releases, dropped goals, changed wording, stale sources and false preferences. Measure request size, truncation, latency, fallback rate and infeasible summaries on the intended Pi and model versions. No live E04 accuracy or performance claim follows from the offline suite. Selective retrieval and adaptive retention remain separate follow-ups.
