# E05 — VCC Core Modernization

The comparison baseline is 33da263 (Pi 1.10.0, VCC 0.8.19 plus E04). Selectively adapt [sting8k/pi-vcc 0.13.2](https://github.com/sting8k/pi-vcc/tree/44b8f05007974d6ca25698caecbb7332317c536c) under its [MIT notice](../LICENSE.sting8k). Keep the E03/E04 checkpoint format, LIM routing, semantic pass, budgets and retention defaults stable.

## Acceptance criteria

- **A. Tool outcomes.** Match by call ID and name within one assistant turn. Resolve duplicates in order. Never borrow another call's output. Failed edits remain attempts in the E04 index. A failed shell call may contribute a commit only if its own output proves that it was made. Test aborted calls, retries, parallel results, reused IDs, heredocs and failed pushes.
- **B. Nested calls.** Read Pi's recorded nested calls for Codemode. Respect each child's outcome, missing arguments and incomplete traces. Keep Fabric traces working. Expose concise actions and searchable paths without attributing a script's shared output to an individual file.
- **C. Long sessions.** Stream JSONL for both recall consumers and compaction range lookup. Preserve global indices, lineage filters and excluded shell messages. Exercise split UTF-8 characters, malformed lines, missing files and a final line without a newline. Bound recall responses in UTF-8 bytes.
- **D. Controlled comparison.** Replay fixed synthetic cases against 33da263 and the candidate with an independent oracle. Record accuracy separately from resource use. Then compare matched real tasks with the same model, quant, engine, context and profile over multiple trials. Check branch persistence, retry rates, freshness, latency and budget pressure. Keep private sessions local.

Run the frozen install, typecheck, unit and regression suites and offline Pi host lifecycle before promotion. Offline validation does not establish real-model quality. Review extension-message recall and branch summaries separately because they affect which evidence enters the model context.

## Candidate d0411a6 — offline results

The targeted outcome and nested-call suites (`tests/failed-calls.test.ts` and `tests/e05-nested.test.ts`) passed 30 of 30 cases. The same inputs and assertions passed 2 of 30 against the 33da263 tree with only import paths redirected. These are selected regressions, so this ratio cannot estimate general model accuracy. The fork omits unconfirmed commits even if the command itself is visible. Shell parsing remains heuristic. A file's observed modification time is still independent evidence of a change, regardless of which process changed it.

### Synthetic JSONL replay

Run `node scripts/e05-replay.mjs ../baseline .` with the first checkout at 33da263 and the second at the candidate. Install both frozen locks first. The script creates and removes a synthetic file with 16,384 user entries (34,870,430 bytes). It checks the expected global indices and search marker, alternates checkout order and starts a fresh process for each sample. No session data or model calls are needed.

Median of five measurements per operation in Linux with Node 24.24.0, using explicit all-session scope. Elapsed time covers the recall call. Peak RSS covers the entire worker including the runtime. Timing varied across trials.

| Operation | Baseline ms | E05 ms | Baseline peak MiB | E05 peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Browse latest 25 | 463 | 73 | 184 | 97 |
| Expand entry 8192 | 216 | 70 | 173 | 98 |
| Search for one term | 273 | 273 | 221 | 196 |

Streaming removes the whole-file string allocation. Memory still depends on the largest record, the active branch ID set and the requested results. Full-text ranking retains the in-scope corpus. The 50 KiB cap applies to returned text, not working memory. An individual expanded record can exceed that cap. These numbers measure synthetic recall in isolation. Real mixed sessions, model quality, cache effects and inference latency need a separate matched trial.

### Provenance

The commit parser, heredoc detection, nested-call projection, chunked reader design and selected tests are adapted from the pinned upstream above. The fork uses its own normalization, E04 file events, Fabric projection, active-lineage checks and split UTF-8 decoder. Existing checkpoint and semantic settings require no migration.
