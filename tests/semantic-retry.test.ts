// E03-B/C: bounded retry (maxAttempts 1|2), attempt telemetry and candidate
// dispositions at the hook boundary. Every scenario runs against a real local
// HTTP server so dispatch counts are observed, not inferred.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "os";
import { join } from "path";
import {
  PI_VCC_COMPACT_INSTRUCTION,
  registerBeforeCompactHook,
} from "../src/hooks/before-compact";
import { SEMANTIC_MEMORY_CUSTOM_TYPE, runSemanticCompaction, semanticFailureCode } from "../src/semantic/memory";
import { readSemanticAttempts } from "../src/core/compaction-report";

const SEMANTIC_SUMMARY_MARKER = "<!-- pi-vcc-semantic:v1 -->";

let directory: string;
let configPath: string;
let server: Server;
let endpoint: string;
let requestBodies: any[] = [];
// Responder per dispatched request index: status + JSON body.
interface FauxReply { status?: number; body: unknown }
let respond: (body: any, requestIndex: number) => FauxReply | Promise<FauxReply>;

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "pi-vcc-semantic-retry-"));
  configPath = join(directory, "pi-vcc-config.json");
  process.env.PI_VCC_CONFIG_PATH = configPath;
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      void (async () => {
        const index = requestBodies.length;
        requestBodies.push(JSON.parse(raw));
        try {
          const { status = 200, body } = await respond(JSON.parse(raw), index);
          res.statusCode = status;
          res.end(JSON.stringify(body));
        } catch {
          // An aborted client may destroy the socket before the reply lands.
        }
      })();
    });
    res.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});

afterEach(() => {
  requestBodies = [];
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
];

const event = (signal?: AbortSignal) => ({
  type: "session_before_compact",
  customInstructions: PI_VCC_COMPACT_INSTRUCTION,
  branchEntries: messages(),
  preparation: {
    previousSummary: undefined,
    fileOps: { read: [], written: [], edited: [] },
    tokensBefore: 1000,
  },
  signal: signal ?? new AbortController().signal,
});

const eventWith = (branchEntries: unknown[], signal?: AbortSignal) => ({
  ...event(signal),
  branchEntries,
});

// A proven Last Known Good fixture: a persisted VCC compaction whose report
// proves a semantic success and that directly parents a parseable memory
// entry. Used by the R07 exhaustion controls.
const lkgBranchEntries = () => [
  messages()[0],
  messages()[1],
  {
    type: "custom",
    id: "mem-lkg",
    customType: SEMANTIC_MEMORY_CUSTOM_TYPE,
    data: validMemory({
      decisions: [{
        id: "decision-lkg",
        decision: "Keep approach A as the fallback decision",
        rationale: "Recorded by an earlier proven compaction",
        status: "active",
        evidenceEntryIds: ["u2"],
      }],
    }),
  },
  {
    type: "compaction",
    id: "comp-lkg",
    parentId: "mem-lkg",
    // Live-view anchor: the kept tail starts at u2, so the branch keeps
    // enough live messages after the recorded compaction for the hook cut.
    firstKeptEntryId: "u2",
    details: {
      compactor: "pi-vcc",
      report: {
        schemaVersion: 1,
        mode: "hybrid",
        semantic: { status: "success", memory: "fresh", failureCode: null },
      },
    },
  },
  ...messages().slice(2),
  { id: "u3", type: "message", message: { role: "user", content: "Reconsider the fallback decision." } },
  { id: "a3", type: "message", message: { role: "assistant", content: "Re-evaluating approach A." } },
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
      if (options?.appendThrows) throw new Error("disk error");
      appended.push({ customType, data });
    },
  } as any;
  registerBeforeCompactHook(pi);
  const ctx = {
    model: { id: "active-test-model", contextWindow: 100000, maxTokens: 10000, ...options?.model },
    ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
  };
  return { invoke: (input = event()) => handler!(input, ctx), appended, notifications };
};

const writeConfig = (semanticCompaction: Record<string, unknown>) => {
  writeFileSync(configPath, JSON.stringify({
    overrideDefaultCompaction: true,
    debug: false,
    semanticCompaction: { endpoint, ...semanticCompaction },
  }));
};

const validMemory = (overrides: Record<string, unknown> = {}) => ({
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
  rejectedApproaches: [],
  openQuestions: [],
  blockers: [],
  preferences: [],
  ...overrides,
});

