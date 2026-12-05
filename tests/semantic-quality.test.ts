import { describe, expect, test } from "bun:test";
import { runSemanticCompaction, SEMANTIC_MEMORY_CUSTOM_TYPE, renderPreviousSemanticMemory } from "../src/semantic/memory";
import type { SemanticMemory } from "../src/semantic/schema";
import type { SemanticCompactionSettings } from "../src/core/settings";
import { checkMemory, expectedMemory, scenario } from "./support/semantic-quality";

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

const simulate = (memory: SemanticMemory, previous: unknown[] = [], capture?: (body: any) => void) =>
  runSemanticCompaction({
    settings, model: "synthetic-only",
    branchEntries: [...branch, ...previous],
    sources: scenario as any,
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
    const previous = [{ id: "memory-1", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: first.memory }];
    let request: any;
    const second = await simulate(expectedMemory(), previous, body => { request = body; });
    expect(request.messages[1].content).toContain("Use adapter B");
    expect(checkMemory(second.memory, known)).toEqual(allPass);
    expect(renderPreviousSemanticMemory(previous)).toContain("may be outdated");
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
