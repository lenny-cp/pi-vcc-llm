import { describe, expect, test } from "bun:test";
import {
  SEMANTIC_MEMORY_CUSTOM_TYPE,
  resolveLastKnownGoodMemory,
  runSemanticCompaction,
  stripSemanticSummary,
} from "../src/semantic/memory";
import {
  emptySemanticMemory,
  parseSemanticMemory,
  type SemanticMemory,
} from "../src/semantic/schema";
import type { SemanticCompactionSettings } from "../src/core/settings";

const SEMANTIC_SUMMARY_MARKER = "<!-- pi-vcc-semantic:v1 -->";
const settings: SemanticCompactionSettings = {
  enabled: true,
  endpoint: "http://localhost/v1/chat/completions",
  model: "default",
  apiKey: "",
  timeoutMs: 1000,
  maxInputChars: 80000,
  maxOutputTokens: 1600,
  temperature: 0.1,
  disableThinking: true,
  includeToolMetadata: true,
  maxThinkingChars: 0,
  maxToolOutputChars: 0,
  failureMode: "vcc-only",
  maxAttempts: 1,
};

const validMemory = (): SemanticMemory => ({
  schemaVersion: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  currentState: {
    summary: "Approach B is being implemented",
    lastValidatedResult: "The selection was confirmed",
    nextAction: "Finish the implementation",
  },
  goals: [{ id: "goal-1", text: "Ship MVP", status: "active" }],
  findings: [],
  decisions: [{
    id: "decision-1",
    decision: "Use session entries",
    rationale: "Pi supports them",
    status: "active",
  }],
  rejectedApproaches: [],
  openQuestions: [],
  blockers: [],
  preferences: [],
});

const runWithResponse = async (
  responseMemory: SemanticMemory | Record<string, unknown>,
  branchEntries: unknown[] = [],
  captureBody?: (body: any) => void,
) => runSemanticCompaction({
  settings,
  branchEntries,
  sources: [{ entryId: "u1", message: { role: "user", content: "Update memory" } as any }],
  now: () => "2026-02-02T00:00:00.000Z",
  fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
    captureBody?.(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(responseMemory) } }],
    }), { status: 200 });
  }) as typeof fetch,
});

// Persisted lifecycle fixtures: in the supported SDK lifecycle a committed
// VCC compaction carries its semantic memory entry as the direct parent.
const memoryEntry = (id: string, data: unknown) =>
  ({ id, type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data });

const vccCompaction = (
  id: string,
  parentId: string,
  overrides: { semanticStatus?: "success" | "empty" | "failed"; report?: unknown; compactor?: string } = {},
) => ({
  id,
  type: "compaction",
  parentId,
  summary: "deterministic summary",
  details: {
    compactor: overrides.compactor ?? "pi-vcc",
    version: 1,
    report: overrides.report === undefined
      ? { schemaVersion: 1, semantic: { status: overrides.semanticStatus ?? "success" } }
      : overrides.report,
    semanticCompaction: { status: overrides.semanticStatus ?? "success", durationMs: 5 },
  },
});

describe("semantic memory schema and normalization", () => {
  test("accepts the exact schema and rejects extra fields or statuses", () => {
    expect(parseSemanticMemory(validMemory())).not.toBeNull();
    expect(parseSemanticMemory({ ...validMemory(), extra: true })).toBeNull();
    expect(parseSemanticMemory({
      ...validMemory(),
      decisions: [{ id: "d", decision: "x", status: "accepted" }],
    })).toBeNull();
  });

  test("normalizes lines, deduplicates IDs, and sorts deterministically", async () => {
    const memory = validMemory();
    memory.goals = [
      { id: " z ", text: " Zebra\n goal ", status: "paused" },
      { id: "a", text: "Alpha goal", status: "active" },
      { id: "z", text: "Replacement goal", status: "completed" },
    ];
    const { memory: normalized } = await runWithResponse(memory);
    expect(normalized.updatedAt).toBe("2026-02-02T00:00:00.000Z");
    expect(normalized.goals.map((goal) => goal.text)).toEqual([
      "Alpha goal",
      "Replacement goal",
    ]);
  });
});

