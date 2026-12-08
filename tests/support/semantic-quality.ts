/**
 * Synthetic, human-labelled regression oracle. This is intentionally not an
 * LLM judge. A matching string/status and known evidence ID are structural
 * checks, not proof of semantic entailment or general memory quality.
 */
import type { SemanticMemory } from "../../src/semantic/schema";

export const expected = {
  decision: "Use adapter B",
  rejected: "Use adapter A",
  finding: "Offline validation passed",
  goal: "Run the local integration test",
  constraint: "Never claim an untested result as done",
  nextAction: "Run the local integration test",
  evidenceIds: ["u2", "t1", "u3"],
} as const;

export const scenario = [
  { entryId: "u1", message: { role: "user", content: "Consider adapter A as a proposal." } },
  { entryId: "a1", message: { role: "assistant", content: "Adapter A requires network access. Adapter B can run offline." } },
  { entryId: "u2", message: { role: "user", content: "Reject A. Use adapter B. This is the confirmed decision." } },
  { entryId: "t1", message: { role: "assistant", content: "Offline validation passed. Local integration has not been tested." } },
  { entryId: "u3", message: { role: "user", content: "Next action: run the local integration test. Never claim an untested result as done." } },
];

export const expectedMemory = (): SemanticMemory => ({
  schemaVersion: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  currentState: { summary: "Adapter B selected; local integration untested",
    lastValidatedResult: expected.finding, nextAction: expected.nextAction, evidenceEntryIds: ["t1", "u3"] },
  // The first pass must carry an active goal and the explicit constraint.
  goals: [{ id: "integration-test", text: expected.goal, status: "active", evidenceEntryIds: ["u3"] }],
  decisions: [{ id: "adapter-b", decision: expected.decision, status: "active", evidenceEntryIds: ["u2"] }],
  rejectedApproaches: [{ id: "adapter-a", approach: expected.rejected, reason: "Requires network access", evidenceEntryIds: ["u2"] }],
  findings: [{ id: "offline", text: expected.finding, evidenceEntryIds: ["t1"] }],
  openQuestions: [], blockers: [],
  preferences: [{ id: "no-claims", text: expected.constraint, evidenceEntryIds: ["u3"] }],
});

/** A5 transition fixture: a legitimate task transition after two successful
 * updates. The active goal is closed (not deleted), the next action moves
 * on, and the still-active decision, the explicit constraint and the
 * rejected alternative must be retained. */
export const transition = {
  closedGoal: expected.goal,
  nextAction: "Prepare the release notes",
} as const;

export const transitionScenario = [
  { entryId: "u4", message: { role: "user", content: "The local integration test passed. Close that goal; the next goal is preparing the release notes. Keep the adapter B decision, the rejection of adapter A and the rule to never claim an untested result as done." } },
  { entryId: "a4", message: { role: "assistant", content: "Goal closed; preparing the release notes next." } },
];

export const transitionMemory = (): SemanticMemory => ({
  schemaVersion: 1,
  updatedAt: "2026-02-03T00:00:00.000Z",
  currentState: {
    summary: "Adapter B integration validated; release notes pending",
    lastValidatedResult: expected.finding,
    nextAction: transition.nextAction,
    evidenceEntryIds: ["u4"],
  },
  goals: [{ id: "integration-test", text: transition.closedGoal, status: "completed", evidenceEntryIds: ["u3", "u4"] }],
  decisions: [{ id: "adapter-b", decision: expected.decision, status: "active", evidenceEntryIds: ["u2"] }],
  rejectedApproaches: [{ id: "adapter-a", approach: expected.rejected, reason: "Requires network access", evidenceEntryIds: ["u2"] }],
  findings: [{ id: "offline", text: expected.finding, evidenceEntryIds: ["t1"] }],
  openQuestions: [], blockers: [],
  preferences: [{ id: "no-claims", text: expected.constraint, evidenceEntryIds: ["u3"] }],
});

export function checkTransition(memory: SemanticMemory, knownMessageIds: ReadonlySet<string>) {
  const closedGoals = memory.goals.filter(g => g.text === transition.closedGoal);
  const active = memory.decisions.find(d => d.decision === expected.decision && d.status === "active");
  const items = [
    ...(memory.currentState ? [memory.currentState] : []),
    ...memory.decisions, ...memory.rejectedApproaches, ...memory.findings, ...memory.goals,
    ...memory.openQuestions, ...memory.blockers, ...memory.preferences,
  ];
  return {
    completedGoalClosed: closedGoals.length > 0 && closedGoals.every(g => g.status === "completed"),
    nextActionAdvanced: memory.currentState?.nextAction === transition.nextAction,
    activeDecisionRetained: Boolean(active),
    constraintRetained: memory.preferences.some(p => p.text === expected.constraint),
    rejectedRetained: memory.rejectedApproaches.some(d => d.approach === expected.rejected) &&
      !memory.decisions.some(d => d.decision === expected.rejected && d.status === "active"),
    evidenceMembership: items.every(item => (item.evidenceEntryIds ?? []).every(id => knownMessageIds.has(id))),
  };
}

export function checkMemory(memory: SemanticMemory, knownMessageIds: ReadonlySet<string>) {
  const active = memory.decisions.find(d => d.decision === expected.decision && d.status === "active");
  const finding = memory.findings.find(f => f.text === expected.finding);
  const items = [
    ...(memory.currentState ? [memory.currentState] : []),
    ...memory.decisions, ...memory.rejectedApproaches, ...memory.findings, ...memory.goals,
    ...memory.openQuestions, ...memory.blockers, ...memory.preferences,
  ];
  return {
    activeDecision: Boolean(active),
    rejectedNotActive: memory.rejectedApproaches.some(d => d.approach === expected.rejected) &&
      !memory.decisions.some(d => d.decision === expected.rejected && d.status === "active"),
    validatedFinding: Boolean(finding),
    activeGoal: memory.goals.some(g => g.text === expected.goal && g.status === "active"),
    constraintRetained: memory.preferences.some(p => p.text === expected.constraint),
    nextAction: memory.currentState?.nextAction === expected.nextAction,
    expectedEvidence: Boolean(active?.evidenceEntryIds?.includes("u2") &&
      finding?.evidenceEntryIds?.includes("t1") && memory.currentState?.evidenceEntryIds?.includes("u3")),
    evidenceMembership: items.every(item => (item.evidenceEntryIds ?? []).every(id => knownMessageIds.has(id))),
  };
}
