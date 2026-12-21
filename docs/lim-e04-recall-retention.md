# E04 D and E — dev5 field trial

## D — Selective recall (8668ee6)

Use `/pi-vcc-recall source:list` and then `/pi-vcc-recall source:<key>`. The Pi command displays the result without starting a model turn. The equivalent tool calls are `vcc_recall({source:"list"})` and `vcc_recall({source:"<key>"})`. Source mode cannot be combined with broad search, off-branch scope, paging or expansion.

The resolver uses the last successful active-branch checkpoint and its direct v1 parent. An E03-only checkpoint has no E04 lookup. Keys are derived from indexed items, the current state or active constraints. Only text from prior messages is returned, up to four references and 800 UTF-16 units per excerpt. Thinking blocks, binary parts and tool-call arguments are excluded. Results are historical evidence. A valid reference does not establish that a claim follows from it. Original broad search remains available separately.

## E — Adaptive retention (8df9bf3)

Set `adaptiveRetention` to boolean true to opt in. Independent of `semanticCompaction.lifecycle`. Record the result in `details.retention` (schema version 1) alongside the original budget plan and observed retained-token estimate.

- Start with the requested keep-recent target bounded by estimated input headroom, the recommended reserve including the 4,096-token safety margin, overhead and the existing hard cap.
- Inspect the first assistant response after the preceding VCC cut on this branch. Require matching model and provider. Use the reported cache read share of input plus cache reads and writes. Ignore missing, malformed, aborted and failed measurements.
- Below 25% reported read share, reduce the soft target by 25% for this cut. These are experimental settings. Missing observations leave the headroom-based target unchanged. Unknown or infeasible budget plans fall back to the existing cut policy.
- Keep the existing turn and tool-cycle boundary logic. The target can be exceeded to preserve a complete turn. Trigger ownership, hard-cap handling, semantic request limits and provider selection remain unchanged.

Cache counters are provider reports. No physical KV residency, speedup or quality gain is inferred. For evaluation compare target, actual kept estimate, first subsequent assistant usage, time to next cut, failed passes and loss of task context across comparable workloads.

## Verification

Frozen Pi 1.9.0 development copy on Windows passed typecheck, 662 Bun tests excluding real sessions, 27 Vitest regressions and the host lifecycle. The offline cold-prefix fixture moved a cut past a completed tool call and result together, while a warm observation preserved the turn. Existing E03 and [E04 P0](lim-e04-p0.md) acceptance questions remain open.

## Field trial started 2026-12-21

LIM pinned 8df9bf3 and installed the extension in dev-work-v5. Both settings were enabled after saving the previous config in the guest. Pi 1.10.0 registered both VCC commands and refine in a new process. Existing interactive processes require `/reload` or restart.

An isolated replay of the December 21 14:00 UTC session cut with Mistral 5 Nano Preview MXFP4 reached the 120 s semantic deadline during concurrent inference. One request, usage unknown, no fresh memory. The persisted deterministic fallback had 7,638 UTF-16 units. The first comparable response following the previous cut reported 25% cache reads, so the target stayed at 20,000. A separate local fixture on the same guest and copied history produced one fresh indexed item and a successful source command with a persisted excerpt. This fixture used a simulated model reply.

Run `python3 scripts/audit-e04.py ~/.pi/agent/sessions` from the guest repository for local aggregate counts on the last persisted lineage per file. The initial natural workload count was zero E04 checkpoints, with one unreadable file skipped. Temporary replay copies are excluded. Review any skipped files independently. Checkpoint counts are per file and can include shared fork history. No scheduled inference or engine switching is required.
