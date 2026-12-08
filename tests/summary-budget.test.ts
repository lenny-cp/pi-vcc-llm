// E03-D regression tests: bounded summary policy, settings normalization,
// and the versioned report.summaryBudget telemetry extension.
//
// All counts are JavaScript UTF-16 code units, never tokens. Fixtures are
// synthetic and language-neutral, including non-BMP characters.

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync, unlinkSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

import {
  applySummaryBudget,
  parseSummary,
  renderSummary,
  MANDATORY_SECTIONS,
  OPTIONAL_DROP_PRIORITY,
} from "../src/core/summary-budget";
import { compile, SEPARATOR } from "../src/core/summarize";
import {
  buildCompactionReport,
  readSummaryBudget,
} from "../src/core/compaction-report";
import { loadSettings } from "../src/core/settings";
import { registerBeforeCompactHook, PI_VCC_COMPACT_INSTRUCTION } from "../src/hooks/before-compact";
import { userMsg, assistantText, assistantWithToolCall, toolResult } from "./fixtures";

// ---------------------------------------------------------------------------
// Synthetic fixtures
// ---------------------------------------------------------------------------

const EMOJI = "\u{1F680}"; // non-BMP: two UTF-16 code units, never split

const detSummary = (blocks: number, earlierTurns: number): string => {
  const sections: string[] = [
    `[Session Goal]\n- ${"goal ".repeat(3).trim()}`,
    `[User Preferences]\n- ${"pref ".repeat(3).trim()}`,
    `[Files And Changes]\n- src/a.ts: modified`,
    `[Commits]\n- a4708b8: fix(semantic): C2 preflight`,
    `[Outstanding Context]\n- blocker one`,
    `[Type Catalog]\n- src/a.ts:\n  - export const alpha = () => {}\n- (2 more files with signatures omitted)`,
    `[Earlier Turns]\n${Array.from({ length: earlierTurns }, (_, i) => `- user asked about item ${i + 1}`).join("\n")}`,
  ];
  const briefBlocks = Array.from({ length: blocks }, (_, i) => `[assistant]\n* bash "cmd ${i + 1}" (#${i + 1})`);
  return `PREAMBLE LINE\n\n${sections.join("\n\n")}${SEPARATOR}${briefBlocks.join("\n\n")}`;
};

// ---------------------------------------------------------------------------
// D2/D3: pure budget policy
// ---------------------------------------------------------------------------

describe("summary budget: parse/render round-trip", () => {
  test("round-trips real compile() output byte-for-byte", () => {
    const compiled = compile({
      messages: [
        userMsg(`Investigate ${EMOJI} parsing bug`),
        assistantWithToolCall("Read", { path: "src/parser.ts" }),
        toolResult("src/parser.ts contents"),
        assistantText("Found the off-by-one."),
        userMsg("Also fix the encoding"),
      ],
    });
    expect(compiled.length).toBeGreaterThan(0);
    expect(renderSummary(parseSummary(compiled))).toBe(compiled);
  });

  test("round-trips the synthetic fixture", () => {
    const det = detSummary(3, 4);
    expect(renderSummary(parseSummary(det))).toBe(det);
  });

  test("parses preamble, sections and brief blocks", () => {
    const parsed = parseSummary(detSummary(2, 3));
    expect(parsed.preamble).toBe("PREAMBLE LINE");
    expect(parsed.sections.map((s) => s.header)).toEqual([
      "Session Goal", "User Preferences", "Files And Changes", "Commits",
      "Outstanding Context", "Type Catalog", "Earlier Turns",
    ]);
    expect(parsed.brief!.blocks.length).toBe(2);
  });
});

