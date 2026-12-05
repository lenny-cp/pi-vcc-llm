import { describe, test, expect } from "bun:test";
import { buildCompactionReport, type TriggerHint } from "../src/core/compaction-report";

const input = {
  triggerHint: "explicit-vcc" as TriggerHint,
  contextWindow: 65536, maxOutputTokens: 24576,
  tokensBefore: 40558, sourceMessageCount: 8,
  retainedMessageCount: 3, retainedTokensEstimate: 14000, summaryChars: 4000,
  maxKeptTokens: 27853, requestedKeepRecentTokens: 12288, compactAll: false,
};

describe("prepared compaction report", () => {
  test("actual cut inputs are distinct from the advisory plan and measurements", () => {
    const report = buildCompactionReport(input);
    expect(report).toMatchObject({
      schemaVersion: 1, stage: "prepared", compactor: "pi-vcc", mode: "deterministic",
      tokensBefore: 40558, tokensBeforeSource: "pi-preparation", tokensAfter: null,
      retainedTokensEstimate: 14000, retainedTokensSource: "vcc-chars-estimate",
      cut: { policy: "legacy", maxKeptTokens: 27853, requestedKeepRecentTokens: 12288, compactAll: false },
      semantic: { status: "disabled", memory: "none", httpRequests: 0 },
    });
    expect("compressionRatio" in report).toBe(false);
  });
  test("zero and unavailable counts are not conflated", () => {
    const report = buildCompactionReport({ ...input, tokensBefore: NaN, contextWindow: undefined,
      retainedMessageCount: 0, retainedTokensEstimate: 0, maxKeptTokens: Infinity, compactAll: true });
    expect(report).toMatchObject({ contextWindow: null, tokensBefore: null,
      tokensBeforeSource: "unavailable", retainedMessageCount: 0, retainedTokensEstimate: 0,
      cut: { maxKeptTokens: null, compactAll: true } });
  });
  test("hybrid outcomes do not pretend to count network requests", () => {
    const fresh = buildCompactionReport({ ...input,
      semantic: { status: "success", durationMs: 125, schemaIssue: "synthetic path: rule" } });
    expect(fresh.semantic).toMatchObject({ status: "success", memory: "fresh",
      schemaRepair: true, httpRequests: null, durationMs: 125 });
    expect(JSON.stringify(fresh)).not.toContain("synthetic path");
    const stale = buildCompactionReport({ ...input, staleMemory: true,
      semantic: { status: "failed", durationMs: 1000, failureCode: "truncated" } });
    expect(stale.semantic).toMatchObject({ status: "failed", memory: "stale",
      failureCode: "truncated", httpRequests: null, schemaRepair: null });
    expect(buildCompactionReport({ ...input, semantic: { status: "empty", durationMs: 1 } }).semantic.memory).toBe("none");
    expect(buildCompactionReport({ ...input, semantic: { status: "failed", durationMs: 1,
      failureCode: "insufficient-context" } }).semantic.httpRequests).toBe(0);
  });
});
