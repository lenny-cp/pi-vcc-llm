import { expect, test } from "bun:test";
import { recallCheckpointSources, renderPreviousSemanticMemory, runSemanticCompaction, SEMANTIC_MEMORY_CUSTOM_TYPE } from "../src/semantic/memory";
import { emptySemanticMemory } from "../src/semantic/schema";
import { registerRecallTool } from "../src/tools/recall";
import { registerVccRecallCommand } from "../src/commands/vcc-recall";

const msg = (id: string, content: string, role = "user") => ({ type: "message", id, message: { role, content } });
const branch = [
  msg("u1", "Keep Mistral loaded. Use German for this session."),
  msg("a1", "Deploy now.", "assistant"),
  msg("u2", "Do not deploy now."),
];
const rules = [
  { entryId: "u1", scope: "task", text: "Keep Mistral loaded." },
  { entryId: "u1", scope: "session", text: "Use German for this session." },
];
const base = {
  ...emptySemanticMemory(), goals: [{ id: "g1", text: "Check VCC", status: "active", evidenceEntryIds: ["u1"] }],
};
const delta = { add: [], release: [] };
const simulate = (entries: any[], changes: unknown = delta, data: object = base, visible = entries, enabled = true) =>
  runSemanticCompaction({
    settings: {
      enabled: true, lifecycle: enabled, maxAttempts: 1, endpoint: "http://localhost/v1/chat/completions",
      apiKey: "", timeoutMs: 5000, maxInputChars: 80000, maxOutputTokens: 2000, temperature: 0.1,
      disableThinking: true, includeToolMetadata: true, maxThinkingChars: 0, maxToolOutputChars: 0,
      failureMode: "vcc-only",
    },
    branchEntries: entries,
    sources: visible.filter(e => e.type === "message").map(e => ({ entryId: e.id, message: e.message })),
    fetchImpl: async (_, init) => {
      const body = JSON.parse(String(init?.body));
      expect(Boolean(body.response_format.json_schema.schema.properties.changes)).toBe(enabled);
      const content = JSON.stringify(enabled ? { ...data, changes } : data);
      return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
    },
  });
const committed = (pass: Awaited<ReturnType<typeof simulate>>) => [
  ...branch,
  { id: "m", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: pass.memory },
  { id: "c", type: "compaction", parentId: "m", details: {
    compactor: "pi-vcc", report: { schemaVersion: 1, semantic: { status: "success" } }, lifecycle: pass.lifecycle,
  } },
];
const initial = () => simulate(branch, { ...delta, add: rules });

test("50 linked snapshots keep historical work searchable without restoring it as current", async () => {
  const first = await initial();
  const history: any[] = committed(first);
  for (let i = 2; i <= 50; i++) {
    history.push({ id: "m" + i, type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE,
      data: { ...base, goals: [{ ...base.goals[0], text: "Task " + i }] } });
    history.push({ id: "c" + i, parentId: "m" + i, type: "compaction",
      details: { compactor: "pi-vcc", semanticCompaction: { status: "success" } } });
  }
  history.push({ id: "orphan", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE,
    data: { ...base, findings: [{ id: "secret", text: "orphan text" }] } });
  expect(recallCheckpointSources(history, "history:5")).toContain("at:c ");
  expect(recallCheckpointSources(history, "history:1:orphan")).toContain("0 matches");
  expect(recallCheckpointSources(history, "history:1:VCC")).toContain("1 matches");
  expect(recallCheckpointSources(history, "memory")).toContain("Task 50");
  expect(recallCheckpointSources(history, "memory")).not.toContain("Check VCC");
  expect(recallCheckpointSources(history, "at:c")).toContain("may be outdated");
  expect(recallCheckpointSources(history, "at:c:" + first.memory.goals[0].id)).toContain("Keep Mistral");
  expect(recallCheckpointSources(history, "at:c2:list")).toContain("Task 2");
});

