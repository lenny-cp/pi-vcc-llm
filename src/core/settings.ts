import { readAdaptiveBudget, type AdaptiveBudgetConfig } from "./semantic-budget";
import { mkdirSync } from "fs";
import { atomicWriteFile, readJsonConfig, updateJsonConfig } from "./config-file";
import { dirname, join } from "path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { resolveConfiguredThreshold } from "./context-budget";

const settingsPath = (): string =>
  process.env.PI_VCC_CONFIG_PATH ?? join(getAgentDir(), "pi-vcc-config.json");
/** Backwards-compat export. Resolves at access time, not import time. */
const SETTINGS_PATH = settingsPath();

/** Per-model or global compaction threshold. */
export interface ModelThreshold {
  /**
   * Tokens to reserve for LLM response. Overrides pi-core's
   * compaction.reserveTokens for matching models.
   *
   * This controls *when* compaction triggers:
   *   contextTokens > contextWindow - reserveTokens
   *
   * A higher value compacts earlier (more conservative); a lower value
   * lets context grow larger before compacting.
   *
   * Takes precedence over compactAtTokens and compactPercent when multiple are set.
   */
  reserveTokens?: number;
  /**
   * Absolute context token count where compaction triggers.
   *
   * This controls *when* compaction triggers:
   *   contextTokens > compactAtTokens
   *
   * Useful when you want the same trigger point across models with
   * different context windows. Ignored when reserveTokens is also set;
   * takes precedence over compactPercent.
   */
  compactAtTokens?: number;
  /**
   * Compaction trigger as a percentage of context window (1–99).
   * Compaction fires when: contextTokens > contextWindow × compactPercent / 100
   *
   * E.g. compactPercent: 65 means "compact when context is 65% full",
   * equivalent to reserveTokens = 35% of contextWindow.
   *
   * Ignored when reserveTokens or compactAtTokens is also set.
   */
  compactPercent?: number;
  /**
   * Recent tokens to keep (not summarized) when pi-core handles compaction.
   *
   * Only affects pi-core's default compaction (when overrideDefaultCompaction
   * is false). Pi-vcc's own buildOwnCut uses task-boundary heuristics instead
   * of token budgets, so this value is advisory/forward-compat for now.
   */
  keepRecentTokens?: number;
}

export interface PiVccSettings {
  /**
   * When true, pi-vcc handles ALL compactions:
   *   - /compact (no args)
   *   - /compact <text>
   *   - auto threshold / overflow
   *   - /pi-vcc (always handled regardless)
   *
   * When false, pi-vcc only handles /pi-vcc; everything else
   * falls back to pi core's default LLM-based compaction.
   */
  overrideDefaultCompaction: boolean;
  /** Write a debug snapshot alongside the active config on each compaction. */
  debug: boolean;
  /**
   * Per-model compaction thresholds. Keys are matched against
   * "provider/modelId" (e.g., "neuralwatt/zai-org/GLM-5.1-FP8") or
   * just "modelId" (e.g., "GLM-5.1-FP8").
   *
   * When a model matches, its reserveTokens/compactAtTokens/compactPercent
   * overrides pi-core's global compaction.reserveTokens for the *when to
   * compact* decision. This lets different models compact at different
   * context fill levels or absolute token counts.
   */
  modelThresholds?: Record<string, ModelThreshold>;
  /**
   * Global threshold applied to all models not matched by modelThresholds.
   * Uses reserveTokens, compactAtTokens, or compactPercent. If omitted,
   * pi-core's global compaction settings apply (no override).
   */
  globalThreshold?: ModelThreshold;
  /**
   * @deprecated Use globalThreshold instead.
   */
  defaultThreshold?: ModelThreshold;
  /**
   * Optional interpretative memory pass that runs after the deterministic
   * pi-vcc compiler. Disabled by default and always fails open to VCC-only.
   */
  semanticCompaction?: SemanticCompactionSettings;
  /** E04-E. Adapt the soft tail target without changing the trigger. */
  adaptiveRetention?: boolean;
  fileIndex?: boolean;
  /**
   * E03-D: opt-in character budget for the final compaction summary.
   * Disabled by default; when disabled the composed summary and the report
   * are byte-for-byte the pre-D outputs. Units are JavaScript UTF-16 code
   * units, not tokens.
   */
  summaryBudget?: SummaryBudgetSettings;
}

