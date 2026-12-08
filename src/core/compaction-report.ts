/** Versioned, passive projection of the compaction prepared by VCC.
 * A report is an outcome of the hook, not proof Pi persisted a checkpoint.
 * Readers must use the containing session compaction entry for that evidence.
 */
export type TriggerHint = "explicit-vcc" | "codex-output-limit" | "codex-context-overflow"
  | "vcc-request-pending" | "unspecified";

export type SemanticOutcome = {
  /** "empty" is a legacy outcome retained for historical report readers;
   * since E03-A the hook rejects empty candidates as failed/empty-candidate. */
  status: "success" | "empty" | "failed";
  durationMs: number;
  failureCode?: string;
  schemaIssue?: string;
};

export interface CompactionReportV1 {
  schemaVersion: 1;
  stage: "prepared";
  compactor: "pi-vcc";
  mode: "deterministic" | "hybrid";
  triggerHint: TriggerHint;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  tokensBefore: number | null;
  tokensBeforeSource: "pi-preparation" | "unavailable";
  /** No post-compaction tokenizer or engine observation was performed. */
  tokensAfter: null;
  sourceMessageCount: number | null;
  retainedMessageCount: number | null;
  retainedTokensEstimate: number | null;
  retainedTokensSource: "vcc-chars-estimate" | "unavailable";
  /** UTF-16 code units, not tokens or UTF-8 bytes. */
  summaryChars: number | null;
  cut: {
    policy: "legacy";
    maxKeptTokens: number | null;
    requestedKeepRecentTokens: number | null;
    compactAll: boolean;
  };
  semantic: {
    status: "disabled" | "success" | "empty" | "failed";
    memory: "none" | "fresh" | "stale";
    durationMs: number | null;
    failureCode: string | null;
    schemaRepair: boolean | null;
    /** Zero only for a proven pre-request exit; otherwise not instrumented. */
    httpRequests: 0 | null;
  };
}

const count = (value: unknown, min = 0): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : null;

export const buildCompactionReport = (input: {
  triggerHint: TriggerHint;
  contextWindow: unknown;
  maxOutputTokens: unknown;
  tokensBefore: unknown;
  sourceMessageCount: unknown;
  retainedMessageCount: unknown;
  retainedTokensEstimate: unknown;
  summaryChars: unknown;
  maxKeptTokens: unknown;
  requestedKeepRecentTokens: unknown;
  compactAll: boolean;
  semantic?: SemanticOutcome;
  staleMemory?: boolean;
}): CompactionReportV1 => {
  const tokensBefore = count(input.tokensBefore);
  const retainedTokensEstimate = count(input.retainedTokensEstimate);
  const status = input.semantic?.status ?? "disabled";
  const failureCode = status === "failed" ? input.semantic?.failureCode ?? null : null;
  return {
    schemaVersion: 1,
    stage: "prepared",
    compactor: "pi-vcc",
    mode: input.semantic ? "hybrid" : "deterministic",
    triggerHint: input.triggerHint,
    contextWindow: count(input.contextWindow, 1),
    maxOutputTokens: count(input.maxOutputTokens, 1),
    tokensBefore,
    tokensBeforeSource: tokensBefore === null ? "unavailable" : "pi-preparation",
    tokensAfter: null,
    sourceMessageCount: count(input.sourceMessageCount),
    retainedMessageCount: count(input.retainedMessageCount),
    retainedTokensEstimate,
    retainedTokensSource: retainedTokensEstimate === null ? "unavailable" : "vcc-chars-estimate",
    summaryChars: count(input.summaryChars),
    cut: {
      policy: "legacy",
      maxKeptTokens: count(input.maxKeptTokens),
      requestedKeepRecentTokens: count(input.requestedKeepRecentTokens),
      compactAll: input.compactAll,
    },
    semantic: {
      status,
      memory: status === "success" ? "fresh"
        : status === "failed" && input.staleMemory ? "stale" : "none",
      durationMs: count(input.semantic?.durationMs),
      failureCode,
      // A failure can occur before or after decoding/repair; do not infer repair.
      schemaRepair: status === "success" || status === "empty" ? Boolean(input.semantic?.schemaIssue) : null,
      httpRequests: status === "disabled" || failureCode === "endpoint-policy"
        || failureCode === "insufficient-context" ? 0 : null,
    },
  };
};
