// E03-D regression tests: bounded summary policy, settings normalization,
// and the versioned report.summaryBudget telemetry extension.
//
// All counts are JavaScript UTF-16 code units, never tokens. Fixtures are
// synthetic and language-neutral, including non-BMP characters.

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, unlinkSync } from "fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import { registerRecallTool } from "../src/tools/recall";
import { SEMANTIC_MEMORY_CUSTOM_TYPE } from "../src/semantic/memory";
import { userMsg, assistantText, assistantWithToolCall, toolResult } from "./fixtures";

const SEMANTIC_SUMMARY_MARKER = "<!-- pi-vcc-semantic:v1 -->";

// Mirrors the producer's mandatory baseline exactly (preamble + mandatory
// sections + their 2-char joins), so tests can size budgets against it.
const mandatoryCharsOf = (text: string): number => {
  const parsed = parseSummary(text);
  const mandatory = parsed.sections.filter((s) => MANDATORY_SECTIONS.includes(s.header));
  let chars = parsed.preamble ? parsed.preamble.length : 0;
  for (const s of mandatory) chars += `[${s.header}]\n${s.body}`.length;
  const components = (parsed.preamble ? 1 : 0) + mandatory.length;
  if (components > 1) chars += 2 * (components - 1);
  return chars;
};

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
    expect(r.summary.length).toBeLessThanOrEqual(420);
    // R11 priority rule: the Type Catalog (priority 2) may only disappear
    // once every Earlier Turns record (priority 1) is gone.
    const earlierTurnsGone = !r.summary.includes("- user asked");
    const catalogGone = !r.summary.includes("[Type Catalog]");
    if (catalogGone) expect(earlierTurnsGone).toBe(true);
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

  // R10 acceptance correction (replaces the former "semantic skipped whole"
  // expectation): the semantic rendering is NEVER silently omitted when
  // mandatory deterministic content + semantic rendering + separator exceed
  // maxChars. No pruning can make that composition fit, so the full coherent
  // composition is preserved and the budget reports explicit infeasibility
  // with the actual lengths. Persisted memory integrity alone is insufficient:
  // critical semantic memory must remain available in the rendered context.
  test("coexistence overflow preserves the semantic rendering (R10, fresh memory)", () => {
    const det = detSummary(0, 6);
    const semantic = `## Semantic Memory\n- decision: keep the bounded handoff fresh ${EMOJI}`;
    const maxChars = mandatoryCharsOf(det) + SEPARATOR.length + semantic.length - 5;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: semantic, maxChars, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("infeasible");
    // The semantic section is preserved, whole and first — never omitted.
    expect(r.summary).toBe(`${semantic}${SEPARATOR}${det}`);
    expect(r.summary.startsWith("## Semantic Memory")).toBe(true);
    expect(r.summary).toContain(`keep the bounded handoff fresh ${EMOJI}`);
    // The report carries the ACTUAL lengths and exceeds maxChars honestly.
    expect(r.budget.semanticChars).toBe(semantic.length);
    expect(r.budget.deterministicChars).toBe(det.length);
    expect(r.budget.separatorChars).toBe(SEPARATOR.length);
    expect(r.budget.totalChars).toBe(r.summary.length);
    expect(r.budget.totalChars).toBeGreaterThan(maxChars);
    expect(r.budget.droppedHistoricalUnits).toBe(0);
  });

  test("coexistence overflow preserves the semantic rendering (R10, stale memory)", () => {
    const det = detSummary(0, 6);
    const semantic = "# OPERATIONAL STATE (from an earlier compaction; may be outdated)\n\n## Semantic Memory\n- decision: stale but still critical\n\n## Key Findings\n- finding: budget status integrity";
    const maxChars = mandatoryCharsOf(det) + SEPARATOR.length + semantic.length - 5;
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: semantic, maxChars, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("infeasible");
    expect(r.summary).toBe(`${semantic}${SEPARATOR}${det}`);
    expect(r.summary).toContain("may be outdated");
    expect(r.summary).toContain("stale but still critical");
    expect(r.budget.semanticChars).toBe(semantic.length);
    expect(r.budget.totalChars).toBe(r.summary.length);
    expect(r.budget.totalChars).toBeGreaterThan(maxChars);
    expect(r.budget.droppedHistoricalUnits).toBe(0);
  });

  test("pruning enforces OPTIONAL_DROP_PRIORITY independently of document order (R11)", () => {
    // Real compile() output: Type Catalog is rendered BEFORE Earlier Turns,
    // yet the documented pruning priority (Earlier Turns = 1 before
    // Type Catalog = 2) must still be enforced.
    const det = compile({
      messages: [
        userMsg("Define the User model."),
        assistantText("export interface User { id: string; name: string }"),
        assistantWithToolCall("Read", { file_path: "types.ts" }),
        toolResult("Read", "export interface User { id: string; name: string }\nexport function loadUsers(): User[] { return []; }"),
        userMsg("Add validation to the loader."),
        assistantText("Rollback token ZULU-KILO-42 confirmed."),
      ],
    });
    expect(det.indexOf("[Type Catalog]")).toBeLessThan(det.indexOf("[Earlier Turns]"));
    const maxChars = mandatoryCharsOf(det) + 200; // pruning required, mandatory fits
    const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars, semanticMaxChars: 1_000_000 });
    expect(r.budget.status).toBe("within-budget");
    expect(r.summary.length).toBeLessThanOrEqual(maxChars);
    expect(r.budget.droppedHistoricalUnits! > 0).toBe(true);
    // The earlier-dropped record is an Earlier Turns line (priority 1); the
    // document-earlier Type Catalog (priority 2) is fully intact. A
    // document-order implementation would have consumed the catalog first.
    expect(r.summary).not.toContain("\u2192 read types.ts");
    expect(r.summary).toContain("export interface User");
    expect(r.summary).toContain("loadUsers");
    // Surviving sections keep their original rendering order.
    expect(r.summary.indexOf("[Files And Changes]")).toBeLessThan(r.summary.indexOf("[Type Catalog]"));
    expect(r.summary.indexOf("[Type Catalog]")).toBeLessThan(r.summary.indexOf("[Earlier Turns]"));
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
    // BUDGETED summary back in as previousSummary (R12 acceptance fix — the
    // former version fed the unbounded fresh output, so the regression never
    // exercised a budgeted carry-over).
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
      previous = r.summary; // each subsequent cycle consumes the BUDGETED summary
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

  // R12 acceptance fix (replaces the former vacuous assertion, which only
  // compared the fixture with itself): a known historical record is provably
  // removed from the RENDERED summary, the source session stays byte-identical,
  // and the existing recall implementation still recovers the information.
  test("trimmed history is gone from the summary yet recoverable through vcc_recall (R12)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-vcc-budget-recall-"));
    const file = join(dir, "session.jsonl");
    const sessionLines = [
      { type: "message", id: "m1", message: { role: "user", content: "Define the User model." } },
      { type: "message", id: "m2", message: { role: "assistant", content: "export interface User { id: string; name: string }" } },
      { type: "message", id: "m3", message: { role: "user", content: "Add validation to the loader." } },
      { type: "message", id: "m4", message: { role: "assistant", content: "Rollback token ZULU-KILO-42 confirmed." } },
    ];
    writeFileSync(file, sessionLines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    const before = readFileSync(file, "utf8");
    try {
      const det = compile({
        messages: [
          userMsg("Define the User model."),
          assistantText("export interface User { id: string; name: string }"),
          userMsg("Add validation to the loader."),
          assistantText("Rollback token ZULU-KILO-42 confirmed."),
        ],
      });
      expect(det).toContain("ZULU-KILO-42"); // present in the unbounded rendering
      const r = applySummaryBudget({ deterministicSummary: det, semanticSection: null, maxChars: mandatoryCharsOf(det) + 10, semanticMaxChars: 1_000_000 });
      // 1. The known historical record was removed from the rendered summary.
      expect(r.budget.droppedHistoricalUnits! > 0).toBe(true);
      expect(r.summary).not.toContain("ZULU-KILO-42");
      // 2. The source session is unchanged by the budget policy.
      expect(readFileSync(file, "utf8")).toBe(before);
      // 3. The existing recall implementation recovers the original information.
      let tool: any;
      registerRecallTool({ registerTool: (t: any) => { tool = t; } } as any);
      const result = await tool.execute("tool-call", { query: "ZULU-KILO-42" }, undefined, undefined, {
        sessionManager: {
          getSessionFile: () => file,
          getBranch: () => sessionLines.map((l) => ({ id: l.id })),
          getEntries: () => sessionLines.map((l) => ({ id: l.id })),
        },
      });
      expect(result.content[0].text).toContain("ZULU-KILO-42");
      // 4. Recall is read-only: the session is still untouched.
      expect(readFileSync(file, "utf8")).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  test("within-budget status contradicting the measured lengths is malformed (R13)", () => {
    // totalChars above maxChars contradicts within-budget. semanticMaxChars
    // stays within the maxChars clamp so only the R13 rule can fire.
    expect(readSummaryBudget(validBudget({ maxChars: 300, semanticMaxChars: 300 })).status).toBe("malformed");
    // The same measured lengths are a valid infeasible report: the contract
    // explicitly permits exceeding the maxima when infeasible.
    expect(readSummaryBudget(validBudget({ maxChars: 300, semanticMaxChars: 300, status: "infeasible" })).status).toBe("valid");
    // semanticChars above semanticMaxChars likewise contradicts within-budget.
    expect(readSummaryBudget(validBudget({ semanticMaxChars: 50 })).status).toBe("malformed");
    expect(readSummaryBudget(validBudget({ semanticMaxChars: 50, status: "infeasible" })).status).toBe("valid");
    // Exactly at the limits is not "above": within-budget stays valid.
    expect(readSummaryBudget(validBudget({ maxChars: 307, semanticMaxChars: 100 })).status).toBe("valid");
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

// ---------------------------------------------------------------------------
// R10/R12 hook level: enabled summary budgeting exercised with fresh, stale
// and absent semantic memory. The semantic pass runs against a real local
// endpoint (node:http), like the E03 semantic hook tests.
// ---------------------------------------------------------------------------

describe("before-compact hook: summary budget with fresh, stale and absent semantic memory", () => {
  let tmpDir: string;
  let configPath: string;
  let server: Server;
  let endpoint: string;
  let respond: (body: any) => unknown;
  const reply = (content: string) => () => ({ choices: [{ message: { content } }] });

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-vcc-budget-semantic-hook-"));
    configPath = join(tmpDir, "pi-vcc-config.json");
    process.env.PI_VCC_CONFIG_PATH = configPath;
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        const body = respond(JSON.parse(raw));
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
  });
  afterAll(() => {
    delete process.env.PI_VCC_CONFIG_PATH;
    server.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });
  beforeEach(() => { respond = reply("{}"); });

  const semanticMessages = () => [
    { id: "u1", type: "message", message: { role: "user", content: "I propose approach A." } },
    { id: "a1", type: "message", message: { role: "assistant", content: "Approach B may be safer." } },
    { id: "u2", type: "message", message: { role: "user", content: "Use approach B. That is the decision." } },
    { id: "a2", type: "message", message: { role: "assistant", content: "Implementing B." } },
    // A third post-compaction message keeps the linked-memory fixture above
    // the own-cut minimum of live messages (3), like the semantic hook tests.
    { id: "u3", type: "message", message: { role: "user", content: "Continue." } },
  ];

  const semanticMemory = (decision: string) => ({
    schemaVersion: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    goals: [],
    findings: [],
    decisions: [{
      id: "decision-1",
      decision,
      rationale: "The user explicitly selected it",
      status: "active",
      evidenceEntryIds: ["u2"],
    }],
    rejectedApproaches: [],
    openQuestions: [],
    blockers: [],
    preferences: [],
  });

  const budgetEvent = (entries: any[]) => ({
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

  // Lifecycle-verified linked-memory fixture (same shape as the semantic hook
  // tests): a persisted memory entry claimed as direct parent by the compaction.
  const linkedMemoryBranch = (data: unknown) => [
    ...semanticMessages().slice(0, 2),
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
    ...semanticMessages().slice(2),
  ];

  const createSemanticMock = () => {
    let handler: ((event: any, ctx: any) => any) | undefined;
    const appended: Array<{ customType: string; data: unknown }> = [];
    const pi = {
      on: (name: string, next: (event: any, ctx: any) => any) => {
        if (name === "session_before_compact") handler = next;
      },
      appendEntry: (customType: string, data: unknown) => { appended.push({ customType, data }); },
    } as any;
    registerBeforeCompactHook(pi);
    const ctx = {
      model: { id: "active-test-model", contextWindow: 100000, maxTokens: 10000 },
      ui: { notify: () => {} },
      sessionManager: { getEntries: () => [] },
      isIdle: () => true,
    };
    return { invoke: (event: any) => handler!(event, ctx), appended };
  };

  const writeBudgetConfig = (maxChars: number, semanticEnabled: boolean) => {
    writeFileSync(configPath, JSON.stringify({
      debug: false,
      overrideDefaultCompaction: false,
      summaryBudget: { enabled: true, maxChars, semanticMaxChars: Math.min(maxChars, 6000) },
      semanticCompaction: { enabled: semanticEnabled, endpoint },
    }));
  };

  test("fresh semantic memory: rendered, budgeted and telemetry-consistent (R10/R12)", async () => {
    respond = reply(JSON.stringify(semanticMemory("Use approach B")));
    writeBudgetConfig(20000, true);
    const mock = createSemanticMock();
    const result = await mock.invoke(budgetEvent(semanticMessages()));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    // The critical memory is available in the RENDERED context, not just persisted.
    expect(summary.startsWith(SEMANTIC_SUMMARY_MARKER)).toBe(true);
    expect(summary).toContain("Use approach B");
    expect(mock.appended).toHaveLength(1);
    expect(budget).toBeDefined();
    expect(budget.status).toBe("within-budget");
    expect(budget.semanticChars).toBeGreaterThan(0);
    expect(budget.totalChars).toBe(summary.length);
    expect(summary.length).toBeLessThanOrEqual(20000);
  });

  test("coexistence overflow at hook level: semantic memory preserved, explicit infeasibility (R10)", async () => {
    respond = reply(JSON.stringify(semanticMemory("Use approach B")));
    // Tiny maxChars: mandatory + separator + semantic rendering cannot fit,
    // so the semantic section must be preserved with explicit infeasibility.
    writeBudgetConfig(300, true);
    const mock = createSemanticMock();
    const result = await mock.invoke(budgetEvent(semanticMessages()));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    expect(budget.status).toBe("infeasible");
    expect(summary.startsWith(SEMANTIC_SUMMARY_MARKER)).toBe(true);
    expect(summary).toContain("Use approach B");
    expect(budget.semanticChars).toBeGreaterThan(0);
    expect(budget.droppedHistoricalUnits).toBe(0);
    expect(budget.totalChars).toBe(summary.length);
    expect(budget.totalChars).toBeGreaterThan(300);
  });

  test("stale semantic memory: failed pass keeps the previous memory rendered under budget (R10/R12)", async () => {
    // Invalid response: the semantic pass fails; the failed pass must keep
    // the last-known-good memory rendered (marked stale) inside the budget.
    respond = reply("not json");
    writeBudgetConfig(20000, true);
    const mock = createSemanticMock();
    const result = await mock.invoke(budgetEvent(linkedMemoryBranch(semanticMemory("Previous decision"))));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    expect(summary).toContain("may be outdated");
    expect(summary).toContain("Previous decision");
    expect(mock.appended).toHaveLength(0); // a failed pass never persists
    expect(budget).toBeDefined();
    expect(budget.semanticChars).toBeGreaterThan(0);
    expect(budget.totalChars).toBe(summary.length);
    expect(summary.length).toBeLessThanOrEqual(20000);
  });

  test("absent semantic memory: budget still applied and reported (R12)", async () => {
    writeBudgetConfig(20000, false);
    const mock = createSemanticMock();
    const result = await mock.invoke(budgetEvent(semanticMessages()));
    const summary: string = result.compaction.summary;
    const budget = result.compaction.details.report.summaryBudget;
    expect(summary).not.toContain(SEMANTIC_SUMMARY_MARKER);
    expect(budget).toBeDefined();
    expect(budget.semanticChars).toBe(0);
    expect(budget.totalChars).toBe(summary.length);
    expect(budget.totalChars).toBe(budget.semanticChars + budget.deterministicChars + budget.separatorChars);
  });
});