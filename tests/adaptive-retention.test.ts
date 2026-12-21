import { expect, test } from "bun:test";
import { planRetention } from "../src/core/adaptive-retention";
import { resolveContextBudget } from "../src/core/context-budget";
import { buildOwnCut } from "../src/hooks/before-compact";

const model = { id: "m", provider: "local" };
const input = { contextWindow: 50000, maxOutputTokens: 10000, safetyMarginTokens: 4096,
  requestedKeepRecentTokens: 20000, overheadTokensEstimate: 10000 };
const budget = resolveContextBudget(input);
const cut = { type: "compaction", details: { compactor: "pi-vcc" } };
const response = (read: number) => ({ type: "message", message: { role: "assistant", provider: "local",
  model: "m", usage: { input: 100 - read, cacheRead: read } } });

test("only the first comparable response after the latest cut can reduce the target", () => {
  expect(planRetention(budget, 30000, [cut, response(24), response(90)], model)).toMatchObject({
    targetTokens: 15000, cacheReadPercent: 24, policy: "cold-prefix",
  });
  expect(planRetention(budget, 30000, [cut, response(25)], model).targetTokens).toBe(20000);
  for (const history of [[], [response(1)], [cut, response(1), cut], [cut, response(-1)],
    [cut, response(1), { type: "compaction" }, response(1)]]) {
    expect(planRetention(budget, 30000, history, model).cacheReadPercent).toBeNull();
  }
  expect(planRetention(budget, 30000, [cut, response(5)], { ...model, id: "other" }).cacheReadPercent).toBeNull();
});

test("context headroom caps the target and invalid or infeasible plans preserve legacy behavior", () => {
  const small = resolveContextBudget({ ...input, contextWindow: 30000 });
  expect(planRetention(small, 10000, []).targetTokens).toBe(5904);
  expect(planRetention(budget, 5000, []).targetTokens).toBe(5000);
  for (const contextWindow of [0, 10000, 20000]) {
    expect(planRetention(resolveContextBudget({ ...input, contextWindow }), 20000, []).policy).toBe("legacy");
  }
});

test("cold target moves an oversized turn to a completed tool boundary", () => {
  const message = (id: string, role: string, content: unknown, toolCallId?: string) =>
    ({ id, type: "message", message: { role, content, toolCallId } });
  const entries = [
    message("old", "user", "earlier"), message("done", "assistant", "ok"), message("u", "user", "check"),
    message("call", "assistant", [{ type: "toolCall", id: "t", name: "read", arguments: {} }]),
    message("result", "toolResult", "x".repeat(68000), "t"), message("answer", "assistant", "verified"),
  ];
  for (const [share, expected] of [[5, "answer"], [80, "u"]] as const) {
    const plan = planRetention(budget, 30000, [cut, response(share)], model);
    expect(buildOwnCut(entries, { maxKeptTokens: 30000, targetKeptTokens: plan.targetTokens! }))
      .toMatchObject({ ok: true, firstKeptEntryId: expected });
  }
});