const completion = (content: unknown, extra: Record<string, unknown> = {}) => ({
  choices: [{
    finish_reason: "stop",
    message: { content: typeof content === "string" ? content : JSON.stringify(content) },
    ...extra,
  }],
  usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
});

const usageOnly = (counts: Record<string, unknown> | null) => ({
  choices: [{ finish_reason: "stop", message: { content: JSON.stringify(validMemory()) } }],
  ...(counts ? { usage: counts } : {}),
});

const invalid502 = (code: unknown = "structured_output_failed") => ({
  error: { code, message: "SECRET provider detail that must never be persisted" },
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("E03-B2/B3 bounded retry", () => {
  test("default maxAttempts stays 1: an eligible 502 is terminal without retry", async () => {
    writeConfig({ enabled: true });
    respond = () => ({ status: 502, body: invalid502() });
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(1);
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      requestCount: 1,
      candidateDisposition: "rejected",
    });
    expect(result.compaction.details.report.semanticAttempts!.attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "http",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
    });
  });

  test("502 structured_output_failed retries once with the identical request", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { status: 502, body: invalid502() }
      : { body: completion(validMemory()) };
    const mock = createMock();
    const result = await mock.invoke();
    // C2/B2: exactly two dispatched attempts, no hidden extra call.
    expect(requestBodies).toHaveLength(2);
    // B3: the retry rebuilds the identical request from the same previous
    // good memory; a failed candidate is never fed back.
    expect(requestBodies[1]).toEqual(requestBodies[0]);
    expect(mock.appended).toHaveLength(1);
    expect(result.compaction.summary).toContain(SEMANTIC_SUMMARY_MARKER);
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({
      schemaVersion: 1,
      requestCount: 2,
      candidateDisposition: "accepted-for-commit",
      usageComplete: false,
    });
    expect(attempts.attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "http",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
      finishReason: null,
      schemaRepair: null,
      usage: { promptTokens: null, completionTokens: null, totalTokens: null },
    });
    expect(attempts.attempts[1]).toMatchObject({
      ordinal: 2,
      outcome: "candidate-valid",
      failureCode: null,
      httpStatus: 200,
      finishReason: "stop",
      schemaRepair: false,
      usage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
    });
    // C1: the legacy field stays unfaked; the exact count lives in the extension.
    expect(result.compaction.details.report.semantic.httpRequests).toBeNull();
  });

  test("a non-allowlisted 502 is terminal and leaks no provider text", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ status: 502, body: invalid502("gateway_blowoff") });
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(1);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "http",
    });
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      requestCount: 1,
      candidateDisposition: "rejected",
    });
    expect(result.compaction.details.report.semanticAttempts!.attempts[0])
      .toMatchObject({ providerErrorCode: null, httpStatus: 502 });
    const persisted = JSON.stringify(result.compaction.details.report);
    expect(persisted).not.toContain("SECRET");
    expect(persisted).not.toContain("gateway_blowoff");
  });

  test("a 502 without the allowlisted code is terminal even with maxAttempts 2", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ status: 502, body: { error: { message: "SECRET" } } });
    const mock = createMock();
    await mock.invoke();
    expect(requestBodies).toHaveLength(1);
  });

  test("invalid-json retries once and then accepts the repaired-free candidate", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { body: completion("SECRET not json at all") }
      : { body: completion(validMemory()) };
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, candidateDisposition: "accepted-for-commit" });
    expect(attempts.attempts[0]).toMatchObject({
      outcome: "candidate-rejected",
      failureCode: "invalid-json",
      httpStatus: 200,
      schemaRepair: null,
      usage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
    });
    expect(JSON.stringify(result.compaction.details.report)).not.toContain("SECRET");
  });

  test("empty-candidate retries once; the rejected candidate is never appended", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { body: completion({}) }
      : { body: completion(validMemory()) };
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    expect(mock.appended).toHaveLength(1);
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts.attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "candidate-rejected",
      failureCode: "empty-candidate",
    });
    expect(attempts.attempts[1]).toMatchObject({ ordinal: 2, outcome: "candidate-valid" });
  });

  test("schema-validation retries once; the unrepairable candidate stays observed", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      // Valid JSON but not an object: repair cannot make it parseable.
      ? { body: { choices: [{ finish_reason: "stop", message: { content: "[1,2,3]" } }],
          usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } } }
      : { body: usageOnly({ prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 }) };
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({
      requestCount: 2,
      candidateDisposition: "accepted-for-commit",
      usageComplete: true,
    });
    expect(attempts.attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "candidate-rejected",
      failureCode: "schema-validation",
      httpStatus: 200,
      finishReason: "stop",
      schemaRepair: true,
      usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 },
    });
    expect(mock.appended).toHaveLength(1);
  });

  test("empty-response retries once without persisting the failed attempt", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { body: { choices: [{ finish_reason: "stop", message: {} }],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } } }
      : { body: usageOnly({ prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 }) };
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({
      requestCount: 2,
      candidateDisposition: "accepted-for-commit",
      usageComplete: true,
    });
    expect(attempts.attempts[0]).toMatchObject({
      outcome: "request-failed",
      failureCode: "empty-response",
      httpStatus: 200,
      finishReason: "stop",
      usage: { promptTokens: 4, completionTokens: 1, totalTokens: 5 },
    });
    expect(mock.appended).toHaveLength(1);
  });

  test("truncation stays terminal at the unchanged output budget", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    const truncatedReply = { body: { choices: [{ finish_reason: "length", message: { content: '{"decisions": [' } }] } };
    respond = () => truncatedReply;
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(1);
    // The output budget of the request is unchanged by the retry feature.
    expect(requestBodies[0].max_tokens).toBeDefined();
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "truncated",
    });
    expect(result.compaction.details.report.semanticAttempts!.attempts[0]).toMatchObject({
      outcome: "request-failed",
      failureCode: "truncated",
      finishReason: "length",
    });
  });

  test("a non-502 5xx never retries", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ status: 503, body: invalid502() });
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(1);
    expect(result.compaction.details.report.semanticAttempts!.attempts[0])
      .toMatchObject({ failureCode: "http", httpStatus: 503, providerErrorCode: "structured_output_failed" });
  });

  test("network failure is terminal and still counts as a dispatched attempt", async () => {
    // Point at a closed port: the transport is invoked (dispatched) but no
    // HTTP response exists. The attempt records null status, never a guess.
    writeFileSync(configPath, JSON.stringify({
      overrideDefaultCompaction: true,
      debug: false,
      semanticCompaction: { enabled: true, endpoint: "http://127.0.0.1:9/v1/chat/completions", maxAttempts: 2 },
    }));
    const mock = createMock();
    const result = await mock.invoke();
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "network",
    });
    expect(result.compaction.details.report.semanticAttempts!.attempts[0]).toMatchObject({
      outcome: "request-failed",
      failureCode: "network",
      httpStatus: null,
      usage: { promptTokens: null, completionTokens: null, totalTokens: null },
    });
  });

  test("attempts share one absolute deadline: no per-attempt timeout reset", async () => {
    writeConfig({ enabled: true, timeoutMs: 300, maxAttempts: 2 });
    respond = async (_body, index) => {
      if (index === 0) {
        await delay(80);
        return { status: 502, body: invalid502() };
      }
      // Longer than the REMAINING deadline (300ms shared, ~80ms spent):
      // a fresh per-attempt timer would wrongly accept this response.
      await delay(600);
      return { body: completion(validMemory()) };
    };
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "timeout",
    });
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, candidateDisposition: "rejected" });
    expect(attempts.attempts[1]).toMatchObject({ outcome: "request-failed", failureCode: "timeout" });
    expect(mock.appended).toHaveLength(0);
  });

  test("parent abort stops the sequence before a second dispatch", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    const controller = new AbortController();
    respond = (_body, index) => {
      if (index === 0) controller.abort();
      return { body: completion(validMemory()) };
    };
    const mock = createMock();
    const result = await mock.invoke(event(controller.signal));
    // An abort is terminal: no second dispatch, no appended candidate.
    expect(requestBodies).toHaveLength(1);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "aborted",
    });
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      requestCount: 1,
      candidateDisposition: "rejected",
    });
  });
});