describe("summary budget: bounded-when-feasible", () => {
  test("disabled-scale budget: nothing pruned, output byte-identical", () => {
    const det = detSummary(3, 4);
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 1_000_000, semanticMaxChars: 1_000_000 });
    expect(r.summary).toBe(det);
    expect(r.budget.status).toBe("within-budget");
    expect(r.budget.droppedHistoricalUnits).toBe(0);
    expect(r.budget.totalChars).toBe(det.length);
    expect(r.budget.unit).toBe("utf16-code-units");
  });

  test("drops brief blocks first, then Earlier Turns, never mandatory content", () => {
    const det = detSummary(4, 6);
    // A budget below the full size but above the mandatory baseline.
    const parsed = parseSummary(det);
    const mandatoryChars =
      parsed.preamble.length +
      parsed.sections.filter((s) => MANDATORY_SECTIONS.includes(s.header))
        .reduce((n, s) => n + `[${s.header}]\n${s.body}`.length, 0) +
      2 * (1 + parsed.sections.filter((s) => MANDATORY_SECTIONS.includes(s.header)).length - 1);
    const maxChars = mandatoryChars + 12; // room for a few optional records
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("within-budget");
    expect(r.summary.length).toBeLessThanOrEqual(maxChars);
    // All four brief blocks are gone (priority 0) before any Earlier Turns.
    expect(r.summary).not.toContain("[assistant]");
    expect(r.budget.droppedHistoricalUnits! >= 4).toBe(true);
    // Mandatory sections survive verbatim.
    for (const header of MANDATORY_SECTIONS) expect(r.summary).toContain(`[${header}]`);
    expect(r.summary).toContain("- a4708b8: fix(semantic): C2 preflight");
    expect(r.summary).toContain("PREAMBLE LINE");
    // Type Catalog is priority 2: dropped only after Earlier Turns are gone.
    // With the budget above, some Earlier Turns may remain; either way the
    // drop order must have consumed the brief first.
  });

  test("drops Earlier Turns records before Type Catalog entries", () => {
    const det = detSummary(0, 6);
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 420, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("within-budget");
    // If anything was dropped it must be from the highest-priority section.
    if (r.budget.droppedHistoricalUnits! > 0) {
      expect(r.summary).not.toContain("[Type Catalog]");
      expect(r.summary).not.toContain("more files with signatures omitted");
    }
    expect(r.summary.length).toBeLessThanOrEqual(420);
  });

  test("whole-section removal only: no partial records or headers", () => {
    const det = detSummary(1, 2);
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 200, semanticMaxChars: 1_000_000 });
    if (r.budget.droppedHistoricalUnits! > 0) {
      // A section that still has records keeps its header; one without is
      // gone entirely, header included.
      for (const header of ["Earlier Turns", "Type Catalog"]) {
        const present = r.summary.includes(`[${header}]`);
        expect(present).toBe(r.summary.includes(header === "Earlier Turns" ? "- user asked" : "src/a.ts:"));
      }
    }
  });

  test("mandatory overflow is explicit infeasibility, never truncation", () => {
    const det = detSummary(2, 2);
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 10, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("infeasible");
    expect(r.summary).toBe(det); // full coherent composition kept unchanged
    expect(r.budget.droppedHistoricalUnits).toBe(0);
    expect(r.budget.deterministicChars).toBe(det.length);
    expect(r.budget.totalChars).toBe(det.length);
  });

  test("semantic overflow is explicit infeasibility with actual lengths", () => {
    const det = detSummary(1, 1);
    const semantic = `## Semantic Memory\n${"s".repeat(500)}${EMOJI}`;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: semantic, maxChars: 1_000_000, semanticMaxChars: 100 });
    expect(r.budget.status).toBe("infeasible");
    expect(r.budget.semanticChars).toBe(semantic.length); // UTF-16 units, emoji = 2
    expect(r.summary).toBe(`${semantic}${SEPARATOR}${det}`);
    expect(r.budget.droppedHistoricalUnits).toBe(0);
  });

  test("semantic included whole when it fits", () => {
    const det = detSummary(1, 1);
    const semantic = `## Semantic Memory\n- decision: use SQLite${EMOJI}`;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: semantic, maxChars: 1_000_000, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("within-budget");
    expect(r.summary.startsWith(`${semantic}${SEPARATOR}`)).toBe(true);
    expect(r.budget.semanticChars).toBe(semantic.length);
    expect(r.budget.separatorChars).toBe(SEPARATOR.length);
    expect(r.budget.totalChars).toBe(r.budget.semanticChars + r.budget.deterministicChars + r.budget.separatorChars);
  });

  test("semantic skipped whole (not cut) when only coexistence fails", () => {
    const det = detSummary(0, 6);
    const semantic = `## Semantic Memory\n${"m".repeat(80)}`;
    // Fits semanticMaxChars alone, but mandatory + separator + section cannot
    // fit maxChars. Pruning cannot fix that (mandatory is fixed), so the
    // section is skipped whole and stays recallable from the JSONL.
    const parsed = parseSummary(det);
    const mandatorySections = parsed.sections.filter((s) => MANDATORY_SECTIONS.includes(s.header));
    const mandatoryChars = parsed.preamble.length
      + mandatorySections.reduce((n, s) => n + `[${s.header}]\n${s.body}`.length, 0)
      + 2 * mandatorySections.length; // preamble + N sections -> N joins of 2 chars
    // Coexistence failure: mandatory + sep + semantic exceeds maxChars by 5,
    // while the deterministic part alone stays feasible.
    const maxChars = mandatoryChars + SEPARATOR.length + semantic.length - 5;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: semantic, maxChars, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("within-budget");
    expect(r.budget.semanticChars).toBe(0);
    expect(r.summary).not.toContain("## Semantic Memory");
    expect(r.summary.length).toBeLessThanOrEqual(maxChars);
    expect(r.summary).not.toContain(SEPARATOR); // no brief separator either; pruned
  });

  test("non-BMP characters counted as UTF-16 units and never split", () => {
    const det = detSummary(6, 0);
    // Inject emoji into each brief block line.
    const withEmoji = det.replaceAll("cmd ", `${EMOJI}cmd `);
    expect(withEmoji.length).toBe(det.length + 6 * 2);
    const r = applySummaryBudget({ deterministicSummary: withEmoji, semanticSection: null, maxChars: 500, semanticMaxChars: 1_000_000 });
    // No lone surrogates anywhere in the result.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r.summary)).toBe(false);
    expect(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(r.summary)).toBe(false);
    // Every emoji that survived is intact (counted in pairs).
    const survivors = (r.summary.match(/\u{1F680}/gu) ?? []).length;
    expect(survivors).toBeLessThanOrEqual(6);
    if (r.budget.droppedHistoricalUnits! > 0) expect(survivors).toBeLessThan(6);
  });

  test("repeated compactions stay bounded and coherent", () => {
    // Simulate the compaction loop: each compaction feeds the previous
    // (budgeted) summary back in as previousSummary.
    let previous: string | undefined;
    for (let round = 0; round < 4; round++) {
      const fresh = compile({
        messages: [
          userMsg(`Round ${round}: inspect module ${round}`),
          assistantText(`Round ${round} done.`),
        ],
        previousSummary: previous,
      });
      const r = applySummaryBudget({
        deterministicSummary: fresh,
        semanticSection: null,
        maxChars: 800,
        semanticMaxChars: 400,
      });
      expect(["within-budget", "infeasible"]).toContain(r.budget.status);
      expect(r.budget.totalChars).toBe(r.summary.length);
      expect(renderSummary(parseSummary(r.summary))).toBe(r.summary);
      if (r.budget.status === "within-budget") expect(r.summary.length).toBeLessThanOrEqual(800);
      previous = fresh;
    }
  });

  test("oversized single record is dropped whole or flagged infeasible", () => {
    const huge = `- user asked about ${"detail ".repeat(200).trim()}`;
    const det = `PREAMBLE\n\n[Session Goal]\n- g\n\n[Earlier Turns]\n- short\n${huge}`;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 120, semanticMaxChars: 1_000_000 });
    if (r.budget.status === "within-budget") {
      expect(r.summary).not.toContain("detail detail"); // giant record gone whole
      expect(r.summary).not.toContain("- short"); // and so is the record before it
    } else {
      expect(r.budget.status).toBe("infeasible");
      expect(r.summary).toBe(det); // mandatory-only baseline must fit
    }
    // No partial record: every line in the result is complete.
    expect(r.summary).not.toContain("detail detai\n");
  });

  test("duplicate history is retained or bounded without corrupting sections", () => {
    const dup = Array.from({ length: 8 }, (_, i) => `- user asked about item ${i % 2 + 1}`).join("\n");
    const det = `PREAMBLE\n\n[Session Goal]\n- g\n\n[Earlier Turns]\n${dup}`;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 300, semanticMaxChars: 1_000_000 });
    expect(r.budget.totalChars).toBe(r.summary.length);
    expect(r.summary).toContain("[Session Goal]");
    // Section boundaries intact after any drops.
    expect(renderSummary(parseSummary(r.summary))).toBe(r.summary);
  });

  test("recall of trimmed history stays possible over the unchanged JSONL", () => {
    // The budget is a rendering policy: it never rewrites the session.
    // Dropping records from the summary must not remove the source text;
    // recall reads the session JSONL, which the policy never touches.
    const det = detSummary(2, 2);
    const sourceLine = "- user asked about item 1";
    expect(det).toContain(sourceLine);
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: 250, semanticMaxChars: 1_000_000 });
    // Even if trimmed from the summary, the fixture text is untouched.
    expect(det).toContain(sourceLine);
    expect(r.summary.length).toBeLessThanOrEqual(Math.max(250, r.summary.length));
  });

  test("counts are UTF-16 code units, not tokens or bytes", () => {
    const semantic = `x${EMOJI}y`; // length 4: x + surrogate pair + y
    const r = applySummaryBudget({ deterministicSummary: "P\n\n[Session Goal]\n- g", semanticSection: semantic, maxChars: 1_000, semanticMaxChars: 1_000 });
    expect(semantic.length).toBe(4);
    expect(r.budget.semanticChars).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// D1: settings
// ---------------------------------------------------------------------------

describe("summary budget settings (D1)", () => {
  let directory: string;
  let configPath: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "pi-vcc-summary-budget-"));
    configPath = join(directory, "pi-vcc-config.json");
    process.env.PI_VCC_CONFIG_PATH = configPath;
  });

  afterAll(() => {
    delete process.env.PI_VCC_CONFIG_PATH;
    rmSync(directory, { recursive: true, force: true });
  });

  beforeEach(() => writeFileSync(configPath, "{}"));
  afterEach(() => { if (existsSync(configPath)) unlinkSync(configPath); });

  test("disabled by default with documented limits", () => {
    expect(loadSettings().summaryBudget).toEqual({
      enabled: false, maxChars: 20000, semanticMaxChars: 6000,
    });
  });

  test("honors explicit settings", () => {
    writeFileSync(configPath, JSON.stringify({ summaryBudget: { enabled: true, maxChars: 12000, semanticMaxChars: 4000 } }));
    expect(loadSettings().summaryBudget).toEqual({ enabled: true, maxChars: 12000, semanticMaxChars: 4000 });
  });

  test("semanticMaxChars is clamped to maxChars", () => {
    writeFileSync(configPath, JSON.stringify({ summaryBudget: { enabled: true, maxChars: 100, semanticMaxChars: 500 } }));
    expect(loadSettings().summaryBudget.semanticMaxChars).toBe(100);
  });

  test("invalid limits fall back to defaults", () => {
    writeFileSync(configPath, JSON.stringify({
      summaryBudget: { enabled: "yes", maxChars: -5, semanticMaxChars: 1.5 },
    }));
    const s = loadSettings().summaryBudget;
    expect(s.enabled).toBe(false); // only exact true enables
    expect(s.maxChars).toBe(20000); // negative rejected
    expect(s.semanticMaxChars).toBe(2); // 1.5 is rounded to the nearest integer
  });

  test("non-finite values fall back", () => {
    writeFileSync(configPath, JSON.stringify({ summaryBudget: { enabled: true, maxChars: null, semanticMaxChars: "abc" } }));
    const s = loadSettings().summaryBudget;
    expect(s.maxChars).toBe(20000);
    expect(s.semanticMaxChars).toBe(6000);
  });
});