test("selective recall is bounded, branch-local and ignores forged source links", async () => {
  const pass = await initial();
  const entries = committed(pass);
  const key = pass.memory.goals[0].id;
  pass.lifecycle!.sources[0].references.push({ entryId: "foreign", role: "user" });
  const ctx = { sessionManager: { getBranch: () => entries } };
  let execute: any, handler: any, output: any;
  const pi = {
    registerTool: (tool: any) => { execute = tool.execute; },
    registerCommand: (_: string, command: any) => { handler = command.handler; },
    sendMessage: (msg: any, opts: any) => { output = { ...msg, ...opts }; },
  } as any;
  registerRecallTool(pi);
  registerVccRecallCommand(pi);
  await handler("source:list", ctx);
  expect(output.content).toContain(key);
  expect(output.triggerTurn).toBe(false);
  const recall = async (params: object) => (await execute("", params, undefined, undefined, ctx)).content[0].text;
  expect(await recall({ source: key })).toContain("Keep Mistral loaded.");
  expect(await recall({ source: key })).not.toContain("foreign");
  expect(await recall({ source: key, scope: "all" })).toContain("alone");
  expect(await recall({ source: "foreign" })).toContain("No linked source");
  entries.pop();
  expect(await recall({ source: key })).toContain("No committed");
});

test("source excerpts contain text only, including for large assistant messages", async () => {
  const pass = await simulate(branch, delta, { ...base, currentState: { summary: "Check", evidenceEntryIds: ["a1"] } });
  const entries: any[] = committed(pass);
  entries[1] = { ...entries[1], message: { role: "assistant", content: [
    { type: "thinking", thinking: "PRIVATE" }, { type: "text", text: "x".repeat(900) + "TAIL" },
  ] } };
  let execute: any;
  registerRecallTool({ registerTool: (tool: any) => { execute = tool.execute; } } as any);
  const result = await execute("", { source: "state" }, undefined, undefined, { sessionManager: { getBranch: () => entries } });
  const output = result.content[0].text;
  expect(output).toContain('"truncated":true');
  expect(output).not.toContain("PRIVATE");
  expect(output).not.toContain("TAIL");
});

test("category and content determine identity across renumbering, status changes and reused model IDs", async () => {
  const first = await initial();
  const next = msg("u3", "Continue.");
  const second = await simulate([...committed(first), next], delta, { ...base, goals: [
    { id: "new", text: "Check  VCC", status: "completed" },
    { id: "new", text: "Other", status: "active" },
  ], findings: [{ id: "new", text: "Check VCC" }] }, [next]);
  expect(second.memory.goals).toHaveLength(2);
  expect(second.memory.goals[0].id).toBe(first.memory.goals[0].id);
  expect(second.memory.goals[0].evidenceEntryIds).toEqual(["u1"]);
  expect(second.memory.goals[1].id).not.toBe(first.memory.goals[0].id);
  expect(second.memory.findings[0].id).not.toBe(first.memory.goals[0].id);
  expect(second.lifecycle?.constraints).toEqual(first.lifecycle!.constraints);
  expect(second.lifecycle?.sources[0].references).toEqual([{ entryId: "u1", role: "user" }]);
});

test("task switch expires task rules only and a later user release removes a session rule", async () => {
  const first = await initial();
  const next = msg("u3", "Switch to reporting.");
  const second = await simulate([...committed(first), next], {
    ...delta, taskStart: { entryId: "u3", text: next.message.content },
  });
  expect(second.lifecycle?.expired).toEqual([first.lifecycle!.constraints[0].id]);
  expect(second.lifecycle?.constraints).toEqual([first.lifecycle!.constraints[1]]);
  expect(second.rendered).not.toContain("Keep Mistral");
  const release = msg("u4", "Stop using German.");
  const third = await simulate([...committed(first), release], {
    ...delta, release: [{ id: first.lifecycle!.constraints[1].id, entryId: "u4", text: release.message.content }],
  });
  expect(third.lifecycle?.constraints).toEqual([first.lifecycle!.constraints[0]]);
  expect(third.lifecycle?.released).toHaveLength(1);
});