describe("E03-B3 repair acceptance and dispositions (C1/C2)", () => {
  test("a repaired valid candidate is accepted with repair telemetry", async () => {
    writeConfig({ enabled: true });
    // Over-long preference text is truncated by the deterministic repair;
    // acceptance records the repair but never claims the repair made it true.
    respond = () => ({ body: completion(validMemory({
      preferences: [{
        id: "pref-1",
        text: "x".repeat(300),
        evidenceEntryIds: ["u1"],
      }],
    })) });
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(1);
    expect(mock.appended).toHaveLength(1);
    const appended = mock.appended[0].data as any;
    expect(appended.preferences[0].text.length).toBeLessThanOrEqual(240);
    expect(result.compaction.details.report.semanticAttempts!.attempts[0]).toMatchObject({
      outcome: "candidate-valid",
      schemaRepair: true,
      failureCode: null,
    });
    expect(result.compaction.details.report.semantic).toMatchObject({ status: "success", schemaRepair: true });
  });

  test("persistence failure after a valid candidate reports persistence-failed", async () => {
    writeConfig({ enabled: true });
    respond = () => ({ body: completion(validMemory()) });
    const mock = createMock({ appendThrows: true });
    const result = await mock.invoke();
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      requestCount: 1,
      candidateDisposition: "persistence-failed",
      usageComplete: true,
    });
    expect(result.compaction.details.report.semanticAttempts!.attempts[0])
      .toMatchObject({ outcome: "candidate-valid" });
  });

  test("endpoint-policy exits pre-dispatch: requestCount 0, no-candidate", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ body: completion(validMemory()) });
    const mock = createMock({ model: {
      provider: "local-inference-manager",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
    } });
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(0);
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      schemaVersion: 1,
      requestCount: 0,
      attempts: [],
      candidateDisposition: "no-candidate",
      // Vacuously true for zero requests.
      usageComplete: true,
    });
  });

  test("usageComplete is false when any dispatched response lacks usage", async () => {
    writeConfig({ enabled: true });
    respond = () => ({ body: usageOnly(null) });
    const mock = createMock();
    const result = await mock.invoke();
    expect(result.compaction.details.report.semanticAttempts).toMatchObject({
      requestCount: 1,
      usageComplete: false,
      candidateDisposition: "accepted-for-commit",
    });
  });

  test("usage from an error response is preserved and can complete coverage", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { status: 502, body: { ...invalid502(), usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } } }
      : { body: usageOnly({ prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 }) };
    const mock = createMock();
    const result = await mock.invoke();
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, usageComplete: true });
    // C2: usage stays preserved for failed attempts; the raw error message
    // never survives.
    expect(attempts.attempts[0]).toMatchObject({
      outcome: "request-failed",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
      usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 },
    });
    expect(JSON.stringify(attempts)).not.toContain("SECRET");
  });

  test("the extension never carries prompts, previous memory or provider text", async () => {
    writeConfig({ enabled: true });
    respond = () => ({ body: completion(validMemory()) });
    const mock = createMock();
    const result = await mock.invoke();
    const extension = JSON.stringify(result.compaction.details.report.semanticAttempts);
    expect(extension).not.toContain("Use approach B");
    expect(extension).not.toContain(endpoint);
    expect(extension).not.toContain("propose approach");
    // The extension stays contract-valid on its own.
    expect(readSemanticAttempts(result.compaction.details.report.semanticAttempts).status).toBe("valid");
  });
});
// ---------------------------------------------------------------------------
// E03-B/C.1 review hardening: R05 observed HTTP status, R06 deadline and
// observation integrity, R07 explicit retry exhaustion.
// ---------------------------------------------------------------------------

