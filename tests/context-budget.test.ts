import { describe, expect, test } from "bun:test";
import { resolveContextBudget, resolveConfiguredThreshold } from "../src/core/context-budget";
import { resolveTriggerTokens, resolveReserveTokens } from "../src/core/settings";

const base = {
  contextWindow: 65536,
  maxOutputTokens: 24576,
  safetyMarginTokens: 4096,
  requestedKeepRecentTokens: 12288,
  overheadTokensEstimate: 13107,
};

describe("configured threshold validation", () => {
  test("valid precedence and exact boundary", () => {
    expect(resolveConfiguredThreshold({ reserveTokens: 28672, compactAtTokens: 1234 }, 65536))
      .toEqual({ source: "reserveTokens", triggerTokens: 36864, reserveTokens: 28672, issue: null });
    expect(resolveTriggerTokens({ compactPercent: 65 }, 128000)).toBe(83200);
    expect(resolveTriggerTokens({ compactAtTokens: 1500.4 }, 65536)).toBe(1500);
  });

  test("rejects malformed or out-of-window thresholds without fallback", () => {
    for (const value of [-1, 0, NaN, Infinity, 1.5, 65536, 65537, "4096", true]) {
      const threshold = { reserveTokens: value, compactAtTokens: 1234 };
      expect(resolveConfiguredThreshold(threshold, 65536).issue).toBe("invalid-threshold");
      expect(resolveTriggerTokens(threshold as any, 65536)).toBeUndefined();
    }
    for (const value of [0, -1, 65536, 65537, Infinity, NaN, "1"]) {
      expect(resolveConfiguredThreshold({ compactAtTokens: value }, 65536).triggerTokens).toBeNull();
    }
    for (const value of [0, 100, -1, NaN, Infinity, "65", true]) {
      expect(resolveConfiguredThreshold({ compactPercent: value }, 65536).triggerTokens).toBeNull();
    }
    for (const value of [0, NaN, Infinity, -1, 0.5, "65536"]) {
      expect(resolveConfiguredThreshold({ reserveTokens: 4096 }, value).issue).toBe("unknown-context");
    }
    expect(resolveReserveTokens({ reserveTokens: 32768 }, 0)).toBe(32768);
    expect(resolveReserveTokens({ reserveTokens: NaN }, 0)).toBeUndefined();
  });
});

describe("advisory context budget", () => {
  test("Qwen4 planned profile: output plus margin, overhead only for retained tail", () => {
    const plan = resolveContextBudget({ ...base, threshold: { reserveTokens: 28672 }, semanticMaxOutputTokens: 2000 });
    expect(plan).toMatchObject({
      schemaVersion: 1, mode: "advisory",
      recommendedReserveTokens: 28672, recommendedTriggerTokens: 36864,
      recommendedMaxKeptTokens: 23757, recommendedKeepRecentTokens: 12288,
      semanticInputUpperBoundTokens: 59440, issues: [],
    });
  });
  test("detects insufficient configured reserve without silently changing it", () => {
    const plan = resolveContextBudget({ ...base, threshold: { reserveTokens: 8192 } });
    expect(plan.configuredThreshold.triggerTokens).toBe(57344);
    expect(plan.recommendedTriggerTokens).toBe(36864);
    expect(plan.issues).toContain("threshold-reserve-below-output-and-margin");
  });
  test("respects earlier configured compaction and bounds retention", () => {
    const plan = resolveContextBudget({ ...base, threshold: { compactAtTokens: 20000 }, requestedKeepRecentTokens: 20000 });
    expect(plan.recommendedTriggerTokens).toBe(20000);
    expect(plan.recommendedMaxKeptTokens).toBe(6893);
    expect(plan.recommendedKeepRecentTokens).toBe(6893);
    expect(plan.issues).toContain("retention-target-above-cap");
  });
  test("known model profiles and model switch recalculate from declared window", () => {
    const old = resolveContextBudget({ ...base, maxOutputTokens: 8192 });
    const spark = resolveContextBudget({ ...base, contextWindow: 34816, maxOutputTokens: 8192, overheadTokensEstimate: 6963 });
    expect(old.recommendedTriggerTokens).toBe(53248);
    expect(spark.recommendedTriggerTokens).toBe(22528);
    expect(spark.recommendedMaxKeptTokens).toBe(15565);
  });
  test("does not invent capacity when inputs are missing or impossible", () => {
    expect(resolveContextBudget({ ...base, contextWindow: undefined }).recommendedTriggerTokens).toBeNull();
    expect(resolveContextBudget({ ...base, maxOutputTokens: NaN }).recommendedTriggerTokens).toBeNull();
    expect(resolveContextBudget({ ...base, overheadTokensEstimate: undefined }).recommendedMaxKeptTokens).toBeNull();
    expect(resolveContextBudget({ ...base, maxOutputTokens: 65536 }).issues).toContain("no-input-capacity");
    expect(resolveContextBudget({ ...base, maxOutputTokens: 65536 }).recommendedMaxKeptTokens).toBeNull();
    const noTail = resolveContextBudget({ ...base, overheadTokensEstimate: 65536 });
    expect(noTail.recommendedMaxKeptTokens).toBe(0);
    expect(noTail.issues).toContain("no-retention-capacity");
  });
  test("explicit zero retention and separate semantic allowance", () => {
    const plan = resolveContextBudget({ ...base, requestedKeepRecentTokens: 0, semanticMaxOutputTokens: 60000 });
    expect(plan.recommendedKeepRecentTokens).toBe(0);
    expect(plan.recommendedReserveTokens).toBe(28672);
    expect(plan.semanticInputUpperBoundTokens).toBe(1440);
  });
  test("invariants across plausible contexts and reserves", () => {
    for (const window of [8192, 34816, 65536, 98304, 131072, 272000]) {
      for (const output of [1024, 8192, 24576]) {
        const plan = resolveContextBudget({ ...base, contextWindow: window, maxOutputTokens: output });
        if (plan.recommendedTriggerTokens === null) continue;
        expect(plan.recommendedTriggerTokens + plan.recommendedReserveTokens!).toBe(window);
        expect(plan.recommendedReserveTokens!).toBeGreaterThanOrEqual(output + 4096);
        expect(plan.recommendedKeepRecentTokens!).toBeLessThanOrEqual(plan.recommendedMaxKeptTokens!);
        expect(plan.recommendedMaxKeptTokens!).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