export interface SummaryBudgetSettings {
  enabled: boolean;
  /** Positive finite integer limit for the whole final summary, markers and
   * separators included. UTF-16 code units. */
  maxChars: number;
  /** Positive finite integer limit for the semantic section alone; never
   * exceeds maxChars. UTF-16 code units. */
  semanticMaxChars: number;
}

export interface SemanticCompactionSettings {
  /** Exact model IDs. Unspecified IDs inherit the global budget. */
  modelBudgets?: Record<string, SemanticBudget>;
  adaptiveBudget?: AdaptiveBudgetConfig;
  enabled: boolean;
  endpoint: string;
  /** @deprecated The compaction hook uses pi's active model ID. */
  model?: string;
  apiKey: string;
  timeoutMs: number;
  maxInputChars: number;
  maxOutputTokens: number;
  temperature: number;
  /** Ask compatible local chat templates to skip hidden reasoning for this structured task. */
  disableThinking: boolean;
  /** Experimental E04 lifecycle and checkpoint source index. */
  lifecycle?: boolean;
  incremental?: boolean;
  includeToolMetadata: boolean;
  /**
   * Character budget for the session's assistant thinking blocks in the
   * semantic input. 0 (default) sends no thinking. Filled after all other
   * entries, newest first; redacted blocks are always skipped.
   */
  maxThinkingChars: number;
  /**
   * Character budget for clipped excerpts of successful tool results (file
   * contents, command output), the source for findings. 0 (default) sends
   * none. Filled last, output leaving the context with this compaction first.
   */
  maxToolOutputChars: number;
  /**
   * E03-B2: total structured-output attempts per semantic operation.
   * Integer 1 (default) or 2; any other value normalizes to 1. With 2, at
   * most one additional attempt may follow an eligible retryable failure,
   * sharing the same absolute timeout deadline and parent abort signal.
   */
  maxAttempts: number;
  failureMode: "vcc-only";
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LIM_PROVIDER = "local-inference-manager";
// The LIM provider is managed, not an arbitrary OpenAI-compatible provider.
// Match its actual host, transport, ports and base path, then construct the
// canonical destination. No credentials, query, fragment, aliases or suffixes.
const LIM_BASE_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]|host\.microsandbox\.internal):(808[012])\/v1\/?$/;

/**
 * For the managed LIM provider, route only to a recognized local engine.
 * An invalid managed route returns undefined: the hook must skip the network
 * request and keep deterministic VCC (and any stale semantic memory).
 * Legacy non-LIM providers retain their existing loopback/fallback behavior.
 * This resolves a destination, not engine readiness or model residency.
 */
export const resolveSemanticEndpoint = (
  settings: SemanticCompactionSettings,
  model: { id?: unknown; provider?: unknown; api?: unknown; baseUrl?: unknown } | undefined,
): string | undefined => {
  if (model?.provider === LIM_PROVIDER) {
    if (model.api !== "openai-completions" || typeof model.baseUrl !== "string" ||
        typeof model.id !== "string" || !model.id.trim() || model.id !== model.id.trim()) return undefined;
    const match = LIM_BASE_URL.exec(model.baseUrl);
    // JS's $ can also match before a final newline; require the entire string.
    if (!match || match[0] !== model.baseUrl) return undefined;
    return "http://" + match[1] + ":" + match[2] + "/v1/chat/completions";
  }
  if (model?.api !== "openai-completions" || typeof model.baseUrl !== "string") return settings.endpoint;
  try {
    if (!LOOPBACK_HOSTS.has(new URL(model.baseUrl).hostname)) return settings.endpoint;
  } catch {
    return settings.endpoint;
  }
  return `${model.baseUrl.replace(/\/+$/, "")}/chat/completions`;
};

const DEFAULT_SEMANTIC_COMPACTION_SETTINGS: SemanticCompactionSettings = {
  enabled: false,
  endpoint: "http://127.0.0.1:8080/v1/chat/completions",
  apiKey: "",
  timeoutMs: 30000,
  maxInputChars: 80000,
  maxOutputTokens: 2000,
  temperature: 0.1,
  disableThinking: true,
  includeToolMetadata: true,
  maxThinkingChars: 0,
  maxToolOutputChars: 0,
  maxAttempts: 1,
  failureMode: "vcc-only",
};

