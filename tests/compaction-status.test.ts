import { expect, test } from "bun:test";
import { compactionNotice, sessionStatistics } from "../src/core/compaction-status";
import { registerPiVccCommand } from "../src/commands/pi-vcc";
import { SEMANTIC_MEMORY_CUSTOM_TYPE } from "../src/semantic/memory";
import { emptySemanticMemory } from "../src/semantic/schema";

const theme = { fg: (tone: string, value: string) => "[" + tone + "]" + value };
const settings = { enabled: true, lifecycle: true, incremental: true, maxOutputTokens: 2000, maxInputChars: 80000 } as any;
const attempt = (ordinal: number, tokens: number | null) => ({
  ordinal, outcome: tokens === null ? "request-failed" : "candidate-valid",
  durationMs: 200, failureCode: tokens === null ? "timeout" : null, httpStatus: tokens === null ? null : 200,
  providerErrorCode: null, finishReason: tokens === null ? null : "stop", schemaRepair: tokens === null ? null : false,
  usage: { promptTokens: 100, completionTokens: tokens, totalTokens: tokens === null ? null : tokens + 100 },
});
function cut(memory = "fresh", chars = 9300, retry = false): any {
  const ok = memory === "fresh";
  const status = ok ? "success" : "failed";
  const attempts = retry ? [
    { ...attempt(1, null), failureCode: "http", httpStatus: 502, providerErrorCode: "structured_output_failed" },
    attempt(2, 842),
  ] : [attempt(1, ok ? 842 : null)];
  return { type: "compaction", id: "c", parentId: "m", details: {
    compactor: "pi-vcc", preparationMs: 8400, updatePlan: { schemaVersion: 1, mode: "delta" },
    semanticCompaction: { status, model: "test" },
    fileIndex: { schemaVersion: 1, events: [{ path: "hidden" }] },
    report: { schemaVersion: 1, mode: "hybrid", sourceMessageCount: 65, retainedMessageCount: 27,
      retainedTokensEstimate: 19300, summaryChars: chars, semantic: { memory, status, failureCode: ok ? null : "timeout" },
      semanticAttempts: { schemaVersion: 1, requestCount: attempts.length, attempts,
        candidateDisposition: ok ? "accepted-for-commit" : "rejected", usageComplete: ok && !retry },
      summaryBudget: { schemaVersion: 1, policy: "bounded-chars", unit: "utf16-code-units",
        status: chars > 20000 ? "infeasible" : "within-budget", maxChars: 20000, semanticMaxChars: 6000,
        totalChars: chars, semanticChars: 0, separatorChars: 0, deterministicChars: chars, droppedHistoricalUnits: 0 },
    },
  } };
}

