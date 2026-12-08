// E03-C1/C3: semanticAttempts contract fixtures and reader semantics.
// The fixtures below are the deterministic reference records for the offline
// evaluation kit (docs/lim-evaluation-contract.md): a valid two-attempt
// record, a legacy report without the extension, and negative controls that
// must be rejected as malformed / unknown-version.
import { describe, expect, test } from "bun:test";
import {
  buildCompactionReport,
  buildSemanticAttempts,
  readSemanticAttempts,
  sanitizeSemanticAttempt,
  validateSemanticAttemptsInReport,
  type SemanticAttemptsV1,
} from "../src/core/compaction-report";

const usage = (prompt: number | null, completion: number | null, total: number | null) => ({
  promptTokens: prompt,
  completionTokens: completion,
  totalTokens: total,
});

// Fixture 1 (valid): a retry after 502 structured_output_failed. The first
// dispatched request has no usage (error body), so usageComplete must be false.
const RETRY_FIXTURE: SemanticAttemptsV1 = {
  schemaVersion: 1,
  requestCount: 2,
  attempts: [
    {
      ordinal: 1,
      durationMs: 41,
      outcome: "request-failed",
      failureCode: "http",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
      finishReason: null,
      schemaRepair: null,
      usage: usage(null, null, null),
    },
    {
      ordinal: 2,
      durationMs: 903,
      outcome: "candidate-valid",
      failureCode: null,
      httpStatus: 200,
      providerErrorCode: null,
      finishReason: "stop",
      schemaRepair: false,
      usage: usage(4337, 512, 4849),
    },
  ],
  candidateDisposition: "accepted-for-commit",
  usageComplete: false,
};

// Fixture 2 (valid): pre-dispatch policy exit, vacuously usage-complete.
const NO_CANDIDATE_FIXTURE: SemanticAttemptsV1 = {
  schemaVersion: 1,
  requestCount: 0,
  attempts: [],
  candidateDisposition: "no-candidate",
  usageComplete: true,
};

const reportInputs = {
  triggerHint: "explicit-vcc" as const,
  contextWindow: 65536,
  maxOutputTokens: 24576,
  tokensBefore: 40558,
  sourceMessageCount: 8,
  retainedMessageCount: 3,
  retainedTokensEstimate: 14000,
  summaryChars: 4000,
  maxKeptTokens: 27853,
  requestedKeepRecentTokens: 12288,
  compactAll: false,
};

describe("semanticAttempts fixtures (C1)", () => {
  test("the two-attempt fixture is valid and survives a report round trip", () => {
    expect(readSemanticAttempts(RETRY_FIXTURE).status).toBe("valid");
    const report = buildCompactionReport({
      ...reportInputs,
      semantic: { status: "success", memory: "fresh", durationMs: 950, schemaIssue: null },
      semanticAttempts: buildSemanticAttempts(RETRY_FIXTURE.attempts, "accepted-for-commit"),
    });
    const read = readSemanticAttempts(report.semanticAttempts);
    expect(read.status).toBe("valid");
    expect(read.value).toMatchObject({
      schemaVersion: 1,
      requestCount: 2,
      candidateDisposition: "accepted-for-commit",
      usageComplete: false,
    });
    // The legacy field is untouched by the extension.
    expect(report.semantic.httpRequests).toBeNull();
    expect(report.tokensAfter).toBeNull();
  });

  test("the zero-request fixture is vacuously usage-complete", () => {
    expect(readSemanticAttempts(NO_CANDIDATE_FIXTURE).status).toBe("valid");
    const built = buildSemanticAttempts([], "no-candidate");
    expect(built).toMatchObject({ requestCount: 0, attempts: [], usageComplete: true });
  });

  test("an unknown extension never invalidates an otherwise valid report", () => {
    const report = buildCompactionReport({ ...reportInputs }) as any;
    report.semanticAttempts = { ...RETRY_FIXTURE, futureField: "whatever" };
    // buildCompactionReport drops unknown extras via the strict reader only
    // when produced live; a persisted record with an extra field must still
    // be readable, since readers ignore unknown fields.
    const read = readSemanticAttempts({ ...RETRY_FIXTURE, futureField: "whatever" });
    expect(read.status).toBe("valid");
    expect(report.schemaVersion).toBe(1);
  });

  test("buildSemanticAttempts computes usageComplete from the records only", () => {
    const partial = buildSemanticAttempts(
      [{ ordinal: 1, outcome: "candidate-valid", usage: usage(10, 20, null) }],
      "accepted-for-commit",
    );
    expect(partial!.usageComplete).toBe(false);
    const complete = buildSemanticAttempts(
      [{ ordinal: 1, outcome: "candidate-valid", usage: usage(10, 20, 30) }],
      "accepted-for-commit",
    );
    expect(complete!.usageComplete).toBe(true);
  });

  test("buildSemanticAttempts refuses more than two attempts or gapped ordinals", () => {
    const attempt = { ordinal: 1, outcome: "candidate-valid", usage: usage(null, null, null) };
    expect(buildSemanticAttempts([attempt, attempt, attempt], "rejected")).toBeNull();
    expect(buildSemanticAttempts([{ ...attempt, ordinal: 2 }], "rejected")).toBeNull();
    expect(buildSemanticAttempts([attempt], "not-a-disposition" as any)).toBeNull();
  });
});

