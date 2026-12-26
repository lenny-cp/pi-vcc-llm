import { readSemanticAttempts } from "./compaction-report";
import type { SemanticCompactionSettings } from "./settings";
import type { PiVccCompactionDetails } from "../details";

export const BUDGET_RESET = "pi-vcc-budget-reset";
export interface BudgetHost {
  provider?: string;
  maxTokens?: number;
  contextWindow?: number;
}
export interface AdaptiveBudgetConfig {
  enabled: true;
  maxOutputTokens: number;
  maxTimeoutMs: number;
}
export interface BudgetDecision {
  schemaVersion: 1;
  provider: string;
  timeoutMs: number;
  outputLimit: number;
  timeoutLimitMs: number;
  reason: "initial" | "truncated" | "timeout" | "pressure" | "spare" | "hold";
  observations: number;
}

const positive = (n: unknown, limit = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= limit;

export function readAdaptiveBudget(value: unknown): AdaptiveBudgetConfig | undefined {
  const v = value as Partial<AdaptiveBudgetConfig> | null;
  if (v?.enabled !== true || !positive(v.maxOutputTokens, 32768) || !positive(v.maxTimeoutMs, 1800000)) return;
  return { enabled: true, maxOutputTokens: v.maxOutputTokens, maxTimeoutMs: v.maxTimeoutMs };
}

type Mode = "full" | "delta";
type Observation = {
  output: number;
  timeout: number;
  promptTokens: number | null;
} & (
  | { signal: "fresh"; tokens: number; duration: number }
  | { signal: "truncated"; duration?: number }
  | { signal: "timeout" | "hold" }
);

function observe(details: PiVccCompactionDetails): Observation | undefined {
  const plan = details.updatePlan;
  const budget = plan?.adaptiveBudget;
  const report = details.report;
  const semantic = report?.semantic;
  const pass = details.semanticCompaction;
  if (plan?.schemaVersion !== 1 || budget?.schemaVersion !== 1 ||
      !positive(budget.outputLimit, 32768) || !positive(plan.outputTokens, budget.outputLimit) ||
      !positive(budget.timeoutLimitMs, 1800000) || !positive(budget.timeoutMs, budget.timeoutLimitMs) ||
      report?.schemaVersion !== 1 || !semantic || !pass || semantic.status !== pass.status ||
      (pass.failureCode ?? null) !== semantic.failureCode) return;

  const attempts = readSemanticAttempts(report.semanticAttempts).value;
  const last = attempts?.attempts.at(-1);
  if (!attempts || !last) return;
  const limits = { output: plan.outputTokens, timeout: budget.timeoutMs, promptTokens: last.usage.promptTokens };
  const duration = positive(semantic.durationMs) ? semantic.durationMs : undefined;
  if (semantic.status === "failed" && attempts.candidateDisposition === "rejected" &&
      last.failureCode === semantic.failureCode) {
    if (last.failureCode === "timeout") return { ...limits, signal: "timeout" };
    if (last.failureCode === "truncated" && last.finishReason === "length") {
      return { ...limits, signal: "truncated", duration };
    }
  }
  // A retry shares its deadline with the first attempt. Its total elapsed
  // time and output counts are not samples of a clean single request.
  if (semantic.status === "success" && semantic.memory === "fresh" &&
      attempts.candidateDisposition === "accepted-for-commit" && attempts.requestCount === 1 &&
      last.finishReason === "stop" && positive(last.usage.completionTokens, plan.outputTokens) && duration) {
    return { ...limits, signal: "fresh", tokens: last.usage.completionTokens, duration };
  }
  return { ...limits, signal: "hold" };
}

type Entry = { type?: string; customType?: string; data?: { provider?: string; model?: string }; details?: PiVccCompactionDetails };

// Only persisted cuts on this ancestry count. Never transfer an observation
// across providers, model IDs, generation modes or a branch-local reset.
function history(branch: unknown[], provider: string, model: string, mode: Mode) {
  const samples: Observation[] = [];
  for (let i = branch.length - 1; i >= 0 && samples.length < 3; i--) {
    const entry = branch[i] as Entry | null;
    if (entry?.type === "custom" && entry.customType === BUDGET_RESET &&
        entry.data?.provider === provider && entry.data.model === model) break;
    const d = entry?.details;
    if (entry?.type !== "compaction" || d?.compactor !== "pi-vcc" || d.semanticCompaction?.model !== model ||
        d.updatePlan?.mode !== mode || d.updatePlan.adaptiveBudget?.provider !== provider) continue;
    const observation = observe(d);
    if (!observation) break;
    samples.push(observation);
  }
  return samples;
}

export function planSemanticBudget(settings: SemanticCompactionSettings, branch: unknown[],
  host: BudgetHost | undefined, model: string | undefined, mode: Mode, initial: number):
  { outputTokens: number; adaptiveBudget: BudgetDecision } | undefined {
  const config = readAdaptiveBudget(settings.adaptiveBudget);
  const provider = host?.provider;
  if (!settings.enabled || !settings.lifecycle || !settings.incremental || !config || !provider || !model ||
      !positive(host.maxTokens) || !positive(host.contextWindow) || host.contextWindow <= 4096) return;
  const profiles = settings.modelBudgets;
  const pinned = profiles && Object.hasOwn(profiles, model) ? profiles[model] : undefined;
  if (pinned && ["maxOutputTokens", "timeoutMs", "recoveryOutputTokens", "recoveryTimeoutMs"]
    .some(key => Object.hasOwn(pinned, key))) return;

  const timeoutLimitMs = config.maxTimeoutMs;
  const samples = history(branch, provider, model, mode);
  const prior = samples[0];
  // The next prompt is unknown. Use the last observed prompt to restrict
  // growth, not as a tokenizer or a reason to shrink on a single sample.
  const room = host.contextWindow - 4096;
  const growthLimit = Math.max(prior?.output ?? initial, room - (prior?.promptTokens ?? 0));
  const outputLimit = Math.min(config.maxOutputTokens, host.maxTokens, room, growthLimit);
  const clampOutput = (n: number) => Math.min(outputLimit, Math.max(initial, Math.ceil(n)));
  const clampTime = (n: number) => Math.min(timeoutLimitMs, Math.max(settings.timeoutMs, Math.ceil(n)));
  let outputTokens = clampOutput(prior?.output ?? initial);
  let timeoutMs = clampTime(prior?.timeout ?? settings.timeoutMs);
  let reason: BudgetDecision["reason"] = prior ? "hold" : "initial";

  if (prior?.signal === "truncated") {
    reason = "truncated";
    outputTokens = clampOutput(prior.output * 2);
    // Estimate from measured time at the old limit, with 25% slack.
    if (prior.duration) timeoutMs = clampTime(Math.max(timeoutMs,
      prior.duration * (outputTokens / prior.output) * 1.25));
  } else if (prior?.signal === "timeout") {
    reason = "timeout";
    timeoutMs = clampTime(prior.timeout * 2);
  } else if (prior?.signal === "fresh") {
    const spare = samples.length === 3 && samples.every(s => s.signal === "fresh" &&
      s.output === prior.output && s.timeout === prior.timeout &&
      s.tokens <= s.output * 0.6 && s.duration <= s.timeout * 0.6);
    if (spare) {
      outputTokens = clampOutput(prior.output * 0.75);
      timeoutMs = clampTime(prior.timeout * 0.75);
      if (outputTokens < prior.output || timeoutMs < prior.timeout) reason = "spare";
    } else {
      if (prior.tokens >= prior.output * 0.9) outputTokens = clampOutput(prior.output * 1.25);
      if (prior.duration >= prior.timeout * 0.9) timeoutMs = clampTime(prior.timeout * 1.25);
      if (outputTokens > prior.output || timeoutMs > prior.timeout) reason = "pressure";
    }
  }
  return { outputTokens, adaptiveBudget: { schemaVersion: 1, provider, timeoutMs, outputLimit,
    timeoutLimitMs, reason, observations: samples.length } };
}
