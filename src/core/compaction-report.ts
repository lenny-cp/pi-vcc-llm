import {
  PROVIDER_ERROR_ALLOWLIST,
  SEMANTIC_FINISH_REASONS,
  type ProviderErrorCode,
  type SemanticFinishReason,
} from "../semantic/client";

/** Versioned, passive projection of the compaction prepared by VCC.
 * A report is an outcome of the hook, not proof Pi persisted a checkpoint.
 * Readers must use the containing session compaction entry for that evidence.
 */
export type TriggerHint = "explicit-vcc" | "codex-output-limit" | "codex-context-overflow"
  | "vcc-request-pending" | "unspecified";

// ---------------------------------------------------------------------------
// E03-C: semanticAttempts — additive, independently versioned extension of
// report v1 (docs/lim-evaluation-contract.md). Null is unknown, never zero.
// ---------------------------------------------------------------------------

export type SemanticAttemptOutcomeV1 = "candidate-valid" | "candidate-rejected" | "request-failed";
export type SemanticCandidateDispositionV1 =
  | "accepted-for-commit"
  | "rejected"
  | "no-candidate"
  | "persistence-failed";

export interface SemanticAttemptUsageV1 {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

/** One actually dispatched HTTP attempt (C2). All fields required; nullable
 * fields use null for unknown. No raw content, URLs, prompts or provider text. */
export interface SemanticAttemptV1 {
  ordinal: number;
  durationMs: number | null;
  outcome: SemanticAttemptOutcomeV1;
  failureCode: string | null;
  httpStatus: number | null;
  providerErrorCode: ProviderErrorCode | null;
  finishReason: SemanticFinishReason | null;
  schemaRepair: boolean | null;
  usage: SemanticAttemptUsageV1;
}

export interface SemanticAttemptsV1 {
  schemaVersion: 1;
  /** Actual HTTP dispatch attempts observed locally, 0..2 — not planned retries. */
  requestCount: number;
  /** Ordered, length === requestCount, ordinals contiguous from 1. */
  attempts: SemanticAttemptV1[];
  /** Hook outcome only; a persisted checkpoint needs the containing entry. */
  candidateDisposition: SemanticCandidateDispositionV1;
  /** True only when every dispatched request carries all three usage counts. */
  usageComplete: boolean;
}

// Contract allowlists. Producer-side sanitization maps anything unknown to
// null; the strict reader below rejects it as malformed instead.
const ATTEMPT_FAILURE_CODES: ReadonlySet<string> = new Set([
  "aborted", "timeout", "network", "http", "empty-response", "response-too-large",
  "truncated", "invalid-json", "schema-validation", "empty-candidate", "internal",
]);
const ATTEMPT_OUTCOMES: ReadonlySet<string> = new Set([
  "candidate-valid", "candidate-rejected", "request-failed",
]);
const DISPOSITIONS: ReadonlySet<string> = new Set([
  "accepted-for-commit", "rejected", "no-candidate", "persistence-failed",
]);
const PROVIDER_ERROR_CODES: ReadonlySet<string> = new Set(PROVIDER_ERROR_ALLOWLIST);
const FINISH_REASONS: ReadonlySet<string> = new Set(SEMANTIC_FINISH_REASONS);

const optionalCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

const sanitizeUsage = (value: unknown): SemanticAttemptUsageV1 => {
  const usage = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return {
    promptTokens: optionalCount(usage.promptTokens),
    completionTokens: optionalCount(usage.completionTokens),
    totalTokens: optionalCount(usage.totalTokens),
  };
};

/** Producer-side sanitization (C3): copies only allowlisted values, maps
 * unknown codes to null and invalid numbers to null. Never copies raw text. */
export const sanitizeSemanticAttempt = (value: unknown): SemanticAttemptV1 | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const attempt = value as Record<string, unknown>;
  const ordinal = optionalCount(attempt.ordinal);
  if (ordinal === null || ordinal < 1 || ordinal > 2) return null;
  const outcome = typeof attempt.outcome === "string" && ATTEMPT_OUTCOMES.has(attempt.outcome)
    ? attempt.outcome as SemanticAttemptOutcomeV1
    : null;
  if (!outcome) return null;
  const httpStatus = optionalCount(attempt.httpStatus);
  return {
    ordinal,
    durationMs: optionalCount(attempt.durationMs),
    outcome,
    failureCode: typeof attempt.failureCode === "string" && ATTEMPT_FAILURE_CODES.has(attempt.failureCode)
      ? attempt.failureCode
      : null,
    httpStatus: httpStatus !== null && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null,
    providerErrorCode: typeof attempt.providerErrorCode === "string"
      && PROVIDER_ERROR_CODES.has(attempt.providerErrorCode)
      ? attempt.providerErrorCode as ProviderErrorCode
      : null,
    finishReason: typeof attempt.finishReason === "string" && FINISH_REASONS.has(attempt.finishReason)
      ? attempt.finishReason as SemanticFinishReason
      : null,
    schemaRepair: typeof attempt.schemaRepair === "boolean" ? attempt.schemaRepair : null,
    usage: sanitizeUsage(attempt.usage),
  };
};

