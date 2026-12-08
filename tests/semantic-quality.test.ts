import { describe, expect, test } from "bun:test";
import { runSemanticCompaction, SEMANTIC_MEMORY_CUSTOM_TYPE, renderPreviousSemanticMemory } from "../src/semantic/memory";
import type { SemanticMemory } from "../src/semantic/schema";
import type { SemanticCompactionSettings } from "../src/core/settings";
import { checkMemory, checkTransition, expectedMemory, scenario, transition, transitionMemory, transitionScenario } from "./support/semantic-quality";

const settings: SemanticCompactionSettings = {
  enabled: true, endpoint: "http://localhost/v1/chat/completions",
  apiKey: "", timeoutMs: 1000, maxInputChars: 80000, maxOutputTokens: 1600,
  temperature: 0.1, disableThinking: true, includeToolMetadata: true,
  maxThinkingChars: 0, maxToolOutputChars: 0, failureMode: "vcc-only",
};
const known = new Set(scenario.map(e => e.entryId));
const branch = scenario.map(e => ({ id: e.entryId, type: "message", message: e.message }));
const allPass = {
  activeDecision: true, rejectedNotActive: true, validatedFinding: true,
  nextAction: true, expectedEvidence: true, evidenceMembership: true,
};

const simulate = (memory: SemanticMemory, previous: unknown[] = [], capture?: (body: any) => void, extraEntries: typeof scenario = []) =>
  runSemanticCompaction({
    settings, model: "synthetic-only",
    branchEntries: [...branch, ...extraEntries.map(e => ({ id: e.entryId, type: "message", message: e.message })), ...previous],
    sources: [...scenario, ...extraEntries] as any,
    now: () => "2026-02-02T00:00:00.000Z",
    fetchImpl: (async (_url, init) => {
      capture?.(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(memory) } }] }));
    }) as typeof fetch,
  });

describe("synthetic semantic quality oracle", () => {
  test("reference memory survives normalization, evidence checks and a second pass", async () => {
    const first = await simulate(expectedMemory());
    expect(checkMemory(first.memory, known)).toEqual(allPass);
    // Lifecycle-verified fixture (E03-A3): the memory is Last Known Good only
    // when a persisted VCC compaction directly parents it.
    const previous = [
      { id: "memory-1", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: first.memory },
      {
        id: "compaction-1",
        type: "compaction",
        parentId: "memory-1",
        summary: "deterministic summary",
        details: {
          compactor: "pi-vcc",
          version: 1,
          report: { schemaVersion: 1, semantic: { status: "success" } },
          semanticCompaction: { status: "success", durationMs: 5 },
        },
      },
    ];
    let request: any;
    const second = await simulate(expectedMemory(), previous, body => { request = body; });
    expect(request.messages[1].content).toContain("Use adapter B");
    expect(checkMemory(second.memory, known)).toEqual(allPass);
    expect(renderPreviousSemanticMemory(previous)).toContain("may be outdated");
  });
  test("A5: two successful updates close a completed goal while retaining constraints", async () => {
    // Update 1: the reference scenario memory above.
    const first = await simulate(expectedMemory());
    expect(checkMemory(first.memory, known)).toEqual(allPass);
    // Update 2: the task transition. Goal closure must stay possible and the
    // next action must move on, without dropping the active decision or the
    // rejected alternative. Every labelled assertion is reported.
    const knownAfterTransition = new Set([...known, ...transitionScenario.map(e => e.entryId)]);
    const second = await simulate(transitionMemory(), [], undefined, transitionScenario);
    const report = checkTransition(second.memory, knownAfterTransition);
    console.log(JSON.stringify({ oracle: "A5-transition", assertions: report }));
    expect(report.completedGoalClosed).toBe(true);
    expect(report.nextActionAdvanced).toBe(true);
    expect(report.activeDecisionRetained).toBe(true);
    expect(report.rejectedRetained).toBe(true);
    expect(report.evidenceMembership).toBe(true);
    // Closure remains possible downstream: the next pass renders completed
    // goals once and then drops them, so they cannot accumulate.
    const linked = [
      { id: "memory-2", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: second.memory },
      {
        id: "compaction-2",
        type: "compaction",
        parentId: "memory-2",
        summary: "deterministic summary",
        details: {
          compactor: "pi-vcc",
          version: 1,
          report: { schemaVersion: 1, semantic: { status: "success" } },
          semanticCompaction: { status: "success", durationMs: 5 },
        },
      },
    ];
    const { renderPreviousSemanticMemory } = await import("../src/semantic/memory");
    const stale = renderPreviousSemanticMemory(linked);
    expect(stale).toContain(transitionMemory().currentState!.nextAction);
    expect(stale).not.toContain(transition.closedGoal);
  });
  test("a valid JSON answer can be operationally wrong; the oracle detects negative controls", () => {
    const wrong = expectedMemory();
    wrong.decisions = [{ id: "wrong", decision: "Use adapter A", status: "active", evidenceEntryIds: ["u1"] }];
    wrong.findings = [];
    wrong.currentState = { summary: "Incorrect result", nextAction: "Ship now", evidenceEntryIds: ["foreign-branch"] };
    expect(checkMemory(wrong, known)).toEqual({
      activeDecision: false, rejectedNotActive: false, validatedFinding: false,
      nextAction: false, expectedEvidence: false, evidenceMembership: false,
    });
  });
  test("normalization removes invented and foreign evidence IDs but cannot restore omitted facts", async () => {
    const wrong = expectedMemory();
    wrong.decisions[0].evidenceEntryIds = ["u2", "foreign-branch", "invented"];
    wrong.findings = [];
    const result = await simulate(wrong);
    expect(result.memory.decisions[0].evidenceEntryIds).toEqual(["u2"]);
    const checks = checkMemory(result.memory, known);
    expect(checks.evidenceMembership).toBe(true);
    expect(checks.expectedEvidence).toBe(false);
    expect(checks.validatedFinding).toBe(false);
  });
});