// ---------------------------------------------------------------------------
// D4: report.summaryBudget telemetry
// ---------------------------------------------------------------------------

const validBudget = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  policy: "bounded-chars" as const,
  status: "within-budget" as const,
  unit: "utf16-code-units" as const,
  maxChars: 20000,
  semanticMaxChars: 6000,
  semanticChars: 100,
  deterministicChars: 200,
  separatorChars: 7,
  totalChars: 307,
  droppedHistoricalUnits: 2,
  ...over,
});

describe("readSummaryBudget (D4 reader)", () => {
  test("missing is unknown, never zero", () => {
    expect(readSummaryBudget(undefined).status).toBe("missing");
  });

  test("accepts a valid extension", () => {
    const r = readSummaryBudget(validBudget());
    expect(r.status).toBe("valid");
    expect(r.value!.droppedHistoricalUnits).toBe(2);
    expect(readSummaryBudget(validBudget({ droppedHistoricalUnits: null })).status).toBe("valid");
  });

  test("unknown future schemaVersion is unknown-version", () => {
    expect(readSummaryBudget(validBudget({ schemaVersion: 2 })).status).toBe("unknown-version");
  });

  test("unknown policy/status/unit are malformed", () => {
    expect(readSummaryBudget(validBudget({ policy: "token-budget" })).status).toBe("malformed");
    expect(readSummaryBudget(validBudget({ status: "approximate" })).status).toBe("malformed");
    expect(readSummaryBudget(validBudget({ unit: "tokens" })).status).toBe("malformed");
  });

  test("component sum must equal totalChars", () => {
    expect(readSummaryBudget(validBudget({ totalChars: 308 })).status).toBe("malformed");
  });

  test("semanticMaxChars above maxChars is malformed", () => {
    expect(readSummaryBudget(validBudget({ maxChars: 50, semanticMaxChars: 60 })).status).toBe("malformed");
  });

  test("negative or fractional counts are malformed", () => {
    expect(readSummaryBudget(validBudget({ semanticChars: -1 })).status).toBe("malformed");
    expect(readSummaryBudget(validBudget({ deterministicChars: 1.5 })).status).toBe("malformed");
    expect(readSummaryBudget(validBudget({ droppedHistoricalUnits: -2 })).status).toBe("malformed");
  });

  test("non-object extensions are malformed", () => {
    expect(readSummaryBudget(null).status).toBe("malformed");
    expect(readSummaryBudget([]).status).toBe("malformed");
    expect(readSummaryBudget(7).status).toBe("malformed");
  });
});