/** Assemble the extension from observed attempts. usageComplete is computed
 * from the records, never assumed (vacuously true for zero requests). */
export const buildSemanticAttempts = (
  attempts: readonly unknown[],
  candidateDisposition: SemanticCandidateDispositionV1,
): SemanticAttemptsV1 | null => {
  if (!DISPOSITIONS.has(candidateDisposition)) return null;
  if (attempts.length > 2) return null;
  const sanitized: SemanticAttemptV1[] = [];
  for (let index = 0; index < attempts.length; index++) {
    const attempt = sanitizeSemanticAttempt(attempts[index]);
    // Ordinals must be contiguous from 1 and match the observed position.
    if (!attempt || attempt.ordinal !== index + 1) return null;
    sanitized.push(attempt);
  }
  return {
    schemaVersion: 1,
    requestCount: sanitized.length,
    attempts: sanitized,
    candidateDisposition,
    usageComplete: sanitized.every((attempt) =>
      attempt.usage.promptTokens !== null
      && attempt.usage.completionTokens !== null
      && attempt.usage.totalTokens !== null),
  };
};

export type SemanticAttemptsReadStatus = "missing" | "unknown-version" | "malformed" | "valid";

/** Strict consumer-side reader (C3): distinguishes missing, unknown version,
 * malformed and valid, per the contract. Unknown string codes or structural
 * inconsistencies are malformed, not silently repaired. */