const directSettings = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  endpoint,
  apiKey: "",
  timeoutMs: 60,
  maxInputChars: 200000,
  maxOutputTokens: 4096,
  temperature: 0,
  disableThinking: true,
  includeToolMetadata: false,
  maxThinkingChars: 0,
  maxToolOutputChars: 0,
  maxAttempts: 2,
  ...overrides,
});

const directSources = () => ([
  { entryId: "u1", message: { role: "user", content: "I propose approach A." } },
  { entryId: "u2", message: { role: "user", content: "Use approach B. That is the decision." } },
] as any);

describe("E03-B/C.1 R05 observed HTTP status", () => {
  test("a successful candidate returned with a non-200 success status is recorded verbatim", async () => {
    writeConfig({ enabled: true });
    respond = () => ({ status: 201, body: completion(validMemory()) });
    const mock = createMock();
    const result = await mock.invoke();
    expect(mock.appended).toHaveLength(1);
    expect(result.compaction.summary).toContain(SEMANTIC_SUMMARY_MARKER);
    expect(result.compaction.details.report.semanticAttempts!.attempts[0]).toMatchObject({
      outcome: "candidate-valid",
      failureCode: null,
      httpStatus: 201,
    });
  });

  test("a rejected candidate returned with a non-200 success status keeps the observed status", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = (_body, index) => index === 0
      ? { status: 201, body: completion("SECRET not json at all") }
      : { status: 200, body: completion(validMemory()) };
    const mock = createMock();
    const result = await mock.invoke();
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts.attempts[0]).toMatchObject({
      outcome: "candidate-rejected",
      failureCode: "invalid-json",
      httpStatus: 201,
    });
    expect(attempts.attempts[1]).toMatchObject({ outcome: "candidate-valid", httpStatus: 200 });
  });
});