const DEFAULT_SUMMARY_BUDGET_SETTINGS: SummaryBudgetSettings = {
  enabled: false,
  maxChars: 20000,
  semanticMaxChars: 6000,
};

type LoadedPiVccSettings = Omit<PiVccSettings, "semanticCompaction" | "summaryBudget"> & {
  semanticCompaction: SemanticCompactionSettings;
  summaryBudget: SummaryBudgetSettings;
};

const DEFAULT_SETTINGS: LoadedPiVccSettings = {
  overrideDefaultCompaction: true,
  debug: false,
  semanticCompaction: DEFAULT_SEMANTIC_COMPACTION_SETTINGS,
  summaryBudget: DEFAULT_SUMMARY_BUDGET_SETTINGS,
};

const finiteNumber = (
  value: unknown,
  fallback: number,
  options: { min: number; max: number; integer?: boolean },
): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < options.min || value > options.max) return fallback;
  return options.integer ? Math.round(value) : value;
};

const normalizeSemanticCompactionSettings = (
  value: unknown,
): SemanticCompactionSettings => {
  const candidate = value && typeof value === "object"
    ? value as Partial<SemanticCompactionSettings>
    : {};
  const defaults = DEFAULT_SEMANTIC_COMPACTION_SETTINGS;
  const adaptiveBudget = readAdaptiveBudget(candidate.adaptiveBudget);
  return {
    enabled: candidate.enabled === true,
    endpoint: typeof candidate.endpoint === "string" && candidate.endpoint.trim()
      ? candidate.endpoint.trim()
      : defaults.endpoint,
    model: typeof candidate.model === "string" && candidate.model.trim()
      ? candidate.model.trim()
      : undefined,
    apiKey: typeof candidate.apiKey === "string" ? candidate.apiKey : defaults.apiKey,
    ...(candidate.modelBudgets && typeof candidate.modelBudgets === "object" && !Array.isArray(candidate.modelBudgets)
      ? { modelBudgets: candidate.modelBudgets } : {}),
    timeoutMs: finiteNumber(candidate.timeoutMs, defaults.timeoutMs, {
      min: 1,
      max: 1800000,
      integer: true,
    }),
    maxInputChars: finiteNumber(candidate.maxInputChars, defaults.maxInputChars, {
      min: 1000,
      max: 1000000,
      integer: true,
    }),
    maxOutputTokens: finiteNumber(candidate.maxOutputTokens, defaults.maxOutputTokens, {
      min: 1,
      max: 32768,
      integer: true,
    }),
    temperature: finiteNumber(candidate.temperature, defaults.temperature, {
      min: 0,
      max: 2,
    }),
    disableThinking: candidate.disableThinking !== false,
    ...(adaptiveBudget ? { adaptiveBudget } : {}),
    ...(candidate.lifecycle === true ? { lifecycle: true } : {}),
    ...(candidate.lifecycle === true && candidate.incremental === true ? { incremental: true } : {}),
    includeToolMetadata: candidate.includeToolMetadata !== false,
    maxThinkingChars: finiteNumber(candidate.maxThinkingChars, defaults.maxThinkingChars, {
      min: 0,
      max: 1000000,
      integer: true,
    }),
    maxToolOutputChars: finiteNumber(candidate.maxToolOutputChars, defaults.maxToolOutputChars, {
      min: 0,
      max: 1000000,
      integer: true,
    }),
    // E03-B2: only the exact integers 1 and 2 are valid; everything else,
    // including 1.5, 0, 3 or strings, falls back to the single-attempt default.
    maxAttempts: candidate.maxAttempts === 2 ? 2 : 1,
    failureMode: "vcc-only",
  };
};

/** E03-D1: positive finite integer limits; invalid values fall back to the
 * defaults. The contract invariant semanticMaxChars <= maxChars is enforced
 * by clamping, deterministically. */