describe("semantic memory persistence and rendering", () => {
  test("falls back from an invalid latest custom entry to the last valid state", async () => {
    const valid = validMemory();
    let body: any;
    await runWithResponse(validMemory(), [
      memoryEntry("m1", valid),
      vccCompaction("c1", "m1"),
      memoryEntry("m2", { broken: true }),
      vccCompaction("c2", "m2"),
    ], (captured) => { body = captured; });
    expect(body.messages[1].content).toContain("Ship MVP");
  });

  test("drops invented evidence IDs but keeps input and branch IDs", async () => {
    const memory = validMemory();
    memory.decisions[0].evidenceEntryIds = ["u1", "old-entry", "made-up", "metadata-entry"];
    memory.goals[0].evidenceEntryIds = ["made-up"];
    const { memory: normalized } = await runWithResponse(memory, [
      { type: "message", id: "old-entry" },
      { type: "custom", id: "metadata-entry", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: validMemory() },
    ]);
    expect(normalized.decisions[0].evidenceEntryIds).toEqual(["old-entry", "u1"]);
    expect(normalized.goals[0].evidenceEntryIds).toBeUndefined();
  });

  test("hides closed items from the model once and states the item limits", async () => {
    const previous = validMemory();
    previous.goals.push({ id: "goal-2", text: "Old finished goal", status: "completed" });
    previous.decisions.push({ id: "decision-2", decision: "Old superseded choice", status: "superseded" });
    previous.openQuestions = [{ id: "q-1", question: "Answered question?", status: "resolved" }];
    previous.blockers = [{ id: "b-1", text: "Cleared blocker", status: "resolved" }];
    let body: any;
    await runWithResponse(validMemory(), [
      memoryEntry("m1", previous),
      vccCompaction("c1", "m1"),
    ], (captured) => { body = captured; });
    const user = body.messages[1].content;
    expect(user).toContain("Ship MVP");
    expect(user).toContain("Use session entries");
    for (const closed of ["Old finished goal", "Old superseded choice", "Answered question?", "Cleared blocker"]) {
      expect(user).not.toContain(closed);
    }
    expect(body.messages[0].content).toContain("goals 3, findings 6, decisions 5");
  });

  test("renders fixed Markdown without IDs and omits empty sections", async () => {
    const { rendered } = await runWithResponse(validMemory());
    expect(rendered).toContain(SEMANTIC_SUMMARY_MARKER);
    expect(rendered).toContain("# OPERATIONAL STATE");
    expect(rendered).toContain("Current state: Approach B is being implemented");
    expect(rendered).toContain("Next action: Finish the implementation");
    expect(rendered).toContain("## Current Goals");
    expect(rendered).toContain("Decision: Use session entries");
    expect(rendered).not.toContain("goal-1");
    expect(rendered).not.toContain("## Blockers");
    // E03-A1: an empty answer is a rejected candidate, not a successful empty render.
    await expect(runWithResponse(emptySemanticMemory())).rejects.toMatchObject({ code: "empty-candidate" });
  });

  test("renders findings and still loads memory persisted before findings existed", async () => {
    const legacy: any = { ...validMemory() };
    delete legacy.findings;
    let body: any;
    const { rendered } = await runWithResponse({
      ...validMemory(),
      findings: [{ id: "f1", text: "Branch feature/x is already merged into main" }],
    }, [
      memoryEntry("m1", legacy),
      vccCompaction("c1", "m1"),
    ], (captured) => { body = captured; });
    expect(body.messages[1].content).toContain("Ship MVP");
    expect(rendered).toContain("## Key Findings\n- Branch feature/x is already merged into main");
  });

  test("repairs a schema-violating answer instead of discarding it", async () => {
    // What an engine without a grammar decoder lets through.
    const answer: any = {
      ...validMemory(),
      extra: "stray field",
      preferences: [{ id: "pref", text: "x".repeat(300) }],
      goals: [1, 2, 3, 4].map((n) => ({ id: `g${n}`, text: `Goal ${n}`, status: "active" })),
      decisions: [
        { id: "ok", decision: "Keep this", status: "active", rationale: null },
        { id: "bad", decision: "Drop this", status: "accepted" },
      ],
    };
    delete answer.blockers;
    const result = await runWithResponse(answer);
    expect(result.schemaIssue).toBeDefined();
    expect(result.schemaIssue).not.toContain("xxx");
    expect(result.memory.preferences[0].text).toHaveLength(240);
    expect(result.memory.goals).toHaveLength(3);
    expect(result.memory.decisions.map((item) => item.id)).toEqual(["ok"]);
    expect(result.memory.blockers).toEqual([]);
    expect(result.rendered).toContain("Decision: Keep this");
  });

  test("still fails a non-object answer, with a content-free schema issue", async () => {
    await expect(runWithResponse(["SECRET"] as any)).rejects.toMatchObject({
      code: "schema-validation",
      schemaIssue: "/: must be object",
    });
  });

  test("strips only the versioned semantic suffix before deterministic recompilation", async () => {
    const deterministic = "VCC summary\n\n[Earlier Turns]\n- work";
    const { rendered } = await runWithResponse(validMemory());
    const combined = `${rendered}\n\n---\n\n${deterministic}`;
    expect(stripSemanticSummary(combined)).toBe(deterministic);
    expect(stripSemanticSummary(`${deterministic}\n\n${rendered}`)).toBe(deterministic);
    expect(stripSemanticSummary(deterministic)).toBe(deterministic);
  });
});