export const readSemanticAttempts = (
  value: unknown,
): { status: SemanticAttemptsReadStatus; value?: SemanticAttemptsV1 } => {
  if (value === undefined || value === null) return { status: "missing" };
  if (typeof value !== "object" || Array.isArray(value)) return { status: "malformed" };
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    return { status: typeof record.schemaVersion === "number" ? "unknown-version" : "malformed" };
  }
  const { requestCount, attempts, candidateDisposition, usageComplete } = record;
  if (typeof requestCount !== "number" || !Number.isSafeInteger(requestCount)
      || requestCount < 0 || requestCount > 2) return { status: "malformed" };
  if (!Array.isArray(attempts) || attempts.length !== requestCount) return { status: "malformed" };
  if (typeof candidateDisposition !== "string" || !DISPOSITIONS.has(candidateDisposition)) {
    return { status: "malformed" };
  }
  if (typeof usageComplete !== "boolean") return { status: "malformed" };
  const parsed: SemanticAttemptV1[] = [];
  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    if (typeof attempt !== "object" || attempt === null || Array.isArray(attempt)) {
      return { status: "malformed" };
    }
    const entry = attempt as Record<string, unknown>;
    if (entry.ordinal !== index + 1) return { status: "malformed" };
    if ("durationMs" in entry) {
      const duration = entry.durationMs;
      if (duration !== null && optionalCount(duration) === null) return { status: "malformed" };
    } else return { status: "malformed" };
    if (typeof entry.outcome !== "string" || !ATTEMPT_OUTCOMES.has(entry.outcome)) {
      return { status: "malformed" };
    }
    if (!("failureCode" in entry)
        || !(entry.failureCode === null
          || (typeof entry.failureCode === "string" && ATTEMPT_FAILURE_CODES.has(entry.failureCode)))) {
      return { status: "malformed" };
    }
    if (!("httpStatus" in entry)
        || !(entry.httpStatus === null
          || (optionalCount(entry.httpStatus) !== null
            && (entry.httpStatus as number) >= 100 && (entry.httpStatus as number) <= 599))) {
      return { status: "malformed" };
    }
    if (!("providerErrorCode" in entry)
        || !(entry.providerErrorCode === null
          || (typeof entry.providerErrorCode === "string"
            && PROVIDER_ERROR_CODES.has(entry.providerErrorCode)))) {
      return { status: "malformed" };
    }
    if (!("finishReason" in entry)
        || !(entry.finishReason === null
          || (typeof entry.finishReason === "string" && FINISH_REASONS.has(entry.finishReason)))) {
      return { status: "malformed" };
    }
    if (!("schemaRepair" in entry)
        || !(entry.schemaRepair === null || typeof entry.schemaRepair === "boolean")) {
      return { status: "malformed" };
    }
    const usage = entry.usage;
    if (typeof usage !== "object" || usage === null || Array.isArray(usage)) {
      return { status: "malformed" };
    }
    const usageRecord = usage as Record<string, unknown>;
    for (const key of ["promptTokens", "completionTokens", "totalTokens"]) {
      if (!(key in usageRecord)) return { status: "malformed" };
      const count = usageRecord[key];
      if (count !== null && optionalCount(count) === null) return { status: "malformed" };
    }
    parsed.push(attempt as unknown as SemanticAttemptV1);
  }
  const expectedUsageComplete = parsed.every((attempt) =>
    attempt.usage.promptTokens !== null
    && attempt.usage.completionTokens !== null
    && attempt.usage.totalTokens !== null);
  if (usageComplete !== expectedUsageComplete) return { status: "malformed" };
  return {
    status: "valid",
    value: {
      schemaVersion: 1,
      requestCount,
      attempts: parsed,
      candidateDisposition: candidateDisposition as SemanticCandidateDispositionV1,
      usageComplete,
    },
  };
};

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
    /** Zero only for a proven pre-request exit; otherwise not instrumented.
     * The legacy count stays 0|null; the exact observed dispatch count is in
     * semanticAttempts.requestCount (C1: no backfilled or inferred counts). */
    httpRequests: 0 | null;
  };
  /** E03-C attempt telemetry; absent for deterministic/disabled operations
   * and for legacy reports. Independently versioned; unknown extensions never
   * invalidate an otherwise valid report. */
  semanticAttempts?: SemanticAttemptsV1;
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
  semanticAttempts?: SemanticAttemptsV1 | null;
}): CompactionReportV1 => {
  const tokensBefore = count(input.tokensBefore);
  const retainedTokensEstimate = count(input.retainedTokensEstimate);
  const status = input.semantic?.status ?? "disabled";
  const failureCode = status === "failed" ? input.semantic?.failureCode ?? null : null;
  // Only a contract-valid extension is emitted; invalid producer input is
  // dropped rather than persisted, so readers never see a malformed record.
  const attemptsRead = readSemanticAttempts(input.semanticAttempts);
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
    ...(attemptsRead.status === "valid" && attemptsRead.value
      ? { semanticAttempts: attemptsRead.value }
      : {}),
  };
};