describe("sanitization of provider values (C3)", () => {
  test("unknown provider codes and out-of-range numbers become null, never raw text", () => {
    const sanitized = sanitizeSemanticAttempt({
      ordinal: 1,
      outcome: "request-failed",
      failureCode: "raw-provider-secret",
      httpStatus: 999,
      providerErrorCode: "gateway_blowoff",
      finishReason: "weird-reason",
      schemaRepair: "yes",
      durationMs: -5,
      usage: { promptTokens: -1, completionTokens: "22", totalTokens: 4.5 },
      providerMessage: "SECRET raw provider text",
    });
    expect(sanitized).toEqual({
      ordinal: 1,
      durationMs: null,
      outcome: "request-failed",
      failureCode: null,
      httpStatus: null,
      providerErrorCode: null,
      finishReason: null,
      schemaRepair: null,
      usage: usage(null, null, null),
    });
    expect(JSON.stringify(sanitized)).not.toContain("SECRET");
  });

  test("only allowlisted values survive", () => {
    const sanitized = sanitizeSemanticAttempt({
      ordinal: 2,
      durationMs: 12,
      outcome: "candidate-rejected",
      failureCode: "schema-validation",
      httpStatus: 502,
      providerErrorCode: "structured_output_failed",
      finishReason: "length",
      schemaRepair: true,
      usage: usage(1, 2, 3),
    });
    expect(sanitized).toMatchObject({
      ordinal: 2,
      failureCode: "schema-validation",
      providerErrorCode: "structured_output_failed",
      finishReason: "length",
    });
  });
});

