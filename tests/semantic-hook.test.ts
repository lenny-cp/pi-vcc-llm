import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "os";
import { join } from "path";
import { compactionNotice } from "../src/core/compaction-status";
import {
  PI_VCC_COMPACT_INSTRUCTION,
  registerBeforeCompactHook,
} from "../src/hooks/before-compact";
import {
  SEMANTIC_MEMORY_CUSTOM_TYPE,
} from "../src/semantic/memory";

const SEMANTIC_SUMMARY_MARKER = "<!-- pi-vcc-semantic:v1 -->";

let directory: string;
let configPath: string;
// A real local endpoint: the client posts through node:http, not global fetch.
let server: Server;
let endpoint: string;
let requests = 0;
let respond: (body: any) => unknown;
const reply = (content: string) => () => ({ choices: [{ message: { content } }] });

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "pi-vcc-semantic-hook-"));
  configPath = join(directory, "pi-vcc-config.json");
  process.env.PI_VCC_CONFIG_PATH = configPath;
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      requests++;
      const body = respond(JSON.parse(raw));
    res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});

afterEach(() => {
  requests = 0;
});

afterAll(() => {
  delete process.env.PI_VCC_CONFIG_PATH;
  server.close();
  rmSync(directory, { recursive: true, force: true });
});

const messages = () => [
  { id: "u1", type: "message", message: { role: "user", content: "I propose approach A." } },
  { id: "a1", type: "message", message: { role: "assistant", content: "Approach B may be safer." } },
  { id: "u2", type: "message", message: { role: "user", content: "Use approach B. That is the decision." } },
  { id: "a2", type: "message", message: { role: "assistant", content: "Implementing B." } },
  { id: "u3", type: "message", message: { role: "user", content: "Continue." } },
];

const event = (branchEntries = messages(), previousSummary?: string, signal?: AbortSignal) => ({
  type: "session_before_compact",
  customInstructions: PI_VCC_COMPACT_INSTRUCTION,
  branchEntries,
  preparation: {
    previousSummary,
    fileOps: { read: [], written: [], edited: [] },
    tokensBefore: 1000,
  },
  signal: signal ?? new AbortController().signal,
});

// Lifecycle-verified fixture: a persisted VCC compaction claims its semantic
// memory entry as the direct parent, which is the only proven Last-Known-Good
// link since E03-A. An unlinked custom entry is an orphan candidate.
const linkedMemoryBranch = (data: unknown = semanticResponse) => [
  ...messages().slice(0, 2),
  { id: "semantic-1", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data },
  {
    id: "compaction-1",
    type: "compaction",
    parentId: "semantic-1",
    summary: "deterministic summary",
    details: {
      compactor: "pi-vcc",
      version: 1,
      report: { schemaVersion: 1, semantic: { status: "success" } },
      semanticCompaction: { status: "success", durationMs: 5 },
    },
  },
  ...messages().slice(2),
];

const createMock = (options?: { appendThrows?: boolean; model?: Record<string, unknown> }) => {
  let handler: ((event: any, ctx: any) => any) | undefined;
  const appended: Array<{ customType: string; data: unknown }> = [];
  const notifications: Array<{ message: string; level: string }> = [];
  const pi = {
    on: (name: string, next: (event: any, ctx: any) => any) => {
      if (name === "session_before_compact") handler = next;
    },
    appendEntry: (customType: string, data: unknown) => {
      if (options?.appendThrows) throw new Error("disk contained a secret");
      appended.push({ customType, data });
    },
  } as any;
  registerBeforeCompactHook(pi);
  const ctx = {
    model: {
      id: "active-test-model",
      contextWindow: 100000,
      maxTokens: 10000,
      ...options?.model,
    },
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
    },
  };
  return {
    invoke: (input = event()) => handler!(input, ctx),
    appended,
    notifications,
  };
};

const writeConfig = (semanticCompaction: Record<string, unknown>) => {
  writeFileSync(configPath, JSON.stringify({
    overrideDefaultCompaction: true,
    debug: false,
    semanticCompaction: { endpoint, ...semanticCompaction },
  }));
};

const semanticResponse = {
  schemaVersion: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  goals: [],
  findings: [],
  decisions: [{
    id: "decision-b",
    decision: "Use approach B",
    rationale: "The user explicitly selected it",
    status: "active",
    evidenceEntryIds: ["u2"],
  }],
  rejectedApproaches: [{
    id: "rejected-a",
    approach: "Approach A",
    reason: "It was proposed but not selected",
    evidenceEntryIds: ["u1"],
  }],
  openQuestions: [],
  blockers: [],
  preferences: [],
};