describe("E03-A empty-candidate negative controls (E02-C02)", () => {
  // E02-C02: an HTTP 200 whose content was empty or missing after repair was
  // appended as a formally valid but content-empty memory. Each control below
  // must be rejected with empty-candidate before any append can happen.
  test("rejects an HTTP-200 answer with empty arrays and no current state", async () => {
    await expect(runWithResponse(emptySemanticMemory())).rejects.toMatchObject({ code: "empty-candidate" });
  });

  test("rejects a schema-valid empty object repaired to empty memory", async () => {
    // The exact E02-C02 shape: {} passes the repair pipeline but carries no content.
    await expect(runWithResponse({})).rejects.toMatchObject({ code: "empty-candidate" });
  });

  test("rejects whitespace-only state and items", async () => {
    await expect(runWithResponse({
      schemaVersion: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      currentState: { summary: "   " },
      goals: [{ id: "g", text: "  \n ", status: "active" }],
      findings: [{ id: "f", text: "\t " }],
      decisions: [], rejectedApproaches: [], openQuestions: [], blockers: [], preferences: [],
    })).rejects.toMatchObject({ code: "empty-candidate" });
  });

  test("rejects a candidate missing every category and state", async () => {
    await expect(runWithResponse({ schemaVersion: 1, updatedAt: "2026-01-01T00:00:00.000Z" }))
      .rejects.toMatchObject({ code: "empty-candidate" });
  });

  test("accepts a candidate whose only content is one renderable item", async () => {
    const { memory, rendered } = await runWithResponse({
      schemaVersion: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      goals: [], findings: [], decisions: [], rejectedApproaches: [], openQuestions: [], blockers: [],
      preferences: [{ id: "p1", text: "User prefers offline validation" }],
    });
    expect(memory.currentState).toBeUndefined();
    expect(rendered).toContain("User prefers offline validation");
  });
});

