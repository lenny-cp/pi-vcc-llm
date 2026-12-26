import { expect, test } from "bun:test";
import { buildSemanticAttempts } from "../src/core/compaction-report";
import { sessionStatistics } from "../src/core/compaction-status";
import { BUDGET_RESET, planSemanticBudget, readAdaptiveBudget } from "../src/core/semantic-budget";
import { registerPiVccCommand } from "../src/commands/pi-vcc";
import { resolveSemanticBudget, type SemanticCompactionSettings } from "../src/core/settings";
import { updatePlan } from "../src/semantic/incremental";

const id = "unseen";
const host = { provider: "local", maxTokens: 8192, contextWindow: 65536 };
const policy = { enabled: true as const, maxOutputTokens: 6144, maxTimeoutMs: 450000 };
const settings = { enabled: true, lifecycle: true, incremental: true, maxOutputTokens: 2000,
  maxInputChars: 80000, timeoutMs: 120000, adaptiveBudget: policy } as SemanticCompactionSettings;
const full = (branch: unknown[]) => updatePlan(branch, -1, false, settings, id, host);
const budget = (branch: unknown[], mode: "full" | "delta" = "full", model = id, engine = host) =>
  planSemanticBudget(settings, branch, engine, model, mode, 2000)!;

function cut(plan: ReturnType<typeof full>, code: string | null, durationMs = 120000,
  completionTokens: number | null = 2000): any {
  const status = code ? "failed" : "success";
  const attempt = { ordinal: 1, durationMs, outcome: code ? "request-failed" : "candidate-valid",
    failureCode: code, httpStatus: code === "timeout" ? null : 200, providerErrorCode: null,
    finishReason: code === "truncated" ? "length" : code ? null : "stop", schemaRepair: null,
    usage: { promptTokens: 100, completionTokens, totalTokens: completionTokens == null ? null : completionTokens + 100 } };
  return { type: "compaction", details: { compactor: "pi-vcc", updatePlan: plan,
    semanticCompaction: { model: id, status, failureCode: code, durationMs },
    report: { schemaVersion: 1, semantic: { status, failureCode: code, durationMs, memory: code ? "none" : "fresh" },
      semanticAttempts: buildSemanticAttempts([attempt], code ? "rejected" : "accepted-for-commit") } } };
}

test("unseen model starts from defaults and grows on observed length stops within both ceilings", () => {
  const initial = full([]);
  expect(initial).toMatchObject({ outputTokens: 2000, adaptiveBudget: { timeoutMs: 120000, reason: "initial" } });
  const branch = [cut(initial, "truncated")];
  const next = full(branch);
  expect(next).toMatchObject({ outputTokens: 4000, adaptiveBudget: { timeoutMs: 300000, reason: "truncated" } });
  expect(full(branch)).toEqual(next);
  expect(budget(branch, "full", id, { ...host, contextWindow: 7200 }).outputTokens).toBe(3004);
  branch.push(cut(next, "truncated", 298000, 4000));
  expect(full(branch)).toMatchObject({ reducedInput: true, outputTokens: 6144, adaptiveBudget: { timeoutMs: 450000 } });
  expect(budget(branch, "full", id, { ...host, maxTokens: 3500 }).outputTokens).toBe(3500);
  expect(budget(branch, "full", id, { ...host, contextWindow: 6800 }).outputTokens).toBe(2704);
});

test("timeouts extend only the deadline and transport failures do not escalate", () => {
  const branch = [cut(full([]), "timeout", 120001, null)];
  expect(full(branch)).toMatchObject({ outputTokens: 2000, adaptiveBudget: { reason: "timeout", timeoutMs: 240000 } });
  for (const code of ["aborted", "network", "http", "schema-validation"]) {
    const plan = full([...branch, cut(full(branch), code, 1000, null)]);
    expect(plan).toMatchObject({ outputTokens: 2000, adaptiveBudget: { reason: "hold", timeoutMs: 240000 } });
  }
});

test("only three clean successes with headroom at the same limits reduce a raised budget", () => {
  const branch = [cut(full([]), "truncated")];
  for (let i = 0; i < 2; i++) branch.push(cut(full(branch), null, 60000, 800));
  expect(full(branch).outputTokens).toBe(4000);
  const missing = cut(full(branch), null, 60000, null);
  expect(full([...branch, missing])).toMatchObject({ outputTokens: 4000, adaptiveBudget: { reason: "hold" } });
  branch.push(cut(full(branch), null, 60000, 800));
  expect(full(branch)).toMatchObject({ outputTokens: 3000, adaptiveBudget: { timeoutMs: 225000, reason: "spare" } });
  branch.push(cut(full(branch), null, 60000, 800));
  expect(full(branch).outputTokens).toBe(3000);
  const high = full([cut(full([]), null, 110000, 1800)]);
  expect(high).toMatchObject({ outputTokens: 2500, adaptiveBudget: { timeoutMs: 150000, reason: "pressure" } });
});