describe("semantic compaction hook integration", () => {
  test("E04 persists the lifecycle beside the report and keeps the v1 memory parent", async () => {
    writeConfig({ enabled: true, lifecycle: true });
    respond = reply(JSON.stringify({ ...semanticResponse, changes: {
      add: [{ scope: "task", text: "Use approach B.", entryId: "u2" }], release: [],
    } }));
    const mock = createMock();
    const { compaction } = await mock.invoke();
    expect(compaction.details.lifecycle.constraints[0].entryId).toBe("u2");
    expect(compaction.details.report.semantic.memory).toBe("fresh");
    expect(compaction.summary).toContain("[task, user u2] Use approach B.");
    expect(mock.appended).toHaveLength(1);
    expect(mock.appended[0].customType).toBe(SEMANTIC_MEMORY_CUSTOM_TYPE);
    expect(mock.appended[0].data).not.toHaveProperty("changes");
    expect(mock.appended[0].data).not.toHaveProperty("lifecycle");
  });

  test("disabled mode stays synchronous and performs no semantic side effects", () => {
    writeConfig({ enabled: false });
    respond = reply("must not run");
    const mock = createMock();
    const result = mock.invoke();
    expect(result).not.toBeInstanceOf(Promise);
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    expect(requests).toBe(0);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.details.report).toMatchObject({
      schemaVersion: 1, stage: "prepared", mode: "deterministic",
      triggerHint: "explicit-vcc", tokensBefore: 1000, tokensAfter: null,
      summaryChars: result.compaction.summary.length,
      semantic: { status: "disabled", memory: "none", httpRequests: 0 },
    });
  });

  test("invalid managed route performs no HTTP request and preserves deterministic summary", async () => {
    writeConfig({ enabled: true });
    respond = reply(JSON.stringify(semanticResponse));
    const mock = createMock({ model: {
      provider: "local-inference-manager",
      api: "openai-completions",
      baseUrl: "http://host.microsandbox.internal:9876/v1",
    } });
    const result = await mock.invoke();
    expect(requests).toBe(0);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    expect(result.compaction.summary.length).toBeGreaterThan(0);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      model: "active-test-model",
      failureCode: "endpoint-policy",
    });
  });

  test("invalid managed route keeps previous memory without contacting fallback", async () => {
    writeConfig({ enabled: true });
    respond = reply(JSON.stringify(semanticResponse));
    const mock = createMock({ model: {
      provider: "local-inference-manager",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
    } });
    const result = await mock.invoke(event(linkedMemoryBranch()));
    expect(requests).toBe(0);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.summary).toContain("[active] Decision: Use approach B");
    expect(result.compaction.details.semanticCompaction.failureCode).toBe("endpoint-policy");
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed", failureCode: "endpoint-policy", memory: "stale", httpRequests: 0,
    });
  });

  test("appends validated B-active memory and deterministic Markdown", async () => {
    writeConfig({ enabled: true });
    let requestBody: any;
    respond = (body) => {
      requestBody = body;
      return reply(JSON.stringify(semanticResponse))();
    };

    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBody.model).toBe("active-test-model");
    expect(requestBody.response_format.type).toBe("json_schema");
    expect(requestBody.response_format.json_schema.strict).toBe(true);
    expect(requestBody.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(requestBody.messages[1].content).toContain("Use approach B. That is the decision.");
    // The kept tail (u3) informs the current state too.
    expect(requestBody.messages[1].content).toContain("Continue.");
    expect(result.compaction.summary).toContain(SEMANTIC_SUMMARY_MARKER);
    expect(result.compaction.summary.startsWith(SEMANTIC_SUMMARY_MARKER)).toBe(true);
    expect(result.compaction.summary).toContain("[active] Decision: Use approach B");
    expect(result.compaction.summary).not.toContain("[active] Decision: Approach A");
    expect(mock.appended).toHaveLength(1);
    expect(mock.appended[0].customType).toBe(SEMANTIC_MEMORY_CUSTOM_TYPE);
    expect((mock.appended[0].data as any).decisions[0].status).toBe("active");
    expect(result.compaction.details.report).toMatchObject({
      mode: "hybrid", summaryChars: result.compaction.summary.length, tokensAfter: null,
      semantic: { status: "success", memory: "fresh", httpRequests: null, schemaRepair: false },
    });
    expect(JSON.stringify(result.compaction.details.report)).not.toContain("Use approach B");
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "success",
      model: "active-test-model",
    });
  });

  test("invalid model JSON fails open without persisting or exposing response text", async () => {
    writeConfig({ enabled: true });
    respond = reply("SECRET invalid markdown");
    const mock = createMock();
    const result = await mock.invoke();
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    expect(mock.appended).toHaveLength(0);
    expect(mock.notifications).toHaveLength(0); // No status before persistence.
    const notice = compactionNotice([{ ...result.compaction, type: "compaction" }])!;
    expect(notice.tone).toBe("error");
    expect(notice.text).toContain("invalid-json no memory");
    expect(notice.text).not.toContain("SECRET");
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "invalid-json",
      model: "active-test-model",
    });
  });

  test("failed pass keeps the last persisted memory, marked as stale", async () => {
    writeConfig({ enabled: true });
    respond = reply("SECRET invalid markdown");
    const mock = createMock();
    const result = await mock.invoke(event(linkedMemoryBranch()));
    expect(result.compaction.summary.startsWith(SEMANTIC_SUMMARY_MARKER)).toBe(true);
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.summary).toContain("[active] Decision: Use approach B");
    expect(result.compaction.summary).not.toContain("SECRET");
    expect(mock.appended).toHaveLength(0);
    expect(compactionNotice([{ ...result.compaction, type: "compaction" }])?.text).toContain("invalid-json stale");
    expect(result.compaction.details.semanticCompaction).toMatchObject({ status: "failed" });
  });

  test("persistence failure discards the semantic suffix and fails open", async () => {
    writeConfig({ enabled: true });
    respond = reply(JSON.stringify(semanticResponse));
    const mock = createMock({ appendThrows: true });
    const result = await mock.invoke();
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    const notice = compactionNotice([{ ...result.compaction, type: "compaction" }])!;
    expect(notice.text).toContain("persistence no memory");
    expect(notice.text).not.toContain("secret");
  });

  test("replaces rather than stacks the semantic suffix across compactions", async () => {
    writeConfig({ enabled: true });
    respond = reply(JSON.stringify(semanticResponse));
    const first = createMock();
    const firstResult = await first.invoke();
    const priorState = first.appended[0].data;

    const second = createMock();
    const secondResult = await second.invoke(event(
      linkedMemoryBranch(priorState),
      firstResult.compaction.summary,
    ));
    expect(
      secondResult.compaction.summary.split(SEMANTIC_SUMMARY_MARKER).length - 1,
    ).toBe(1);
  });

  test("does not take over a pi-core compaction when override is false", () => {
    writeFileSync(configPath, JSON.stringify({
      overrideDefaultCompaction: false,
      semanticCompaction: { enabled: true },
    }));
    const mock = createMock();
    const coreEvent = { ...event(), customInstructions: undefined };
    expect(mock.invoke(coreEvent)).toBeUndefined();
    expect(mock.appended).toHaveLength(0);
  });
});


