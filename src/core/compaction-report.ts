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
  reasoningTokens?: number;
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
  const reasoningTokens = optionalCount(usage.reasoningTokens);
  return {
    ...(reasoningTokens !== null ? { reasoningTokens } : {}),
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

// R09: the retry-eligibility rule mirrors the producer-side B3 set. It is
// duplicated here (rather than imported from semantic/memory) to keep the
// report module dependency-free; both sides must stay in sync.
const RETRYABLE_FAILURE_CODES: ReadonlySet<string> = new Set([
  "invalid-json", "schema-validation", "empty-response", "empty-candidate",
]);
const isRetryEligible = (attempt: SemanticAttemptV1): boolean => {
  if (attempt.outcome === "candidate-valid") return false;
  const code = attempt.failureCode;
  if (code === null) return false;
  return RETRYABLE_FAILURE_CODES.has(code)
    || (code === "http" && attempt.httpStatus === 502
      && attempt.providerErrorCode === "structured_output_failed");
};

/** Strict consumer-side reader (C3, R09): distinguishes missing, unknown
 * version, malformed and valid, per the contract. Validation has two layers:
 *
 * 1. EXTENSION-ONLY (this function): structure, allowlists, contiguity and
 *    the internal consistency rules of the extension itself — schemaVersion
 *    semantics (missing extension property -> "missing"; explicit null ->
 *    "malformed"; positive integer != 1 -> "unknown-version"; any other
 *    schemaVersion value -> "malformed"), outcome/failureCode pairing, and
 *    cross-ATTEMPT rules: a non-retryable failure may not be followed by
 *    another attempt; accepted-for-commit / persistence-failed require a
 *    final candidate-valid attempt.
 * 2. CROSS-FIELD against the CONTAINING report (validateSemanticAttemptsIn
 *    Report): the hook-level invariants that only the containing report can
 *    decide (e.g. accepted-for-commit implies semantic.status "success").
 *
 * Unknown string codes or structural inconsistencies are malformed, not
 * silently repaired. */
export const readSemanticAttempts = (
  value: unknown,
): { status: SemanticAttemptsReadStatus; value?: SemanticAttemptsV1 } => {
  if (value === undefined) return { status: "missing" };
  // R09: an explicitly null extension is malformed, not missing.
  if (value === null) return { status: "malformed" };
  if (typeof value !== "object" || Array.isArray(value)) return { status: "malformed" };
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    // R09: a positive-integer unsupported version is unknown-version; an
    // invalid type, zero, a negative or a fractional value is malformed.
    const version = record.schemaVersion;
    return typeof version === "number" && Number.isSafeInteger(version) && version > 0
      ? { status: "unknown-version" }
      : { status: "malformed" };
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
    if ("reasoningTokens" in usageRecord && optionalCount(usageRecord.reasoningTokens) === null) {
      return { status: "malformed" };
    }
    parsed.push(attempt as unknown as SemanticAttemptV1);
  }
  const expectedUsageComplete = parsed.every((attempt) =>
    attempt.usage.promptTokens !== null
    && attempt.usage.completionTokens !== null
    && attempt.usage.totalTokens !== null);
  if (usageComplete !== expectedUsageComplete) return { status: "malformed" };
  // R09 cross-attempt rules (extension-internal consistency):
  // - candidate-valid never carries a failure code;
  // - a failed/rejected attempt always carries a failure code;
  // - a non-retryable failure may not be followed by another attempt
  //   (the producer never dispatches one, so such a record is malformed);
  // - accepted-for-commit / persistence-failed require a final
  //   candidate-valid attempt.
  for (let index = 0; index < parsed.length; index++) {
    const attempt = parsed[index];
    const last = index === parsed.length - 1;
    if (attempt.outcome === "candidate-valid") {
      if (attempt.failureCode !== null) return { status: "malformed" };
      if (!last) return { status: "malformed" };
    } else if (attempt.failureCode === null) {
      return { status: "malformed" };
    }
    if (!last && !isRetryEligible(attempt)) return { status: "malformed" };
  }
  if ((candidateDisposition === "accepted-for-commit"
      || candidateDisposition === "persistence-failed")
      && !(parsed.length > 0 && parsed[parsed.length - 1].outcome === "candidate-valid")) {
    return { status: "malformed" };
  }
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

/** R09 layer 2: cross-field validation against the CONTAINING report. These
 * are hook-level invariants that only the containing report can decide, so
 * they are deliberately NOT part of the extension-only reader above (an
 * unknown or malformed extension never invalidates an otherwise valid
 * report). Returns:
 *  - "not-applicable": no extension present, or it does not read as valid,
 *    or the disposition carries no report-level implication;
 *  - "consistent": the report agrees with the disposition invariants
 *    (accepted-for-commit => semantic.status "success";
 *     persistence-failed => semantic.status "failed");
 *  - "contradictory": the containing report disagrees. */
export const validateSemanticAttemptsInReport = (
  report: unknown,
): "consistent" | "contradictory" | "not-applicable" => {
  if (typeof report !== "object" || report === null) return "not-applicable";
  const record = report as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, "semanticAttempts")) return "not-applicable";
  const read = readSemanticAttempts(record.semanticAttempts);
  if (read.status !== "valid" || !read.value) return "not-applicable";
  const semantic = record.semantic;
  const status = typeof semantic === "object" && semantic !== null
    ? (semantic as Record<string, unknown>).status
    : undefined;
  switch (read.value.candidateDisposition) {
    case "accepted-for-commit":
      return status === "success" ? "consistent" : "contradictory";
    case "persistence-failed":
      return status === "failed" ? "consistent" : "contradictory";
    default:
      return "not-applicable";
  }
};