test("two lines, branch-local counts, distinct files and theme tones", () => {
  const branch = [cut(), cut(), cut(), { type: "compaction" }, cut()];
  const note = compactionNotice(branch, theme)!;
  expect(note.text.split("\n")).toHaveLength(2);
  expect(note.text).toContain("pi-vcc #4 │ 65 processed · 27 kept (~19.3k tok) · 8.4s");
  expect(note.text).toContain("[success]Δ fresh · 842 tok · summary 9.3k/20k chars");
  expect(note.text).toContain("8.4s · 1 file");
  expect(compactionNotice([cut("fresh", 18000)])?.tone).toBe("warning");
  expect(compactionNotice([cut("fresh", 20001)])?.tone).toBe("error");
  expect(compactionNotice([cut("none")])?.tone).toBe("error");
  const deterministic = cut();
  deterministic.details.report.semantic = { status: "disabled", memory: "none" };
  delete deterministic.details.report.semanticAttempts;
  delete deterministic.details.updatePlan;
  expect(compactionNotice([deterministic])?.tone).toBe("accent");
});
test("stale age, consecutive failures and adaptive flags", () => {
  const stale = cut("stale");
  stale.details.updatePlan.reducedInput = true;
  stale.details.retention = { policy: "cold-prefix" };
  const once = compactionNotice([cut(), stale])!;
  expect(once.tone).toBe("warning");
  expect(once.text).toContain("timeout stale (1 cut ago)");
  const twice = compactionNotice([cut(), stale, stale])!;
  expect(twice.tone).toBe("error");
  expect(twice.text).toContain("2 cuts ago");
  expect(twice.text).toContain("reduced input");
  expect(twice.text).toContain("cold-prefix");
  expect(twice.text).not.toContain("0 tok · summary");
});
test("partial retry usage and legacy time coverage remain visible", () => {
  const old = cut();
  delete old.details.preparationMs;
  delete old.details.report.semanticAttempts;
  const retry = cut("fresh", 9300, true);
  const note = compactionNotice([retry])!;
  expect(note.tone).toBe("warning");
  expect(note.text).toContain("retry 2/2 · 842+? tok");
  const result = sessionStatistics([old, retry], settings);
  expect(result).toContain("842 tok · 1 attempt unknown · 1 cut untracked");
  expect(result).toContain("8.4s (1/2 timed)");
  expect(result).not.toContain("hidden");
});
test("statistics use linked memory, support empty branches and distinguish next request usage", () => {
  const data = emptySemanticMemory();
  data.decisions = [{ id: "d", decision: "private", status: "active" }];
  const branch = [{ type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, id: "m", data }, cut(),
    { type: "message", message: { role: "assistant", usage: { input: 20, cacheRead: 120, cacheWrite: 5 } } }];
  branch[1].details.lifecycle = { schemaVersion: 1, constraints: [] };
  const output = sessionStatistics(branch, settings, "test");
  expect(output).toMatch(/Active decisions\s+1/);
  expect(output).toMatch(/Historical snapshots\s+1/);
  expect(output).toMatch(/Next planned update\s+Δ/);
  expect(output).toMatch(/Next request input\s+145 tok/);
  expect(output).not.toContain("private");
  expect(sessionStatistics([], settings)).toContain("No VCC compactions");
});
test("status command uses UI only and manual compaction has no duplicate completion callback", async () => {
  const commands = new Map<string, any>();
  registerPiVccCommand({ registerCommand: (key: string, cmd: any) => commands.set(key, cmd) } as any);
  const messages: string[] = [];
  const ctx = { sessionManager: { getBranch: () => [cut()] }, ui: { notify: (text: string) => messages.push(text) },
    compact: (options: any) => { expect(options.onComplete).toBeUndefined(); } };
  await commands.get("pi-vcc-status").handler("", ctx);
  await commands.get("pi-vcc").handler("", ctx);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("VCC Session Statistics");
});
test("statistics name the last schema issue only when there is one", () => {
  const failed = cut("none");
  failed.details.semanticCompaction.schemaIssue = "/goals: one statement has conflicting statuses";
  expect(sessionStatistics([failed], settings)).toMatch(/Last schema issue\s+\/goals: one statement/);
  expect(sessionStatistics([failed, cut()], settings)).not.toContain("Last schema issue");
});

test("truncated footer shows actual last request, cap and fallback", () => {
  const entry = cut("none");
  const d = entry.details;
  d.updatePlan = { schemaVersion: 1, mode: "full", outputTokens: 2000 };
  d.report.semantic.failureCode = "truncated";
  d.report.semanticAttempts.usageComplete = true;
  d.report.semanticAttempts.attempts = [{ ...attempt(1, 2000), outcome: "request-failed",
    failureCode: "truncated", finishReason: "length", schemaRepair: null }];
  d.report.semanticAttempts.attempts[0].usage.reasoningTokens = 1350;
  const notice = compactionNotice([entry])!;
  expect(notice.text).toContain("last reasoning 1,350 tok");
  expect(notice.text).toContain("Full failed truncated no memory");
  expect(notice.text).toContain("VCC fallback");
  expect(notice.text).toContain("2,000/2,000 tok");
});
