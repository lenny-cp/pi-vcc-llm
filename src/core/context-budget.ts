/** Pure budget planning. All model capacities are declared, not measured KV occupancy. */
type ThresholdInput = {
  reserveTokens?: unknown;
  compactAtTokens?: unknown;
  compactPercent?: unknown;
};

const count = (value: unknown, min = 0): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : null;

const supplied = (value: unknown): boolean => value !== undefined && value !== null;

export type ThresholdSource = "reserveTokens" | "compactAtTokens" | "compactPercent" | "none";
export interface ConfiguredThreshold {
  source: ThresholdSource;
  triggerTokens: number | null;
  reserveTokens: number | null;
  issue: "invalid-threshold" | "unknown-context" | null;
}

/** Preserve precedence, including invalid higher-priority values (no silent fallback). */
export function resolveConfiguredThreshold(
  threshold: ThresholdInput | undefined, contextWindow: unknown,
): ConfiguredThreshold {
  const window = count(contextWindow, 1);
  const source = supplied(threshold?.reserveTokens) ? "reserveTokens"
    : supplied(threshold?.compactAtTokens) ? "compactAtTokens"
    : supplied(threshold?.compactPercent) ? "compactPercent" : "none";
  if (source === "none") return { source, triggerTokens: null, reserveTokens: null, issue: null };
  const invalid = (): ConfiguredThreshold => ({
    source, triggerTokens: null, reserveTokens: null, issue: "invalid-threshold",
  });
  const unknown = (): ConfiguredThreshold => ({
    source, triggerTokens: null, reserveTokens: null, issue: "unknown-context",
  });
  let trigger: number;
  if (source === "reserveTokens") {
    const reserve = count(threshold?.reserveTokens, 1);
    if (reserve === null) return invalid();
    if (window === null) return unknown();
    trigger = window - reserve;
  } else if (source === "compactAtTokens") {
    const value = threshold?.compactAtTokens;
    // Preserve historical rounding of positive fractional absolute thresholds.
    if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return invalid();
    if (window === null) return unknown();
    trigger = Math.round(value);
  } else {
    const pct = threshold?.compactPercent;
    if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 1 || pct > 99) return invalid();
    if (window === null) return unknown();
    trigger = window - Math.round(window * (1 - pct / 100));
  }
  if (!Number.isSafeInteger(trigger) || trigger < 1 || trigger >= window) return invalid();
  return { source, triggerTokens: trigger, reserveTokens: window - trigger, issue: null };
}

export interface ContextBudgetInput {
  contextWindow: unknown;
  maxOutputTokens: unknown;
  threshold?: ThresholdInput;
  requestedKeepRecentTokens?: unknown;
  /** Combined estimate for summary, system prompt, tools, template, etc. */
  overheadTokensEstimate?: unknown;
  /** Explicit extra safety allowance, not included in the overhead. */
  safetyMarginTokens: unknown;
  semanticMaxOutputTokens?: unknown;
}

export type BudgetIssue =
  | "context-unknown-or-invalid"
  | "output-unknown-or-invalid"
  | "invalid-threshold"
  | "threshold-reserve-below-output-and-margin"
  | "margin-invalid"
  | "retention-target-invalid"
  | "overhead-unknown-or-invalid"
  | "no-input-capacity"
  | "no-retention-capacity"
  | "retention-target-above-cap"
  | "semantic-output-invalid"
  | "no-semantic-input-capacity";

export interface ContextBudgetPlan {
  schemaVersion: 1;
  mode: "advisory";
  contextWindow: number | null;
  maxOutputTokens: number | null;
  configuredThreshold: ConfiguredThreshold;
  safetyMarginTokens: number | null;
  recommendedReserveTokens: number | null;
  recommendedTriggerTokens: number | null;
  requestedKeepRecentTokens: number | null;
  overheadTokensEstimate: number | null;
  recommendedMaxKeptTokens: number | null;
  recommendedKeepRecentTokens: number | null;
  semanticMaxOutputTokens: number | null;
  /** Upper bound for all semantic request input, not a measured token count or a character limit. */
  semanticInputUpperBoundTokens: number | null;
  issues: BudgetIssue[];
}