describe("E03-B/C.1 R06 absolute deadline and observation integrity", () => {
  test("deadline expiry after the response arrived is terminal and preserves observations", async () => {
    // Deterministic control: the response headers arrive immediately (status
    // 201), but the body only resolves after the shared deadline has expired
    // and the linked abort has fired. No further attempt is admitted.
    let release!: (value: unknown) => void;
    const gate = new Promise((resolve) => { release = resolve; });
    const fetchImpl = (async () => ({ ok: true, status: 201, json: () => gate })) as any;
    const running = runSemanticCompaction({
      settings: directSettings({ timeoutMs: 60 }),
      branchEntries: messages(),
      sources: directSources(),
      fetchImpl,
    });
    setTimeout(() => release(completion(validMemory())), 250);
    const error = await running.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(semanticFailureCode(error)).toBe("timeout");
    const attempts = (error as any).attempts;
    expect(attempts).toHaveLength(1);
    // R05+R06: the observed non-200 status and the attempt history survive
    // the terminal timeout; the expired deadline admits no second attempt.
    expect(attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "timeout",
      httpStatus: 201,
    });
  });

  test("a synchronous decode outlasting the delayed timer cannot admit the candidate", async () => {
    // Deterministic control for the documented limit of cancellation: a
    // multi-megabyte payload makes JSON parsing, schema validation and
    // repair run long past the deadline. The timer callback CANNOT fire
    // during synchronous JavaScript, so the acceptance boundary must detect
    // wall-clock expiry itself and refuse the candidate.
    const findings = Array.from({ length: 40000 }, (_, index) => ({
      id: `f-${index}`,
      text: `Oversized finding ${index} of the deliberately slow candidate`,
      evidenceEntryIds: [],
    }));
    const oversized = completion(JSON.stringify({
      schemaVersion: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
      goals: [],
      findings,
      decisions: [],
      rejectedApproaches: [],
      openQuestions: [],
      blockers: [],
      preferences: [],
    }));
    const fetchImpl = (async () => ({
      ok: true, status: 200, json: async () => oversized,
    })) as any;
    const running = runSemanticCompaction({
      settings: directSettings({ timeoutMs: 40 }),
      branchEntries: messages(),
      sources: directSources(),
      fetchImpl,
    });
    const error = await running.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(semanticFailureCode(error)).toBe("timeout");
    const attempts = (error as any).attempts;
    // The dispatched request produced a gate-passing candidate that was NOT
    // accepted; the observation is kept and no retry is admitted.
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      outcome: "candidate-valid",
      httpStatus: 200,
    });
  });

  test("a parent abort during the retry stops the sequence and preserves observations", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    const controller = new AbortController();
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    respond = async (_body, index) => {
      if (index === 0) return { status: 502, body: invalid502() };
      await secondGate;
      return { body: completion(validMemory()) };
    };
    const mock = createMock();
    const running = mock.invoke(event(controller.signal));
    // Wait until the retry has actually been dispatched, then abort in flight.
    for (let waited = 0; waited < 400 && requestBodies.length < 2; waited++) await delay(5);
    expect(requestBodies).toHaveLength(2);
    controller.abort();
    releaseSecond();
    const result = await running;
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "aborted",
    });
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, candidateDisposition: "rejected" });
    // R06: the first attempt's HTTP status and classification survive the
    // terminal abort; the aborted attempt records no invented status.
    expect(attempts.attempts[0]).toMatchObject({
      outcome: "request-failed",
      failureCode: "http",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
    });
    expect(attempts.attempts[1]).toMatchObject({
      outcome: "request-failed",
      failureCode: "aborted",
      httpStatus: null,
    });
  });
});

// ---------------------------------------------------------------------------
// E03-D C2 preflight: observation integrity on post-parse deadline/abort
// paths and the body-parse-failure-after-expiry classification. Deterministic
// controls with valid response usage and expiry during response processing.
// ---------------------------------------------------------------------------