const normalizeSummaryBudgetSettings = (
  value: unknown,
): SummaryBudgetSettings => {
  const candidate = value && typeof value === "object"
    ? value as Partial<SummaryBudgetSettings>
    : {};
  const defaults = DEFAULT_SUMMARY_BUDGET_SETTINGS;
  const maxChars = finiteNumber(candidate.maxChars, defaults.maxChars, {
    min: 1,
    max: 1000000000,
    integer: true,
  });
  const semanticMaxChars = Math.min(
    finiteNumber(candidate.semanticMaxChars, defaults.semanticMaxChars, {
      min: 1,
      max: 1000000000,
      integer: true,
    }),
    maxChars,
  );
  return { enabled: candidate.enabled === true, maxChars, semanticMaxChars };
};

/**
 * Resolve the effective ModelThreshold for a given model.
 *
 * Lookup order:
 *  1. Exact match on "provider/modelId" key
 *  2. Exact match on "modelId" key
 *  3. globalThreshold from settings
 *  4. undefined (no override — pi-core's global settings apply)
 */
export function getModelThreshold(
  settings: PiVccSettings,
  model: { id: string; provider?: string } | undefined,
): ModelThreshold | undefined {
  if (!model) return settings.globalThreshold ?? settings.defaultThreshold;

  const providerModelId = model.provider ? `${model.provider}/${model.id}` : undefined;

  // Exact match on provider/modelId
  if (providerModelId && settings.modelThresholds?.[providerModelId]) {
    return settings.modelThresholds[providerModelId];
  }

  // Exact match on just modelId
  if (settings.modelThresholds?.[model.id]) {
    return settings.modelThresholds[model.id];
  }

  return settings.globalThreshold ?? settings.defaultThreshold;
}

/**
 * Resolve the effective reserveTokens for a threshold, handling both
 * absolute (reserveTokens) and percentage (compactPercent) modes.
 *
 * Returns the number of tokens to reserve, or undefined if the
 * threshold is not usable (no reserveTokens, no compactPercent,
 * or compactPercent out of range).
 */
export function resolveReserveTokens(
  threshold: ModelThreshold,
  contextWindow: number,
): number | undefined {
  if (threshold.reserveTokens != null) {
    // Keep the legacy ability to read an absolute reserve without a known window.
    const value = threshold.reserveTokens;
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  }
  if (threshold.compactPercent == null) return undefined;
  return resolveConfiguredThreshold({ compactPercent: threshold.compactPercent }, contextWindow).reserveTokens ?? undefined;
}

/**
 * Resolve the configured proactive trigger. Invalid thresholds never trigger
 * a compaction; an invalid higher-priority field is not silently overridden.
 */
export function resolveTriggerTokens(
  threshold: ModelThreshold,
  contextWindow: number,
): number | undefined {
  return resolveConfiguredThreshold(threshold, contextWindow).triggerTokens ?? undefined;
}

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    return readJsonConfig(path) ?? null;
  } catch {
    return null;
  }
};

const readPiCoreCompactionEnabled = (path: string): boolean | undefined => {
  const parsed = readJson(path);
  if (!parsed) return undefined;
  const enabled = (parsed as { compaction?: { enabled?: unknown } }).compaction?.enabled;
  return typeof enabled === "boolean" ? enabled : undefined;
};

/**
 * Read pi-core's effective `compaction.enabled` setting.
 *
 * pi-core's `_checkCompaction` bails immediately when this is false, so neither
 * overflow nor threshold auto-compaction fires. When that happens pi-vcc must
 * drive compaction itself via `ctx.compact()` (the manual path skips the
 * `enabled` gate). Mirrors pi-core's merge: project (`<cwd>/<CONFIG_DIR_NAME>/
 * settings.json`) overrides global (`<agentDir>/settings.json`); defaults true.
 */
export function isPiCoreCompactionEnabled(projectCwd?: string): boolean {
  const globalEnabled = readPiCoreCompactionEnabled(join(getAgentDir(), "settings.json"));
  if (projectCwd) {
    const projectEnabled = readPiCoreCompactionEnabled(join(projectCwd, CONFIG_DIR_NAME, "settings.json"));
    if (typeof projectEnabled === "boolean") return projectEnabled;
  }
  if (typeof globalEnabled === "boolean") return globalEnabled;
  return true;
}

