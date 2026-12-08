// E03-B/C.1 R09: the language-neutral shared contract fixtures
// (tests/fixtures/semantic-attempts/cases.json) are the reference records for
// the semanticAttempts extension. The TypeScript reader must agree with the
// expectations pinned in the fixture file; the Python evaluation kit consumes
// the same file and is NOT modified by this repository (see the fixture
// README for the documented interpretations and remaining ambiguities).
import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  readSemanticAttempts,
  validateSemanticAttemptsInReport,
} from "../src/core/compaction-report";

interface FixtureCase {
  name: string;
  category: string;
  extensionMode: "absent" | "null" | "object";
  extension?: unknown;
  report: unknown;
  expectedExtensionStatus: "missing" | "malformed" | "unknown-version" | "valid";
  expectedCrossField: "consistent" | "contradictory" | "not-applicable";
}

const manifest = JSON.parse(readFileSync(
  new URL("./fixtures/semantic-attempts/cases.json", import.meta.url),
  "utf8",
)) as { contractRevision: number; cases: FixtureCase[] };

const extensionValue = (fixture: FixtureCase): unknown =>
  fixture.extensionMode === "absent" ? undefined
    : fixture.extensionMode === "null" ? null
      : fixture.extension;

describe("shared semanticAttempts contract fixtures (R09)", () => {
  test("the fixture manifest is well-formed and covers every reader category", () => {
    expect(manifest.contractRevision).toBe(1);
    expect(manifest.cases.length).toBeGreaterThanOrEqual(15);
    const names = manifest.cases.map((fixture) => fixture.name);
    expect(new Set(names).size).toBe(names.length);
    const categories = new Set(manifest.cases.map((fixture) => fixture.category));
    for (const required of [
      "valid", "missing", "malformed", "unknown-version", "cross-field",
    ]) {
      expect(categories.has(required)).toBe(true);
    }
  });

  for (const fixture of manifest.cases) {
    test(`fixture ${fixture.name}: extension-only reader`, () => {
      expect(readSemanticAttempts(extensionValue(fixture)).status)
        .toBe(fixture.expectedExtensionStatus);
    });
    test(`fixture ${fixture.name}: cross-field validation`, () => {
      expect(validateSemanticAttemptsInReport(fixture.report))
        .toBe(fixture.expectedCrossField);
    });
  }
});