export type SemanticOutcome = {
  /** "empty" is a legacy outcome retained for historical report readers;
   * since E03-A the hook rejects empty candidates as failed/empty-candidate. */
  status: "success" | "empty" | "failed";
  durationMs: number;
  failureCode?: string;
  schemaIssue?: string;
};

// ---------------------------------------------------------------------------
// E03-D: report.summaryBudget — independent optional extension of report v1
// (docs/lim-evaluation-contract.md, "Bounded summary extension (E03-D)").
// Null is unknown, never zero. Counts are UTF-16 code units, not tokens.
// ---------------------------------------------------------------------------

export type SummaryBudgetPolicy = "bounded-chars" | "legacy";
export type SummaryBudgetStatus = "within-budget" | "infeasible" | "not-applied";
export type SummaryBudgetUnit = "utf16-code-units";

export interface SummaryBudgetV1 {
  schemaVersion: 1;
  policy: SummaryBudgetPolicy;
  status: SummaryBudgetStatus;
  unit: SummaryBudgetUnit;
  /** Positive integer or null (policy not applied / legacy report). */
  maxChars: number | null;
  semanticMaxChars: number | null;
  semanticChars: number;
  deterministicChars: number;
  separatorChars: number;
  totalChars: number;
  /** Whole dropped historical records, or null when the policy did not run. */
  droppedHistoricalUnits: number | null;
}

const SUMMARY_BUDGET_POLICIES: ReadonlySet<string> = new Set(["bounded-chars", "legacy"]);
const SUMMARY_BUDGET_STATUSES: ReadonlySet<string> = new Set(["within-budget", "infeasible", "not-applied"]);

/** Strict consumer-side reader for the summaryBudget extension, mirroring
 * readSemanticAttempts: missing, unknown-version, malformed or valid. Unknown
 * codes and structural inconsistencies are malformed, never silently
 * repaired. The extension-internal identity totalChars === semanticChars +
 * deterministicChars + separatorChars is enforced here; equality with the
 * containing report's summaryChars is a producer invariant checked at emit
 * time in buildCompactionReport (same final string). Per R13, the reader
 * also enforces budget-status consistency: "within-budget" may never
 * contradict the measured lengths (totalChars above maxChars or semanticChars
 * above semanticMaxChars is malformed). "infeasible" explicitly permits
 * exceeding the configured maxima (contract), so it is not length-checked.
 * Unknown stays distinct from zero: a missing extension reads as "missing",
 * never as zeros, and reports without the extension remain valid. */
export type SummaryBudgetReadStatus = "missing" | "unknown-version" | "malformed" | "valid";

