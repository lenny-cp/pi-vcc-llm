# E05 — VCC Core Modernization

The comparison baseline is 33da263 (Pi 1.10.0, VCC 0.8.19 plus E04). Selectively adapt [sting8k/pi-vcc 0.13.2](https://github.com/sting8k/pi-vcc/tree/44b8f05007974d6ca25698caecbb7332317c536c) under its [MIT notice](../LICENSE.sting8k). Keep the E03/E04 checkpoint format, LIM routing, semantic pass, budgets and retention defaults stable.

## Acceptance criteria

- **A. Tool outcomes.** Match by call ID and name within one assistant turn. Resolve duplicates in order. Never borrow another call's output. Failed edits remain attempts in the E04 index. A failed shell call may contribute a commit only if its own output proves that it was made. Test aborted calls, retries, parallel results, reused IDs, heredocs and failed pushes.
- **B. Nested calls.** Read Pi's recorded nested calls for Codemode. Respect each child's outcome, missing arguments and incomplete traces. Keep Fabric traces working. Expose concise actions and searchable paths without attributing a script's shared output to an individual file.
- **C. Long sessions.** Stream JSONL for both recall consumers and compaction range lookup. Preserve global indices, lineage filters and excluded shell messages. Exercise split UTF-8 characters, malformed lines, missing files and a final line without a newline. Bound recall responses in UTF-8 bytes.
- **D. Controlled comparison.** Replay fixed synthetic cases against 33da263 and the candidate with an independent oracle. Record accuracy separately from resource use. Then compare matched real tasks with the same model, quant, engine, context and profile over multiple trials. Check branch persistence, retry rates, freshness, latency and budget pressure. Keep private sessions local.

Run the frozen install, typecheck, unit and regression suites and offline Pi host lifecycle before promotion. Offline validation does not establish real-model quality. Review extension-message recall and branch summaries separately because they affect which evidence enters the model context.