/**
 * Compute a candidate plan without mutating settings, triggering compaction, or
 * making a model request. The trigger covers ALL input; overhead is subtracted
 * only when planning retained tail. A semantic request has its own budget.
 */
export function resolveContextBudget(input: ContextBudgetInput): ContextBudgetPlan {
  const contextWindow = count(input.contextWindow, 1);
  const maxOutputTokens = count(input.maxOutputTokens, 1);
  const safetyMarginTokens = count(input.safetyMarginTokens);
  const requestedKeepRecentTokens = count(input.requestedKeepRecentTokens);
  const overheadTokensEstimate = count(input.overheadTokensEstimate);
  const semanticMaxOutputTokens = count(input.semanticMaxOutputTokens, 1);
  const configuredThreshold = resolveConfiguredThreshold(input.threshold, contextWindow);
  const issues: BudgetIssue[] = [];
  if (contextWindow === null) issues.push("context-unknown-or-invalid");
  if (maxOutputTokens === null) issues.push("output-unknown-or-invalid");
  if (safetyMarginTokens === null) issues.push("margin-invalid");
  if (requestedKeepRecentTokens === null && supplied(input.requestedKeepRecentTokens)) issues.push("retention-target-invalid");
  if (overheadTokensEstimate === null) issues.push("overhead-unknown-or-invalid");
  if (configuredThreshold.issue === "invalid-threshold") issues.push("invalid-threshold");
  if (semanticMaxOutputTokens === null && supplied(input.semanticMaxOutputTokens)) issues.push("semantic-output-invalid");

  let recommendedReserveTokens: number | null = null;
  let recommendedTriggerTokens: number | null = null;
  let recommendedMaxKeptTokens: number | null = null;
  let recommendedKeepRecentTokens: number | null = null;
  let semanticInputUpperBoundTokens: number | null = null;
  if (contextWindow !== null && maxOutputTokens !== null && safetyMarginTokens !== null) {
    const minimumReserve = maxOutputTokens + safetyMarginTokens;
    if (configuredThreshold.reserveTokens !== null && configuredThreshold.reserveTokens < minimumReserve) {
      issues.push("threshold-reserve-below-output-and-margin");
    }
    const candidateReserve = Math.max(minimumReserve, configuredThreshold.reserveTokens ?? 0);
    if (candidateReserve >= contextWindow) {
      issues.push("no-input-capacity");
    } else {
      recommendedReserveTokens = candidateReserve;
      recommendedTriggerTokens = contextWindow - candidateReserve;
      if (overheadTokensEstimate !== null) {
        recommendedMaxKeptTokens = Math.max(0, recommendedTriggerTokens - overheadTokensEstimate);
        if (recommendedMaxKeptTokens === 0) issues.push("no-retention-capacity");
        if (requestedKeepRecentTokens !== null) {
          if (requestedKeepRecentTokens > recommendedMaxKeptTokens) issues.push("retention-target-above-cap");
          recommendedKeepRecentTokens = Math.min(requestedKeepRecentTokens, recommendedMaxKeptTokens);
        }
      }
    }
  }
  if (contextWindow !== null && safetyMarginTokens !== null && semanticMaxOutputTokens !== null) {
    semanticInputUpperBoundTokens = Math.max(0, contextWindow - semanticMaxOutputTokens - safetyMarginTokens);
    if (semanticInputUpperBoundTokens === 0) issues.push("no-semantic-input-capacity");
  }
  return {
    schemaVersion: 1, mode: "advisory", contextWindow, maxOutputTokens,
    configuredThreshold, safetyMarginTokens, recommendedReserveTokens,
    recommendedTriggerTokens, requestedKeepRecentTokens, overheadTokensEstimate,
    recommendedMaxKeptTokens, recommendedKeepRecentTokens, semanticMaxOutputTokens,
    semanticInputUpperBoundTokens, issues,
  };
}