export const readSummaryBudget = (
  value: unknown,
): { status: SummaryBudgetReadStatus; value?: SummaryBudgetV1 } => {
  if (value === undefined) return { status: "missing" };
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { status: "malformed" };
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    const version = record.schemaVersion;
    return typeof version === "number" && Number.isSafeInteger(version) && version > 0
      ? { status: "unknown-version" }
      : { status: "malformed" };
  }
  if (typeof record.policy !== "string" || !SUMMARY_BUDGET_POLICIES.has(record.policy)) {
    return { status: "malformed" };
  }
  if (typeof record.status !== "string" || !SUMMARY_BUDGET_STATUSES.has(record.status)) {
    return { status: "malformed" };
  }
  if (record.unit !== "utf16-code-units") return { status: "malformed" };
  const positiveOrNull = (key: "maxChars" | "semanticMaxChars"): number | null | undefined => {
    const v = record[key];
    if (v === null) return null;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) return undefined;
    return v;
  };
  const maxChars = positiveOrNull("maxChars");
  const semanticMaxChars = positiveOrNull("semanticMaxChars");
  if (maxChars === undefined || semanticMaxChars === undefined) return { status: "malformed" };
  if (maxChars !== null && semanticMaxChars !== null && semanticMaxChars > maxChars) {
    return { status: "malformed" };
  }
  const nonNegative = (key: "semanticChars" | "deterministicChars" | "separatorChars" | "totalChars"): number | null => {
    const v = record[key];
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  };
  const semanticChars = nonNegative("semanticChars");
  const deterministicChars = nonNegative("deterministicChars");
  const separatorChars = nonNegative("separatorChars");
  const totalChars = nonNegative("totalChars");
  if (semanticChars === null || deterministicChars === null || separatorChars === null || totalChars === null) {
    return { status: "malformed" };
  }
  const dropped = record.droppedHistoricalUnits;
  const droppedOk = dropped === null
    || (typeof dropped === "number" && Number.isSafeInteger(dropped) && dropped >= 0);
  if (!droppedOk) return { status: "malformed" };
  // Extension-internal consistency: the components sum to the total.
  if (totalChars !== semanticChars + deterministicChars + separatorChars) return { status: "malformed" };
  // R13 status integrity: a within-budget claim must not contradict the
  // measured lengths. Null limits are unknown, never zero, and are skipped;
  // infeasible reports may legitimately exceed the maxima (contract).
  if (record.status === "within-budget") {
    if (maxChars !== null && totalChars > maxChars) return { status: "malformed" };
    if (semanticMaxChars !== null && semanticChars > semanticMaxChars) return { status: "malformed" };
  }
  return {
    status: "valid",
    value: {
      schemaVersion: 1,
      policy: record.policy as SummaryBudgetPolicy,
      status: record.status as SummaryBudgetStatus,
      unit: "utf16-code-units",
      maxChars,
      semanticMaxChars,
      semanticChars,
      deterministicChars,
      separatorChars,
      totalChars,
      droppedHistoricalUnits: dropped as number | null,
    },
  };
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
  /** E03-D bounded-summary metadata; independent optional extension. Absent
   * when the summary budget policy did not run (legacy/default behavior);
   * readers may then infer the split from marker/separator and label that
   * inference. Independently versioned; never invalidates the report. */
  summaryBudget?: SummaryBudgetV1;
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
  summaryBudget?: SummaryBudgetV1 | null;
}): CompactionReportV1 => {
  const tokensBefore = count(input.tokensBefore);
  const retainedTokensEstimate = count(input.retainedTokensEstimate);
  const status = input.semantic?.status ?? "disabled";
  const failureCode = status === "failed" ? input.semantic?.failureCode ?? null : null;
  // Only a contract-valid extension is emitted; invalid producer input is
  // dropped rather than persisted, so readers never see a malformed record.
  const attemptsRead = readSemanticAttempts(input.semanticAttempts);
  // The summaryBudget producer invariant: totalChars is measured from the
  // same final string as summaryChars, so the two must agree; a mismatch
  // drops the extension rather than persisting a contradictory report.
  const summaryCharsValue = count(input.summaryChars);
  const budgetRead = readSummaryBudget(input.summaryBudget);
  const budgetValue = budgetRead.status === "valid" && budgetRead.value
    && budgetRead.value.totalChars === summaryCharsValue
    ? budgetRead.value
    : null;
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
    ...(budgetValue ? { summaryBudget: budgetValue } : {}),
  };
};
