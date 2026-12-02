import { describe, it, expect } from "bun:test";
import { formatSummary } from "../src/core/format";
import { compile } from "../src/core/summarize";
import type { SectionData } from "../src/sections";
import { userMsg } from "./fixtures";

const empty: SectionData = {
  sessionGoal: [],
  outstandingContext: [],
  filesAndChanges: [],
  commits: [],
  userPreferences: [],
  typeCatalog: [],
  symbolChanges: [],
  briefTranscript: "",
  transcriptEntries: [],
};

describe("formatSummary", () => {
  it("returns empty string for all-empty sections", () => {
    expect(formatSummary(empty)).toBe("");
  });

  it("formats a single header section", () => {
    const data = {
      ...empty,
      sessionGoal: ["fix auth bug"],
    };
    const r = formatSummary(data);
    expect(r).toContain("[Session Goal]");
    expect(r).toContain("- fix auth bug");
  });

  it("separates header and brief transcript with ---", () => {
    const data = {
      ...empty,
      sessionGoal: ["goal"],
      briefTranscript: "[user]\ndo something",
    };
    const r = formatSummary(data);
    expect(r).toContain("[Session Goal]");
    expect(r).toContain("---");
    expect(r).toContain("[user]\ndo something");
  });

  it("renders brief transcript alone when no header sections", () => {
    const data = {
      ...empty,
      briefTranscript: "[user]\nhi\n\n[assistant]\nhello",
    };
    const r = formatSummary(data);
    expect(r).toContain("[user]\nhi\n\n[assistant]\nhello");
  });

  it("joins multiple header sections with blank line", () => {
    const data = {
      ...empty,
      sessionGoal: ["goal"],
      outstandingContext: ["blocker"],
    };
    const r = formatSummary(data);
    expect(r).toContain("[Session Goal]");
    expect(r).toContain("[Outstanding Context]");
    expect(r).toContain("\n\n");
  });

  it("keeps long goal lines whole across a second compaction's merge", () => {
    const goal = 'bitte noch "C:\\Users\\Some User\\repo\\docs\\handoff\\acceptance-tests.md" lesen und dann mit der umsetzung von plan1 beginnen';
    const first = compile({ messages: [userMsg(goal)] });
    const second = compile({ messages: [userMsg("weiter")], previousSummary: first });
    const goalSection = second.split("[Session Goal]")[1].split("\n\n")[0];
    expect(goalSection).toContain("acceptance-tests.md\" lesen und dann mit der umsetzung von plan1 beginnen");
  });
});