export function loadSettings(): LoadedPiVccSettings {
  const parsed = readJson(settingsPath());
  if (!parsed) {
    return {
      ...DEFAULT_SETTINGS,
      semanticCompaction: { ...DEFAULT_SEMANTIC_COMPACTION_SETTINGS },
    };
  }
  const loaded: LoadedPiVccSettings = {
    ...DEFAULT_SETTINGS,
    ...(parsed as Partial<PiVccSettings>),
    semanticCompaction: normalizeSemanticCompactionSettings(
      (parsed as Partial<PiVccSettings>).semanticCompaction,
    ),
    summaryBudget: normalizeSummaryBudgetSettings(
      (parsed as Partial<PiVccSettings>).summaryBudget,
    ),
  };
  // Backward compat: defaultThreshold → globalThreshold
  if (!loaded.globalThreshold && (parsed as any).defaultThreshold) {
    loaded.globalThreshold = (parsed as any).defaultThreshold;
  }
  return loaded;
}

/**
 * Ensure the pi-vcc config file (default ~/.pi/agent/pi-vcc-config.json) exists with default keys.
 * - File missing → create with full default block.
 * - Invalid JSON or non-object → no-op (don't clobber user file).
 * - Valid object → fill in missing default keys, preserve existing values.
 */
export function scaffoldSettings(): void {
  try {
    updateJsonConfig(settingsPath(), (parsed) => {
      if (parsed === undefined) return { ...DEFAULT_SETTINGS };

      let changed = false;
      const next = { ...parsed };
      for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!(key in next)) {
          next[key] = value;
          changed = true;
        } else if (
          typeof next[key] !== typeof value ||
          next[key] === null || Array.isArray(next[key])
        ) {
          return undefined; // don't rewrite invalid settings
        }
      }
      return changed ? next : undefined;
    });
  } catch {
    // best-effort; never crash extension load
  }
}

/** Debug snapshots are disposable and last-writer-wins, not shared config. */
export function writeDebugSnapshot(data: Record<string, unknown>): void {
  try {
    const path = `${settingsPath()}.debug.json`;
    mkdirSync(dirname(path), { recursive: true });
    atomicWriteFile(path, JSON.stringify(data, null, 2), 0o600);
  } catch {
    // best-effort; never interrupt compaction
  }
}

interface SemanticBudget {
  /** Template-specific effort when disableThinking is requested. */
  reasoningEffort?: "low" | "medium" | "high" | "xhigh";
  maxOutputTokens?: number;
  timeoutMs?: number;
  recoveryOutputTokens?: number;
  recoveryTimeoutMs?: number;
}

// Recovery applies to the next cut, never a second request beyond the current deadline.
export function resolveSemanticBudget(base: SemanticCompactionSettings, id: string | undefined,
  maxTokens: number, branch: unknown[]): SemanticCompactionSettings {
  if (!id) return base;
  const custom = base.modelBudgets;
  const budget = custom && Object.hasOwn(custom, id) ? custom[id] : undefined;
  if (!budget || typeof budget !== "object") return base;
  const valid = (value: number | undefined, fallback: number, limit: number) =>
    value && Number.isSafeInteger(value) && value > 0 && value <= limit ? value : fallback;
  let output = valid(budget.maxOutputTokens, base.maxOutputTokens, 32768);
  let timeoutMs = valid(budget.timeoutMs, base.timeoutMs, 1800000);
  const last = branch.findLast((e: any) => e?.type === "compaction") as {
    details?: { compactor?: string; semanticCompaction?: { model?: string; status?: string; failureCode?: string };
      updatePlan?: { outputTokens?: number } }
  } | undefined;
  const prior = last?.details?.semanticCompaction;
  if (last?.details?.compactor === "pi-vcc" && prior?.model === id && prior.status === "failed" &&
      prior.failureCode === "truncated" && (last.details.updatePlan?.outputTokens ?? 0) >= output) {
    output = Math.max(output, valid(budget.recoveryOutputTokens, output, 32768));
    timeoutMs = Math.max(timeoutMs, valid(budget.recoveryTimeoutMs, timeoutMs, 1800000));
  }
  return { ...base, timeoutMs, maxOutputTokens: maxTokens > 0 ? Math.min(output, maxTokens) : output };
}