describe("semantic transport failure retains operational memory", () => {
  test("oversized completion falls back without persisting replacement state", async () => {
    writeConfig({ enabled: true });
    respond = reply("x".repeat(4 * 1024 * 1024));
    const mock = createMock();
    const result = await mock.invoke(event(linkedMemoryBranch()));
    expect(requests).toBe(1);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed", failureCode: "response-too-large", memory: "stale", httpRequests: null,
    });
  });
});

describe("E03-A hook-level integrity (empty candidate, abort, orphans)", () => {
  test("empty repaired candidate is rejected as empty-candidate and never appended", async () => {
    // E02-C02 at the hook boundary: HTTP 200 with content that repairs to an
    // empty object. The pass must fail with empty-candidate, keep the Last
    // Known Good memory (marked stale) and never emit the legacy "empty" status.
    writeConfig({ enabled: true });
    respond = reply("{}");
    const mock = createMock();
    const result = await mock.invoke(event(linkedMemoryBranch()));
    expect(requests).toBe(1);
    expect(mock.appended).toHaveLength(0);
    // The retained Last Known Good memory renders with the semantic marker
    // but marked stale; the rejected candidate contributes nothing new.
    expect(result.compaction.summary).toContain(SEMANTIC_SUMMARY_MARKER);
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.summary).toContain("[active] Decision: Use approach B");
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed", failureCode: "empty-candidate",
    });
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed", failureCode: "empty-candidate", memory: "stale", httpRequests: null,
    });
    expect(compactionNotice([{ ...result.compaction, type: "compaction" }])?.text).toContain("empty-candidate stale");
  });

  test("abort during the semantic request appends no orphan candidate", async () => {
    // The candidate must not reach persistence once cancellation lands; the
    // Last Known Good memory stays intact and is rendered as stale.
    writeConfig({ enabled: true });
    const controller = new AbortController();
    respond = () => {
      controller.abort();
      return reply(JSON.stringify(semanticResponse))();
    };
    const mock = createMock();
    const result = await mock.invoke(event(linkedMemoryBranch(), undefined, controller.signal));
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.summary).toContain("[active] Decision: Use approach B");
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed", failureCode: "aborted",
    });
  });

  test("an orphan custom entry is never rendered as previous memory", async () => {
    // Pre-E03-A data can contain a memory that no committed compaction
    // claims (e.g. a crashed run appended it). Such an orphan must not leak
    // into stale rendering or the semantic request.
    writeConfig({ enabled: true });
    respond = reply("SECRET invalid markdown");
    const mock = createMock();
    const result = await mock.invoke(event([
      ...messages(),
      { id: "orphan", type: "custom", customType: SEMANTIC_MEMORY_CUSTOM_TYPE, data: semanticResponse },
    ]));
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).not.toContain("may be outdated");
    // The deterministic summary quotes raw turns; the semantic rendering
    // format must not appear for an unproven orphan memory.
    expect(result.compaction.summary).not.toContain("[active] Decision");
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed", memory: "none",
    });
  });
});
