# LIM / VCC development roadmap

Status: E02 evaluated; E03 and evaluation kit v0.2 implementation contracts proposed for review. The E-series identifies experiments/delivery gates; it does not renumber the historical V1–V6 documents or imply production acceptance.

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
| E03-A/B/C reliable VCC | A/A.1 implemented and independently reviewed (56925e5, 477b297, 827b85b); B/C implemented locally (1c1b212) with review hardening for R04–R09, pending official gates and re-review | Last-good integrity; bounded structured-output retry; versioned attempt telemetry; locked Pi 1.8.0 SDK and real-host validation. B/C status and evidence: [Pi compatibility](lim-pi-compatibility.md) |
| E03-D bounded summary | After A/B/C review, P0 | Separate policy/commit and bounded deterministic history; preserve critical state or explicitly report infeasibility |
| Evaluation kit v0.2 | Parallel, P0 | Offline reader, compatibility, usage coverage, memory evolution, provenance, context/cache; shell/RTK and reasoning analysis in subsequent increments |
| E04 context lifecycle manager | Planned | Stable identities, explicit constraints and scope, source index, selective rehydration, adaptive retention; cache-aware policy only after evidence |
| E05 controlled benchmark | Planned | Matched tasks/model/quant/engine/profile, multiple trials, independent oracle and failure accounting |

## Ownership and integration

Local runtime stream: start from the approved specification commit in a separate implementation branch (suggested feature/e03-reliable-bounded-vcc). Own runtime source and tests; no evaluator imports. Implement A then B/C (shared attempt contract), then D only after separate review. Keep a clean commit per independently reviewable slice.

Cloud evaluation stream: own evaluation kit and independent code/evidence review, in a separate branch (suggested feature/eval-kit-v0.2) or portable release archive. Only synthetic fixtures in Git. Do not copy real session logs, private paths, raw tool outputs, diagnostic response bodies or credentials to the repository. No dependency on runtime TypeScript modules.

Specs first: if the implementer encounters an ambiguity, incompatible SDK behavior or a necessary deviation, record the affected requirement ID, observed evidence, proposed resolution and impact. Do not silently relax the requirement or its tests. Update the spec with reviewer/operator agreement, then implement. A progress entry must cite commit, tests, observed runtime evidence and outstanding gates; a green mock test alone is not real-engine acceptance.

No push of implementation commits, merge, publishing, changes to global Pi/LIM configuration or production promotion without operator approval. The review branch for these documents is independent of the E02 baseline. Record the precise tested revision and effective profile. Keep LIM's existing inference/engine control independent; telemetry must not require engine switching, polling or new service dependencies.

## Next review

Approve the E03 spec and shared telemetry contract; start runtime A and evaluator increment K1 independently. Review A before enabling retry; review A/B/C before bounded summary; run a new observed E03 session only after runtime gates pass. No production acceptance is inferred from E02.
