import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  CODEX_CONTEXT_OVERFLOW_COMPACT_INSTRUCTION,
  CODEX_OUTPUT_LIMIT_COMPACT_INSTRUCTION,
  clearCodexContextOverflowPending,
  isCodexContextOverflowError,
  isCodexOutputLimitError,
  markCodexContextOverflowPending,
} from "../core/codex-output-limit";
import { loadSettings, getModelThreshold, isPiCoreCompactionEnabled, resolveTriggerTokens } from "../core/settings";

type ProactiveContext = {
  model?: any;
  getContextUsage?: () => any;
  compact?: (options?: { customInstructions?: string; onComplete?: () => void; onError?: (error: Error) => void }) => void;
  ui?: any;
  sessionManager?: { getCwd?: () => string };
};

const formatTokens = (n: number): string => {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
};

// The cooldown is only a minimum interval, not a bound on the duration of a
// compaction. Hold a separate request lease until Pi completes or rejects it.
let lastCompactTime = 0;
const COOLDOWN_MS = 3000;
let sequence = 0;
let pendingRequest: number | undefined;

const setCooldown = () => { lastCompactTime = Date.now(); };
const isCoolingDown = () => Date.now() - lastCompactTime < COOLDOWN_MS;

/** Check whether a proactive request has not yet settled. */
export const isProactiveTriggerActive = () => pendingRequest !== undefined;

/** Reset state without reusing request IDs: delayed callbacks may still arrive. */
export const resetProactiveState = () => {
  lastCompactTime = 0;
  pendingRequest = undefined;
  clearCodexContextOverflowPending();
};

const requestCompaction = (ctx: ProactiveContext, message: string, instruction?: string): void => {
  if (pendingRequest !== undefined || isCoolingDown() || typeof ctx.compact !== "function") return;
  const request = ++sequence;
  pendingRequest = request;
  setCooldown();

  const settle = () => {
    // An old callback after session reload must not release a newer request.
    if (pendingRequest !== request) return;
    pendingRequest = undefined;
    setCooldown();
    clearCodexContextOverflowPending();
  };

  try {
    ctx.ui?.notify?.(message, "info");
  } catch {}

  try {
    ctx.compact({
      ...(instruction ? { customInstructions: instruction } : {}),
      onComplete: settle,
      onError: settle,
    });
  } catch {
    // Some hosts reject synchronously (e.g. a stale extension context).
    // Do not leak an outstanding lease or create an immediate retry loop.
    settle();
  }
};

/** Check the configured threshold; invalid/unavailable usage never triggers. */
const checkAndTrigger = (ctx: ProactiveContext, source: string) => {
  const settings = loadSettings();
  const threshold = getModelThreshold(settings, ctx.model);
  if (!threshold) return;

  const contextWindow = ctx.model?.contextWindow ?? 0;
  const effectiveThreshold = resolveTriggerTokens(threshold, contextWindow);
  if (effectiveThreshold == null) return;

  const usage = ctx.getContextUsage?.();
  const tokens = usage?.tokens;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return;
  if (tokens <= effectiveThreshold) return;

  const pct = Math.round((tokens / contextWindow) * 100);
  requestCompaction(ctx,
    `pi-vcc: [${source}] Context at ${pct}% exceeds threshold (${formatTokens(effectiveThreshold)} tok). Compacting...`);
};

/** Force compaction for Codex responses that report an output limit as an error. */
const triggerCodexOutputLimitCompaction = (ctx: ProactiveContext) => {
  requestCompaction(ctx, "pi-vcc: Codex reached its maximum output token limit. Compacting...",
    CODEX_OUTPUT_LIMIT_COMPACT_INSTRUCTION);
};

/** Force compaction when Codex omits the model identity from an overflow error. */
const triggerCodexContextOverflowCompaction = (ctx: ProactiveContext) => {
  requestCompaction(ctx, "pi-vcc: Codex input exceeded the context window. Compacting...",
    CODEX_CONTEXT_OVERFLOW_COMPACT_INSTRUCTION);
};

const hasCurrentModelIdentity = (message: unknown, model: any): boolean => {
  if (!message || typeof message !== "object" || !model) return false;
  const candidate = message as { model?: unknown; provider?: unknown };
  return candidate.model === model.id && candidate.provider === model.provider;
};

const lastAssistantMessage = (event: unknown): unknown => {
  const messages = (event as any)?.messages;
  if (!Array.isArray(messages)) return undefined;

  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") return messages[i];
  }
  return undefined;
};

/**
 * Registers proactive configured compaction thresholds.
 *
 * Three triggers:
 *
 * 1. `agent_end` — after each agent run completes, check if context
 *    exceeds the active configured threshold. If that threshold is lower
 *    than pi-core's global threshold (meaning this config wants to compact
 *    earlier), pi-core won't trigger compaction — so we do.
 *
 * 2. `model_select` — when switching models, the new model may have a
 *    different threshold. Check immediately in case current context exceeds
 *    the new threshold.
 *
 * 3. `session_compact` — cooldown tracking and recovery bookkeeping.
 *    A proactive request is protected until Pi settles its callbacks, even
 *    if a semantic pass takes much longer than the cooldown.
 *
 * The before-compact hook reads isProactiveTriggerActive for continuation
 * bookkeeping. No manual or core-owned compaction is cancelled here.
 * This lease coordinates VCC's own requests, not Pi's internal scheduler.
 */
export const registerProactiveThresholdHook = (pi: ExtensionAPI) => {
  // Codex reports output-limit responses as errors instead of the standard
  // "length" stop reason. Those errors have no usable context usage, so
  // pi-core cannot discover the need to compact from its normal checks.
  // Context-window errors are tracked separately because pi-core already
  // recognizes and compacts those.
  pi.on("agent_end", (event, ctx) => {
    const lastMessage = lastAssistantMessage(event);
    if (isCodexOutputLimitError(lastMessage)) {
      triggerCodexOutputLimitCompaction(ctx);
      return;
    }
    if (isCodexContextOverflowError(lastMessage)) {
      markCodexContextOverflowPending();
      // pi-core's overflow compaction only fires when compaction is enabled AND
      // the assistant message carries the current model identity. If either
      // is missing pi-core bails (or its LLM compaction would re-overflow), so
      // pi-vcc must drive the recovery compaction itself via ctx.compact(),
      // whose manual path skips the `enabled` gate and uses pi-vcc's static
      // summary. When pi-core will handle it, defer to avoid a racing second
      // compaction that would abort pi-core's own retry.
      const piCoreWillHandle =
        hasCurrentModelIdentity(lastMessage, ctx.model) &&
        isPiCoreCompactionEnabled(ctx.sessionManager?.getCwd?.());
      if (!piCoreWillHandle) {
        triggerCodexContextOverflowCompaction(ctx);
      }
      return;
    }
    checkAndTrigger(ctx, "auto");
  });

  // Proactive compaction on model switch
  pi.on("model_select", (_event, ctx) => {
    checkAndTrigger(ctx, "model-switch");
  });

  // Keep the request lease until its own callback settles it. A core/manual
  // session_compact event is not proof that this proactive request completed.
  pi.on("session_compact", () => {
    setCooldown();
    clearCodexContextOverflowPending();
  });

  pi.on("session_start", resetProactiveState);
  pi.on("session_shutdown", resetProactiveState);
};