describe("E03-D C2 preflight observation integrity", () => {
  test("deadline expiry during response processing preserves the parsed observations", async () => {
    // Deterministic control: the response arrives immediately (status 201),
    // but the body only resolves after the shared deadline has expired. The
    // parsed payload carries valid usage and a finish reason; the terminal
    // timeout must keep all three observations and admit no second attempt
    // even with maxAttempts 2 (the deadline has expired).
    const fetchImpl = (async () => ({
      ok: true,
      status: 201,
      json: async () => { await delay(120); return completion(validMemory()); },
    })) as any;
    const running = runSemanticCompaction({
      settings: directSettings({ timeoutMs: 30, maxAttempts: 2 }),
      branchEntries: messages(),
      sources: directSources(),
      fetchImpl,
    });
    const error = await running.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(semanticFailureCode(error)).toBe("timeout");
    const attempts = (error as any).attempts;
    // The expired deadline admits no further request.
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "timeout",
      httpStatus: 201,
      finishReason: "stop",
      usage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
    });
  });

  test("a body-parse failure after deadline expiry is a terminal timeout", async () => {
    // Deterministic control: the body parse fails only after the shared
    // deadline has expired. The classification must be timeout (terminal),
    // never the retryable empty-response, and no second request is admitted.
    let parseCalls = 0;
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => { parseCalls++; await delay(120); throw new SyntaxError("broken body"); },
    })) as any;
    const running = runSemanticCompaction({
      settings: directSettings({ timeoutMs: 30, maxAttempts: 2 }),
      branchEntries: messages(),
      sources: directSources(),
      fetchImpl,
    });
    const error = await running.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(semanticFailureCode(error)).toBe("timeout");
    const attempts = (error as any).attempts;
    expect(parseCalls).toBe(1);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "timeout",
      httpStatus: 200,
      finishReason: null,
    });
  });

  test("a body-parse failure before expiry keeps the retryable empty-response classification", async () => {
    // Control: unchanged B3 behavior. A parse failure well inside the deadline
    // stays empty-response and remains retry-eligible: maxAttempts 2 dispatches
    // exactly two attempts, both observed.
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError("broken body"); },
    })) as any;
    const running = runSemanticCompaction({
      settings: directSettings({ timeoutMs: 5000, maxAttempts: 2 }),
      branchEntries: messages(),
      sources: directSources(),
      fetchImpl,
    });
    const error = await running.then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(semanticFailureCode(error)).toBe("empty-response");
    const attempts = (error as any).attempts;
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({ outcome: "request-failed", failureCode: "empty-response", httpStatus: 200 });
    }
  });
});

describe("E03-B/C.1 R07 explicit retry exhaustion", () => {
  test("two consecutive retryable failures exhaust the budget and retain the LKG memory", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ status: 502, body: invalid502() });
    const mock = createMock();
    const result = await mock.invoke(eventWith(lkgBranchEntries()));
    // Exactly two dispatches of the identical request; no third attempt.
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[1]).toEqual(requestBodies[0]);
    expect(JSON.stringify(requestBodies[0].messages)).toContain("Keep approach A as the fallback decision");
    // No replacement memory: nothing is appended on a terminal failure.
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "http",
    });
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed",
      memory: "stale",
      failureCode: "http",
    });
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, candidateDisposition: "rejected" });
    expect(attempts.attempts).toHaveLength(2);
    for (const attempt of attempts.attempts) {
      expect(attempt).toMatchObject({
        outcome: "request-failed",
        failureCode: "http",
        httpStatus: 502,
        providerErrorCode: "structured_output_failed",
      });
    }
    // The stale Last Known Good memory is retained in the summary.
    expect(result.compaction.summary).toContain("may be outdated");
    expect(result.compaction.summary).toContain("Keep approach A as the fallback decision");
    expect(JSON.stringify(result.compaction.details.report)).not.toContain("SECRET");
  });

  test("two consecutive retryable failures without an LKG memory fall back deterministically", async () => {
    writeConfig({ enabled: true, maxAttempts: 2 });
    respond = () => ({ status: 502, body: invalid502() });
    const mock = createMock();
    const result = await mock.invoke();
    expect(requestBodies).toHaveLength(2);
    expect(requestBodies[1]).toEqual(requestBodies[0]);
    expect(mock.appended).toHaveLength(0);
    expect(result.compaction.details.semanticCompaction).toMatchObject({
      status: "failed",
      failureCode: "http",
    });
    expect(result.compaction.details.report.semantic).toMatchObject({
      status: "failed",
      memory: "none",
      failureCode: "http",
    });
    const attempts = result.compaction.details.report.semanticAttempts!;
    expect(attempts).toMatchObject({ requestCount: 2, candidateDisposition: "rejected" });
    // No previous memory exists: the summary is the deterministic output only,
    // with no stale semantic section.
    expect(result.compaction.summary).not.toContain("may be outdated");
    expect(result.compaction.summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
  });
});