test("learning follows only the matching provider, model, branch and update mode", () => {
  const branch = [cut(full([]), "truncated")];
  for (const other of [budget(branch, "delta"), budget(branch, "full", "unseen-2"),
    budget(branch, "full", id, { ...host, provider: "other" }), budget([])]) {
    expect(other.adaptiveBudget.reason).toBe("initial");
  }
  const delta = cut({ ...full([]), mode: "delta" }, "timeout");
  expect(budget([...branch, delta], "delta").adaptiveBudget.timeoutMs).toBe(240000);
  expect(budget([...branch, delta]).outputTokens).toBe(4000);
});

test("unknown versions, bad plans, contradictory attempts and orphan custom entries cannot teach", () => {
  for (const change of [
    (d: any) => { d.updatePlan.adaptiveBudget.schemaVersion = 2; },
    (d: any) => { d.updatePlan.outputTokens = 99999; },
    (d: any) => { d.report.semanticAttempts.attempts[0].ordinal = 2; },
    (d: any) => { d.report.semanticAttempts.attempts[0].finishReason = "stop"; },
    (d: any) => { d.report.semantic.failureCode = "timeout"; },
    (d: any) => { d.report.schemaVersion = 2; },
    (d: any) => { delete d.updatePlan.adaptiveBudget; },
  ]) {
    const entry = cut(full([]), "truncated");
    change(entry.details);
    expect(full([entry]).outputTokens).toBe(2000);
    expect(full([{ ...entry, type: "custom" }]).adaptiveBudget?.reason).toBe("initial");
  }
});

test("explicit budgets keep E04 recovery, effort-only overrides allow E06", () => {
  const branch = [cut(full([]), "truncated")];
  const fixed = { ...settings, modelBudgets: { [id]: { maxOutputTokens: 2000, recoveryOutputTokens: 3500 } } };
  const effective = resolveSemanticBudget(fixed, id, host.maxTokens, branch);
  const plan = updatePlan(branch, -1, false, effective, id, host);
  expect(plan.outputTokens).toBe(3500);
  expect(plan).not.toHaveProperty("adaptiveBudget");
  const hint = { ...settings, modelBudgets: { [id]: { reasoningEffort: "low" as const } } };
  expect(updatePlan(branch, -1, false, hint, id, host).outputTokens).toBe(4000);
  expect(updatePlan(branch, -1, false, { ...settings, adaptiveBudget: undefined }, id, host))
    .toEqual(updatePlan(branch, -1, false, settings, id));
});

test("only explicit valid ceilings enable learning", () => {
  for (const value of [true, {}, null, { ...policy, enabled: 1 }, { ...policy, maxOutputTokens: 3.5 },
    { ...policy, maxTimeoutMs: 1800001 }, { ...policy, maxOutputTokens: 32769 }]) {
    expect(readAdaptiveBudget(value)).toBeUndefined();
  }
  expect(readAdaptiveBudget(policy)).toEqual(policy);
  const limited = { ...settings, adaptiveBudget: { ...policy, maxOutputTokens: 500, maxTimeoutMs: 1000 } };
  expect(updatePlan([], -1, false, limited, id, host)).toMatchObject({
    outputTokens: 500, adaptiveBudget: { timeoutMs: 1000 },
  });
});

test("status previews the exact next request and reset is local to one model and provider", async () => {
  const branch = [cut(full([]), "truncated")];
  expect(sessionStatistics(branch, settings, id, undefined, host)).toContain("4,000 tok / 300,000 ms · truncated");
  let handler: any;
  registerPiVccCommand({
    registerCommand: (name: string, c: any) => { if (name === "pi-vcc-status") handler = c.handler; },
    appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
  } as any);
  const reset = (provider: string, model: string) => handler("reset-budget", {
    model: { id: model, provider }, ui: { notify() {} },
  });
  await reset("other", id);
  await reset(host.provider, "other");
  expect(full(branch).outputTokens).toBe(4000);
  await reset(host.provider, id);
  expect(branch.at(-1)).toEqual({ type: "custom", customType: BUDGET_RESET, data: { provider: host.provider, model: id } });
  expect(full(branch).adaptiveBudget?.reason).toBe("initial");
  expect(full(branch.slice(0, -1)).outputTokens).toBe(4000);
});

test("no learning from a retry, and no budget bleed after reset across modes", () => {
  const branch = [cut(full([]), "truncated")];
  const retry = cut(full(branch), null, 290000, 3900);
  const a = retry.details.report.semanticAttempts.attempts[0];
  retry.details.report.semanticAttempts = buildSemanticAttempts([
    { ...a, outcome: "request-failed", failureCode: "http", finishReason: null, httpStatus: 502,
      providerErrorCode: "structured_output_failed" },
    { ...a, ordinal: 2 },
  ], "accepted-for-commit");
  expect(full([...branch, retry])).toMatchObject({ outputTokens: 4000, adaptiveBudget: { reason: "hold" } });
  const reset = { type: "custom", customType: BUDGET_RESET, data: { provider: host.provider, model: id } };
  const delta = cut({ ...full([]), mode: "delta" }, "timeout");
  expect(budget([...branch, delta, reset], "delta").adaptiveBudget.timeoutMs).toBe(settings.timeoutMs);
});
