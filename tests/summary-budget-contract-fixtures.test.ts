// E03-D.1 R12: the language-neutral summary-budget contract fixtures
// (tests/fixtures/summary-budget/cases.json) are the reference records for
// the report.summaryBudget extension. The strict TypeScript reader must agree
// with the expectations pinned in the fixture file, and buildCompactionReport
// must emit the extension exactly when the pinned report-emission rule holds.
// The fixtures are data-only (fixed enums and numbers, no prose inside the
// contract objects); see the fixture README for the interpretations.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { buildCompactionReport, readSummaryBudget } from "../src/core/compaction-report";

interface FixtureCase {
  name: string;
  category: string;
  /** Defaults to "object"; "absent" models a report without the extension. */
  extensionMode?: "absent" | "object";
  extension?: unknown;
  reportSummaryChars: number;
  /** Pins the UTF-16 code-unit accounting via a literal sample string. */
  semanticSample?: string;
  expectedReadStatus: "missing" | "malformed" | "unknown-version" | "valid";
  expectedEmittedInReport: boolean;
}

const manifest = JSON.parse(readFileSync(
  new URL("./fixtures/summary-budget/cases.json", import.meta.url),
  "utf8",
)) as { cases: FixtureCase[] };

const extensionValue = (fixture: FixtureCase): unknown =>
  fixture.extensionMode === "absent" ? undefined : fixture.extension;

describe("shared summary-budget contract fixtures (R12)", () => {
  test("the fixture manifest is well-formed and covers every reader category", () => {
    expect(manifest.cases.length).toBeGreaterThanOrEqual(10);
    const names = manifest.cases.map((fixture) => fixture.name);
    expect(new Set(names).size).toBe(names.length);
    const categories = new Set(manifest.cases.map((fixture) => fixture.category));
    for (const category of ["valid", "infeasible", "non-bmp", "malformed", "status-integrity", "missing", "unknown-version", "legacy"]) {
      expect(categories.has(category)).toBe(true);
    }
  });

  for (const fixture of manifest.cases) {
    test(`case ${fixture.name}: reader status is ${fixture.expectedReadStatus}`, () => {
      const read = readSummaryBudget(extensionValue(fixture));
      expect(read.status).toBe(fixture.expectedReadStatus);
      if (fixture.expectedReadStatus === "valid" && fixture.extension) {
        const value = read.value as Record<string, unknown>;
        // Legacy compatibility: null means "unknown", never coerced to zero.
        if (fixture.category === "legacy" && value.maxChars === null) {
          expect(value.maxChars).toBe(null);
          expect(value.semanticMaxChars).toBe(null);
          // A policy that never ran leaves the dropped count unknown (null);
          // an applied policy with unknown limits may still report 0.
          if (value.status === "not-applied") expect(value.droppedHistoricalUnits).toBe(null);
        }
        // The pinned UTF-16 accounting: semanticChars equals the UTF-16
        // code-unit length of the documented sample (not code points, not bytes).
        if (fixture.semanticSample !== undefined) {
          expect(value.semanticChars).toBe(fixture.semanticSample.length);
        }
      }
    });

    test(`case ${fixture.name}: report emission is ${fixture.expectedEmittedInReport}`, () => {
      const report = buildCompactionReport({
        summaryChars: fixture.reportSummaryChars,
        triggerHint: "explicit-vcc",
        summaryBudget: extensionValue(fixture) as any,
      });
      const emitted = report.summaryBudget !== undefined;
      expect(emitted).toBe(fixture.expectedEmittedInReport);
      if (emitted) {
        expect((report.summaryBudget as any).totalChars).toBe(fixture.reportSummaryChars);
      }
    });
  }
});