import { resolveSemanticBudget } from "../src/core/settings";
import { expect, test } from "bun:test";
import { runSemanticCompaction, SEMANTIC_MEMORY_CUSTOM_TYPE, recallCheckpointSources } from "../src/semantic/memory";
import { mergeDelta, updatePlan } from "../src/semantic/incremental";
import { emptySemanticMemory } from "../src/semantic/schema";
import { assignIdentities } from "../src/semantic/lifecycle";

const model = "Mistral-5-Nano-Preview MXFP4";
const settings = { enabled: true, lifecycle: true, incremental: true, endpoint: "http://localhost/v1/chat/completions",
  apiKey: "", timeoutMs: 2000, maxInputChars: 80000, maxOutputTokens: 2000, temperature: 0.1,
  maxAttempts: 1, disableThinking: true, includeToolMetadata: true, maxThinkingChars: 0, maxToolOutputChars: 0,
  failureMode: "vcc-only" } as const;
const changes = { add: [], release: [] };
const delta = { currentState: { summary: "Review tests", nextAction: "Verify" }, changes };
const initial = () => {
  const memory = emptySemanticMemory("2026-12-21T00:00:00.000Z");
  memory.goals.push({ id: "g1", text: "Check tests", status: "active", evidenceEntryIds: ["u1"] });
  memory.decisions.push({ id: "d", decision: "No model switch", status: "active" });
  assignIdentities(memory);
  return memory;
};

test("delta preserves omitted facts, closes goals and explicitly archives obsolete decisions", () => {
  const old = initial();
  const next = mergeDelta(old, { ...delta, goals: [{ ...old.goals[0], id: "renamed", status: "completed" }] })!;
  expect(next.decisions).toEqual(old.decisions);
  expect(next.goals).toHaveLength(1);
  expect(next.goals[0].status).toBe("completed");
  expect(old.goals[0].status).toBe("active");
  expect(mergeDelta(old, { ...delta, archive: [old.decisions[0].id] })?.decisions).toEqual([]);
});

test("unknown, duplicate or conflicting removals and overflow never evict existing facts", () => {
  const old = initial();
  const id = old.goals[0].id;
  for (const bad of [{ archive: ["made-up"] }, { archive: [id,id] },
    { archive: [id], goals: old.goals }, { currentState: { summary: "  " } },
    { goals: [1,2,3].map(n => ({ ...old.goals[0], text: String(n) })) }]) {
    const issues: string[] = [];
    expect(mergeDelta(old, { ...delta, ...bad }, issues)).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/^\/[\w/]+: must/);
    expect(issues[0]).not.toContain("made-up");
  }
  expect(old).toEqual(initial());
});

const event = (mode: string, failureCode?: string) => ({
  type: "compaction", details: { compactor: "pi-vcc", updatePlan: { schemaVersion: 1, mode },
    semanticCompaction: { model, status: failureCode ? "failed" : "success", failureCode } },
});
test("four deltas trigger reconciliation and repeated failures reduce input on the next operation", () => {
  const good = event("delta");
  expect(updatePlan([good,good,good,good], 3, true, settings, model)).toMatchObject({ mode: "full", reason: "periodic" });
  expect(updatePlan([good], 0, true, settings, "other").mode).toBe("full");
  expect(updatePlan([good], 0, true, settings, model).outputTokens).toBe(1600);
  for (const code of ["timeout", "truncated"]) {
    const bad = event("delta", code);
    const plan = updatePlan([good, bad, bad], 0, true, settings, model);
    expect(plan).toMatchObject({ mode: "full", reason: "reconcile", ageBefore: 2, repeatedFailure: true, inputChars: 40000 });
    if (code === "truncated") expect(plan.outputTokens).toBe(2000);
  }
  const truncated = event("delta", "truncated");
  const timeout = event("delta", "timeout");
  expect(updatePlan([good, truncated], 0, true, settings, model).mode).toBe("delta");
  expect(updatePlan([good, truncated, timeout], 0, true, settings, model).mode).toBe("full");
  expect(updatePlan([good, truncated, timeout, event("full")], 3, true, settings, model).mode).toBe("delta");
  timeout.details.semanticCompaction.model = "other";
  expect(updatePlan([good, truncated, timeout], 0, true, settings, model).mode).toBe("delta");
  expect(updatePlan([good, event("delta", "schema-validation")], 0, true, settings, model).mode).toBe("full");
});