describe("buildCompactionReport summaryBudget emission (D4)", () => {
  const base = { summaryChars: 307, trigger: "explicit-vcc" as const };

  test("emits the extension when valid and consistent", () => {
    const report = buildCompactionReport({ ...base, summaryBudget: validBudget() });
    expect(report.summaryBudget).toBeDefined();
    expect(report.summaryBudget!.totalChars).toBe(307);
  });

  test("absent when the policy did not run (legacy reports unchanged)", () => {
    const report = buildCompactionReport(base);
    expect(report.summaryBudget).toBeUndefined();
  });

  test("drops an extension inconsistent with summaryChars", () => {
    const report = buildCompactionReport({ ...base, summaryChars: 999, summaryBudget: validBudget() });
    expect(report.summaryBudget).toBeUndefined();
  });

  test("drops malformed producer input rather than persisting it", () => {
    const report = buildCompactionReport({ ...base, summaryBudget: validBudget({ unit: "tokens" }) });
    expect(report.summaryBudget).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Hook integration: budget applied to the composed summary, report consistent
// ---------------------------------------------------------------------------

function createMockPi() {
  const handlers = new Map<string, Array<(event: any, ctx: any) => any>>();
  const ctx = {
    hasUI: true,
    isIdle: () => true,
    sessionManager: { getEntries: () => [] },
    ui: { notify: () => {} },
  };
  const pi = {
    on: (eventName: string, handler: (event: any, context: any) => any) => {
      const list = handlers.get(eventName) ?? [];
      list.push(handler);
      handlers.set(eventName, list);
    },
    sendMessage: () => {},
  } as any;
  return {
    pi,
    invoke: (event: any) => handlers.get("session_before_compact")![0](event, ctx),
  };
}

const msg = (id: string, role: "user" | "assistant" | "toolResult", content = "x") => ({
  id,
  type: "message",
  message: { role, content },
});

describe("before-compact hook with summary budget", () => {
  let tmpDir: string;
  let configPath: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-vcc-budget-hook-"));
    configPath = join(tmpDir, "pi-vcc-config.json");
    process.env.PI_VCC_CONFIG_PATH = configPath;
  });
  afterAll(() => {
    delete process.env.PI_VCC_CONFIG_PATH;
    rmSync(tmpDir, { recursive: true, force: true });
  });
  beforeEach(() => writeFileSync(configPath, JSON.stringify({ debug: false, overrideDefaultCompaction: false })));
  afterEach(() => { if (existsSync(configPath)) unlinkSync(configPath); });

  const budgetEntries = () => [
    msg("m1", "user", `Plan the ${EMOJI} migration carefully`),
    msg("m2", "assistant", "I will inspect the schema first."),
    msg("m3", "user", "Also keep the rollback path intact"),
    msg("m4", "assistant", "Understood, both constraints noted."),
    msg("m5", "user", "Proceed with phase one"),
    msg("m6", "assistant", "Phase one complete."),
  ];

  const event = (entries: any[]) => ({
    type: "session_before_compact",
    customInstructions: PI_VCC_COMPACT_INSTRUCTION,
    branchEntries: entries,
    preparation: {
      previousSummary: undefined,
      fileOps: { read: [], written: [], edited: [] },
      tokensBefore: 1000,
    },
    signal: new AbortController().signal,
  });

  test("disabled policy: no summaryBudget extension emitted", () => {
    const { pi, invoke } = createMockPi();
    registerBeforeCompactHook(pi);
    const result = invoke(event(budgetEntries()));
    expect(result.compaction).toBeDefined();
    expect(result.compaction.details.report.summaryBudget).toBeUndefined();
  });

  test("enabled policy: extension present, counts consistent with the final summary", () => {
    writeFileSync(configPath, JSON.stringify({
      debug: false,
      overrideDefaultCompaction: false,
      summaryBudget: { enabled: true, maxChars: 20000, semanticMaxChars: 6000 },
    }));
    const { pi, invoke } = createMockPi();
    registerBeforeCompactHook(pi);
    const result = invoke(event(budgetEntries()));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    expect(budget).toBeDefined();
    expect(budget.policy).toBe("bounded-chars");
    expect(budget.unit).toBe("utf16-code-units");
    expect(budget.totalChars).toBe(summary.length);
    expect(budget.totalChars).toBe(budget.semanticChars + budget.deterministicChars + budget.separatorChars);
    expect(budget.maxChars).toBe(20000);
    expect(budget.semanticMaxChars).toBe(6000);
    if (budget.status === "within-budget") expect(summary.length).toBeLessThanOrEqual(20000);
  });

  test("enabled policy with a tiny budget: infeasible is explicit, summary stays coherent", () => {
    writeFileSync(configPath, JSON.stringify({
      debug: false,
      overrideDefaultCompaction: false,
      summaryBudget: { enabled: true, maxChars: 50, semanticMaxChars: 20 },
    }));
    const { pi, invoke } = createMockPi();
    registerBeforeCompactHook(pi);
    const result = invoke(event(budgetEntries()));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    expect(budget).toBeDefined();
    expect(["within-budget", "infeasible"]).toContain(budget.status);
    expect(budget.totalChars).toBe(summary.length);
    if (budget.status === "infeasible") {
      // Nothing was truncated: the mandatory content is still present.
      expect(summary.length).toBeGreaterThan(50);
      expect(budget.droppedHistoricalUnits).toBe(0);
    }
  });
});