describe("reader distinguishes missing / unknown-version / malformed / valid (C3)", () => {
  const clone = () => JSON.parse(JSON.stringify(RETRY_FIXTURE));

  test("missing", () => {
    expect(readSemanticAttempts(undefined).status).toBe("missing");
  });

  // E03-B/C.1 R09: an explicitly null extension is a present-but-unusable
  // value (malformed); only genuine absence reads as missing. Documented in
  // tests/fixtures/semantic-attempts/README.md.
  test("explicit null is malformed, not missing", () => {
    expect(readSemanticAttempts(null).status).toBe("malformed");
  });

  test("unknown-version", () => {
    expect(readSemanticAttempts({ ...clone(), schemaVersion: 2 }).status).toBe("unknown-version");
    expect(readSemanticAttempts({ ...clone(), schemaVersion: 7 }).status).toBe("unknown-version");
  });

  test("malformed negative controls", () => {
    const cases: Array<[string, unknown]> = [
      ["array", []],
      ["string", "semanticAttempts"],
      ["bad requestCount", { ...clone(), requestCount: 3 }],
      ["negative requestCount", { ...clone(), requestCount: -1 }],
      ["fractional requestCount", { ...clone(), requestCount: 1.5 }],
      ["length mismatch", { ...clone(), attempts: [clone().attempts[0]] }],
      ["non-contiguous ordinals", { ...clone(), attempts: [
        clone().attempts[1], clone().attempts[0],
      ] }],
      ["unknown failureCode", { ...clone(), attempts: [
        { ...clone().attempts[0], failureCode: "provider-raw-secret" }, clone().attempts[1],
      ] }],
      ["unknown outcome", { ...clone(), attempts: [
        { ...clone().attempts[0], outcome: "maybe" }, clone().attempts[1],
      ] }],
      ["unknown disposition", { ...clone(), candidateDisposition: "committed" }],
      ["usageComplete as string", { ...clone(), usageComplete: "false" }],
      ["usageComplete inconsistency", { ...clone(), usageComplete: true }],
      ["missing usage field", { ...clone(), attempts: [
        clone().attempts[0],
        { ...clone().attempts[1], usage: { promptTokens: 1, completionTokens: 2 } },
      ] }],
      ["negative usage count", { ...clone(), attempts: [
        clone().attempts[0],
        { ...clone().attempts[1], usage: usage(-1, 2, 3) },
      ] }],
      ["non-integer duration", { ...clone(), attempts: [
        { ...clone().attempts[0], durationMs: 1.5 }, clone().attempts[1],
      ] }],
      // R09: only positive-integer unsupported versions are unknown-version;
      // zero, negative, fractional and non-numeric versions are malformed.
      ["version zero", { ...clone(), schemaVersion: 0 }],
      ["version negative", { ...clone(), schemaVersion: -1 }],
      ["version fractional", { ...clone(), schemaVersion: 1.5 }],
      ["version string", { ...clone(), schemaVersion: "1" }],
      ["version null", { ...clone(), schemaVersion: null }],
      ["missing schemaRepair key", { ...clone(), attempts: [
        (() => { const a = { ...clone().attempts[0] }; delete a.schemaRepair; return a; })(),
        clone().attempts[1],
      ] }],
    ];
    for (const [name, value] of cases) {
      expect([name, readSemanticAttempts(value).status]).toEqual([name, "malformed"]);
    }
  });

  test("cross-field validation against the containing report (R09 layer 2)", () => {
    const withDisposition = (disposition: string, semanticStatus: string) => ({
      semantic: { status: semanticStatus },
      semanticAttempts: { ...clone(), candidateDisposition: disposition },
    });
    expect(validateSemanticAttemptsInReport(
      withDisposition("accepted-for-commit", "success"),
    )).toBe("consistent");
    expect(validateSemanticAttemptsInReport(
      withDisposition("accepted-for-commit", "failed"),
    )).toBe("contradictory");
    expect(validateSemanticAttemptsInReport(
      withDisposition("persistence-failed", "failed"),
    )).toBe("consistent");
    expect(validateSemanticAttemptsInReport(
      withDisposition("persistence-failed", "success"),
    )).toBe("contradictory");
    // rejected / no-candidate carry no report-level implication.
    expect(validateSemanticAttemptsInReport(
      withDisposition("rejected", "failed"),
    )).toBe("not-applicable");
    // Absent or unreadable extension: never invalidates a valid report.
    expect(validateSemanticAttemptsInReport({ semantic: { status: "success" } }))
      .toBe("not-applicable");
    expect(validateSemanticAttemptsInReport({
      semantic: { status: "success" },
      semanticAttempts: { ...clone(), schemaVersion: 99 },
    })).toBe("not-applicable");
  });

  test("valid records keep nulls as unknown, never coerce to zero", () => {
    const read = readSemanticAttempts(clone());
    expect(read.status).toBe("valid");
    expect(read.value!.attempts[0].usage.totalTokens).toBeNull();
    expect(read.value!.requestCount).toBe(2);
  });
});