test("stale rendering follows the linked checkpoint and ignores orphan memory", async () => {
  const first = await initial();
  const history = committed(first);
  expect(renderPreviousSemanticMemory(history, true)).toContain("Keep Mistral");
  expect(renderPreviousSemanticMemory(history, true)).toContain("may be outdated");
  expect(renderPreviousSemanticMemory(history, false)).not.toContain("Keep Mistral");
  expect(renderPreviousSemanticMemory(history.slice(0, -1), true)).toBe("");
  expect(renderPreviousSemanticMemory(history.slice(1), true)).toBe("");
});

test("unsupported, partial, off-branch and old user instructions fail closed", async () => {
  const history = committed(await initial());
  for (const changes of [
    { ...delta, add: [{ scope: "task", entryId: "a1", text: "Deploy now." }] },
    { ...delta, add: [{ scope: "task", entryId: "u2", text: "deploy now." }] },
    { ...delta, add: [{ ...rules[0], entryId: "sibling" }] },
    { ...delta, taskStart: { entryId: "u1", text: "Wrong." } },
    { ...delta, release: [{ id: "unknown", entryId: "u2", text: "Do not deploy now." }] },
    { add: [] },
  ]) await expect(simulate(branch, changes)).rejects.toMatchObject({ code: "schema-validation" });
  await expect(simulate(history, { ...delta, add: rules })).rejects.toMatchObject({ code: "schema-validation" });
  await expect(simulate(branch, { ...delta, add: rules }, base, [branch[1]])).rejects.toMatchObject({ code: "schema-validation" });
});

test("source index excludes unselected or foreign evidence and filters unsupported preferences", async () => {
  const pass = await simulate(branch, delta, {
    ...base, preferences: [
      { id: "p1", text: "Deploy", evidenceEntryIds: ["a1", "foreign", "u2"] },
      { id: "p2", text: "German", evidenceEntryIds: ["a1", "u1"] },
    ], findings: [{ id: "f1", text: "Possible release", evidenceEntryIds: ["a1", "u2", "foreign"] }],
  }, branch.slice(0, 2));
  expect(pass.memory.preferences.map(p => p.text)).toEqual(["German"]);
  expect(pass.memory.preferences[0].evidenceEntryIds).toEqual(["u1"]);
  expect(pass.lifecycle?.sources.find(r => r.category === "findings")?.references)
    .toEqual([{ entryId: "a1", role: "assistant" }]);
  expect(JSON.stringify(pass.lifecycle?.sources)).not.toContain("Deploy");
});

test("legacy mode preserves model IDs and the old response schema", async () => {
  const pass = await simulate(branch, delta, base, branch, false);
  expect(pass.memory.goals[0].id).toBe("g1");
  expect(pass.lifecycle).toBeUndefined();
});

test("overflow cannot evict existing constraints or replace the last successful state", async () => {
  const first = await initial();
  const extra = Array.from({ length: 5 }, (_, i) => msg("extra" + i, "Rule " + i + "."));
  const entries = [...committed(first), ...extra];
  const add = extra.map(e => ({ entryId: e.id, scope: "task", text: e.message.content }));
  await expect(simulate(entries, { ...delta, add })).rejects.toMatchObject({ code: "schema-validation" });
  expect(renderPreviousSemanticMemory(entries, true)).toContain("Keep Mistral loaded.");
  expect(renderPreviousSemanticMemory(entries, true)).not.toContain("Rule 0.");
});

test("conflicting statuses for the same statement fail instead of picking an arbitrary winner", async () => {
  await expect(simulate(branch, delta, {
    ...base, goals: [...base.goals, { id: "g2", text: "Check VCC", status: "completed" }],
  })).rejects.toMatchObject({ code: "schema-validation" });
});

test("an E03 checkpoint can seed E04 without rewriting its payload", async () => {
  const old = await simulate(branch, delta, base, branch, false);
  const next = msg("u3", "Continue.");
  const result = await simulate([...committed(old), next], delta, {
    ...base, goals: [{ id: "renumbered", text: "Check VCC", status: "active" }],
  }, [next]);
  expect(result.memory.goals[0].evidenceEntryIds).toEqual(["u1"]);
  expect(result.lifecycle?.constraints).toEqual([]);
  expect(old.memory.goals[0].id).toBe("g1");
});