test("50 consecutive passes use periodic snapshots, preserve evidence and recover missed turns", async () => {
  const branch: any[] = [];
  let full = 0;
  let previousId = "";
  for (let i=1; i<=50; i++) {
    if (i===3) {
      branch.push({ type: "message", id: "gap", message: { role: "user", content: "Missed during failure." } });
      branch.push({ ...event("delta","timeout"), id:"failed" });
    }
    const message = { role: "user" as const, content: "Work item " + i + ".", timestamp: i };
    const entryId = "u" + i;
    branch.push({ type: "message", id: entryId, message });
    let plan: any;
    const pass = await runSemanticCompaction({
      branchEntries: branch, model, settings, sources: [{ entryId, message }], onPlan: x => { plan = x; },
      fetchImpl: async (_, init) => {
        const body = JSON.parse(String(init?.body));
        const snapshot = body.response_format.json_schema.name === "pi_vcc_semantic_memory";
        if (snapshot) full++;
        expect(body.messages[0].content.includes("Update the previous memory")).toBe(snapshot);
        expect(body.messages[0].content.includes("Omit unchanged categories")).toBe(!snapshot);
        expect(body.messages[1].content.includes("only the delta patch")).toBe(!snapshot);
        if (i===3) {
          expect(body.messages[1].content).toContain("Missed during failure.");
          expect(body.messages[1].content).not.toContain("Work item 1.");
        }
        const content = JSON.stringify(snapshot ? { ...initial(), changes } : delta);
        return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
      },
    });
    const id = pass.memory.goals[0].id;
    if (previousId) expect(id).toBe(previousId);
    previousId = id;
    expect(pass.memory.goals[0].evidenceEntryIds).toEqual(["u1"]);
    branch.push({ type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, id: "m"+i, data: pass.memory });
    const cut = event(plan.mode);
    branch.push({ ...cut, id: "c"+i, parentId: "m"+i, details: { ...cut.details, lifecycle: pass.lifecycle } });
  }
  expect(full).toBe(10);
  expect(recallCheckpointSources(branch, "memory")).toContain("0 VCC cuts ago");
  expect(recallCheckpointSources(branch, "at:c1")).toContain("No model switch");
});

test("Configured recovery stays scoped to the model and resets after success", () => {
  const muse = "muse-glimmer-1.5-30b-gsq-rco-iq3-xxs-vision";
  expect(resolveSemanticBudget(settings, muse, 8192, [])).toBe(settings);
  const configured = { ...settings, modelBudgets: { [muse]: {
    maxOutputTokens: 4096, timeoutMs: 300000, recoveryOutputTokens: 6144, recoveryTimeoutMs: 450000,
  } } };
  const failed = { type: "compaction", details: { compactor: "pi-vcc", updatePlan: { outputTokens: 4096 },
    semanticCompaction: { model: muse, status: "failed", failureCode: "truncated" } } };
  const branch = [failed, { type: "message" }];
  for (const id of ["basalt", "qwen", "nemochunk", model, muse + "-other"]) {
    expect(resolveSemanticBudget(configured, id, 8192, branch)).toBe(configured);
  }
  expect(resolveSemanticBudget(configured, muse, 8192, branch)).toMatchObject({ maxOutputTokens: 6144, timeoutMs: 450000 });
  expect(resolveSemanticBudget(configured, muse, 5000, branch).maxOutputTokens).toBe(5000);
  expect(resolveSemanticBudget(configured, muse, 8192, [...branch, { type: "compaction",
    details: { compactor: "pi-vcc", semanticCompaction: { model: muse, status: "success" } } }]))
    .toMatchObject({ maxOutputTokens: 4096, timeoutMs: 300000 });
  const other = { ...settings, modelBudgets: { other: { recoveryOutputTokens: 3000 } } };
  expect(resolveSemanticBudget(other, "other", 8192, branch).maxOutputTokens).toBe(2000);
  failed.details.semanticCompaction.model = "other";
  expect(resolveSemanticBudget(other, "other", 8192, branch).maxOutputTokens).toBe(3000);
  failed.details.semanticCompaction.model = muse;
  failed.details.updatePlan.outputTokens = 2000;
  expect(resolveSemanticBudget(configured, muse, 8192, branch).maxOutputTokens).toBe(4096);
  expect(resolveSemanticBudget({ ...settings, modelBudgets: { [muse]: {} } }, muse, 8192, branch))
    .toMatchObject(settings);
});
