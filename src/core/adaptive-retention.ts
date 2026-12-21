import type { ContextBudgetPlan } from "./context-budget";

type Observation = {
  type?: string;
  details?: unknown;
  message?: {
    role?: string; model?: string; provider?: string; stopReason?: string;
    usage?: { input?: number; cacheRead?: number; cacheWrite?: number };
  };
};

// Use the first assistant after the most recent VCC checkpoint. Later turns
// can have a warm prefix unrelated to the cost of the cut.
function cacheShare(branch: Observation[], model?: { id?: string; provider?: string }): number | null {
  const cut = branch.findLastIndex(e => e.type === "compaction");
  const details = branch[cut]?.details;
  if (!details || typeof details !== "object" || !("compactor" in details) ||
    details.compactor !== "pi-vcc" || !model?.id || !model.provider) return null;
  const msg = branch.find((e, i) => i > cut && e.type === "message" && e.message?.role === "assistant")?.message;
  if (!msg || msg.model !== model.id || msg.provider !== model.provider ||
    msg.stopReason === "error" || msg.stopReason === "aborted") return null;
  const { input, cacheRead, cacheWrite = 0 } = msg.usage ?? {};
  if (input === undefined || cacheRead === undefined ||
    ![input, cacheRead, cacheWrite].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const total = input + cacheRead + cacheWrite;
  return total > 0 ? Math.floor(100 * cacheRead / total) : null;
}

export function planRetention(
  budget: ContextBudgetPlan, maxKeptTokens: number, branch: Observation[],
  model?: { id?: string; provider?: string },
) {
  const share = cacheShare(branch, model);
  const target = budget.recommendedKeepRecentTokens;
  const usable = target !== null && target > 0 && maxKeptTokens > 0 && !budget.issues.includes("invalid-threshold");
  const bounded = usable ? Math.min(target, maxKeptTokens) : null;
  // Reduce the soft target only. Never force a split through a tool cycle
  // or replace the existing oversized-turn guard with a smaller hard cap.
  const cold = share !== null && share < 25;
  return {
    schemaVersion: 1 as const,
    policy: bounded === null ? "legacy" : cold ? "cold-prefix" : "budget",
    cacheReadPercent: share,
    targetTokens: bounded === null ? null : cold ? Math.max(1, Math.floor(bounded * 0.75)) : bounded,
  };
}