describe("E03-A last-known-good resolution over active ancestry", () => {
  test("selects the memory linked to the newest proven VCC compaction", () => {
    const older = validMemory();
    const newer = { ...validMemory(), currentState: { summary: "Newest linked state" } };
    const branch = [
      memoryEntry("m1", older),
      vccCompaction("c1", "m1"),
      memoryEntry("m2", newer),
      vccCompaction("c2", "m2"),
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary).toBe("Newest linked state");
  });

  test("ignores orphan custom entries that no committed compaction claims", () => {
    // E03-A4: an abort between the hook append and Pi's appendCompaction
    // leaves exactly this orphan; it must never become Last Known Good.
    const branch = [
      { id: "u1", type: "message", message: { role: "user", content: "hi" } },
      memoryEntry("m-orphan", validMemory()),
      { id: "m2", type: "custom", customType: "other-extension", data: validMemory() },
    ];
    expect(resolveLastKnownGoodMemory(branch)).toBeNull();
  });

  test("skips failed, empty-status and non-VCC compactions without timestamp inference", () => {
    const branch = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1", { semanticStatus: "success" }),
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Failed-pass candidate" } }),
      vccCompaction("c2", "m2", { semanticStatus: "failed" }),
      memoryEntry("m3", emptySemanticMemory()),
      vccCompaction("c3", "m3", { semanticStatus: "empty" }),
      memoryEntry("m4", { ...validMemory(), currentState: { summary: "Foreign compactor" } }),
      vccCompaction("c4", "m4", { compactor: "fabric" }),
    ];
    // Only m1/c1 is proven; a later timestamp or later array position of an
    // unproven candidate never wins.
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("ignores an empty or invalid memory even behind a proven compaction", () => {
    const branch = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1"),
      memoryEntry("m2", emptySemanticMemory("2026-03-03T00:00:00.000Z")),
      vccCompaction("c2", "m2"),
      memoryEntry("m3", { broken: true }),
      vccCompaction("c3", "m3"),
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("fails closed on an incompatible report version instead of inferring success", () => {
    const branch = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1"),
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Ambiguous future record" } }),
      vccCompaction("c2", "m2", { report: { schemaVersion: 2, semantic: { status: "success" } } }),
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("R01: a malformed report fails closed and never falls back to the legacy field", () => {
    // The legacy semanticCompaction fallback is reserved for records that
    // genuinely carry no report. A malformed report (string, null, array)
    // must not be treated as absent even when the legacy field says success.
    for (const malformed of ["success", null, [1, 2], 7]) {
      const branch = [
        memoryEntry("m1", validMemory()),
        vccCompaction("c1", "m1"),
        memoryEntry("m2", { ...validMemory(), currentState: { summary: "Malformed report record" } }),
        vccCompaction("c2", "m2", { report: malformed }),
      ];
      expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
        .toBe("Approach B is being implemented", JSON.stringify(malformed));
    }
  });

  test("R01: a contradictory report fails closed instead of proving success", () => {
    const contradictions: unknown[] = [
      // success outcome but stale/none memory rendering
      { schemaVersion: 1, semantic: { status: "success", memory: "stale" } },
      { schemaVersion: 1, semantic: { status: "success", memory: "none" } },
      // success outcome but a failure code attached
      { schemaVersion: 1, semantic: { status: "success", failureCode: "network" } },
      // a report from a different compactor is not a VCC success
      { schemaVersion: 1, compactor: "fabric", semantic: { status: "success" } },
      // explicitly incompatible stage/mode values are rejected; terse
      // historical reports omitting these fields stay eligible (separate test)
      { schemaVersion: 1, stage: "committed", semantic: { status: "success" } },
      { schemaVersion: 1, mode: "adaptive", semantic: { status: "success" } },
      { schemaVersion: 1, stage: "prepared", mode: "hybrid", semantic: { status: "success", memory: "stale" } },
      // a version-1 object without the semantic outcome block
      { schemaVersion: 1 },
    ];
    for (const report of contradictions) {
      const branch = [
        memoryEntry("m1", validMemory()),
        vccCompaction("c1", "m1"),
        memoryEntry("m2", { ...validMemory(), currentState: { summary: "Contradictory report record" } }),
        vccCompaction("c2", "m2", { report }),
      ];
      expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
        .toBe("Approach B is being implemented", JSON.stringify(report));
    }
  });

  test("R08: an explicit deterministic report never proves a semantic success", () => {
    // E03-B/C.1 R08: a report that explicitly states deterministic mode
    // contradicts a claimed semantic success and fails closed even when the
    // semantic outcome block looks perfect.
    const branch = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1"),
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Deterministic-mode record" } }),
      vccCompaction("c2", "m2", {
        report: { schemaVersion: 1, stage: "prepared", mode: "deterministic",
          semantic: { status: "success", memory: "fresh", failureCode: null } },
      }),
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("R01: historical valid VCC checkpoints with full and terse reports stay eligible", () => {
    // A complete report v1 as buildCompactionReport emits it for a successful
    // hybrid pass, and a terse historical record, both remain selectable.
    const fullReport = {
      // stage/mode present with their contract values remain eligible.
      schemaVersion: 1, stage: "prepared", compactor: "pi-vcc", mode: "hybrid",
      triggerHint: "explicit-vcc", contextWindow: 97280, maxOutputTokens: 24576,
      tokensBefore: 60000, tokensBeforeSource: "pi-preparation", tokensAfter: null,
      sourceMessageCount: 30, retainedMessageCount: 4, retainedTokensEstimate: 900,
      retainedTokensSource: "vcc-chars-estimate", summaryChars: 1200,
      cut: { policy: "legacy", maxKeptTokens: 40000, requestedKeepRecentTokens: 20000, compactAll: false },
      // Contract: legacy httpRequests is 0 only for a proven no-request path
      // (disabled, endpoint-policy, insufficient-context), null otherwise.
      // A successful hybrid pass ran a request, so the value must be null.
      semantic: { status: "success", memory: "fresh", durationMs: 1234, failureCode: null, schemaRepair: false, httpRequests: null },
    };
    const branch = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1", { report: fullReport }),
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Full-report successor" } }),
      vccCompaction("c2", "m2"),
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Full-report successor");
    // Only the newest proven compaction wins; the full report does not skip m2.
    const withoutSuccessor = [
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1", { report: fullReport }),
    ];
    expect(resolveLastKnownGoodMemory(withoutSuccessor)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("treats a legacy record without a report as success only via semanticCompaction", () => {
    const legacySuccess: any = vccCompaction("c1", "m1");
    delete legacySuccess.details.report;
    const legacyFailed: any = vccCompaction("c2", "m2", { semanticStatus: "failed" });
    delete legacyFailed.details.report;
    const branch = [
      memoryEntry("m1", validMemory()),
      legacySuccess,
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Legacy failed pass" } }),
      legacyFailed,
    ];
    expect(resolveLastKnownGoodMemory(branch)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("never looks across forks: entries outside the active branch are invisible", () => {
    // Sibling-fork candidate: the fork's memory + compaction are not part of
    // this branch's active ancestry, so nothing on it may be selected.
    const forkBranch = [
      { id: "u1", type: "message", message: { role: "user", content: "hi" } },
    ];
    expect(resolveLastKnownGoodMemory(forkBranch)).toBeNull();
    const linked = [
      ...forkBranch,
      memoryEntry("m1", validMemory()),
      vccCompaction("c1", "m1"),
    ];
    expect(resolveLastKnownGoodMemory(linked)?.currentState?.summary)
      .toBe("Approach B is being implemented");
  });

  test("uses the same resolution for semantic input and stale rendering", async () => {
    const previous = { ...validMemory(), currentState: { summary: "Only stale source" } };
    const branch = [
      memoryEntry("m1", previous),
      vccCompaction("c1", "m1"),
      // Orphan candidate must not leak into the request even though it is newest.
      memoryEntry("m2", { ...validMemory(), currentState: { summary: "Uncommitted candidate" } }),
    ];
    let body: any;
    await runWithResponse(validMemory(), branch, (captured) => { body = captured; });
    expect(body.messages[1].content).toContain("Only stale source");
    expect(body.messages[1].content).not.toContain("Uncommitted candidate");
  });
});
