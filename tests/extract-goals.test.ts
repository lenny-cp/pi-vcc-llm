import { describe, it, expect } from "bun:test";
import { extractGoals } from "../src/extract/goals";
import type { NormalizedBlock } from "../src/types";

describe("extractGoals", () => {
  it("returns empty for no blocks", () => {
    expect(extractGoals([])).toEqual([]);
  });

  it("returns empty when no user blocks", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "assistant", text: "hello" },
    ];
    expect(extractGoals(blocks)).toEqual([]);
  });

  it("extracts first user message lines as goals", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Fix login bug\nCheck auth flow" },
    ];
    const goals = extractGoals(blocks);
    expect(goals).toEqual(["Fix login bug", "Check auth flow"]);
  });

  it("takes up to 6 lines from first user block", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "fix the login bug\ncheck auth flow\nupdate the tests\nrefactor utils\nclean up" },
    ];
    expect(extractGoals(blocks)).toHaveLength(5);
  });

  it("ignores subsequent user blocks", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "first goal" },
      { kind: "assistant", text: "ok" },
      { kind: "user", text: "second request" },
    ];
    expect(extractGoals(blocks)).toEqual(["first goal"]);
  });

  it("detects German implementation requests, also behind long pasted paths", () => {
    const path = (name: string) =>
      `"C:\\Users\\Some User\\Documents\\Repositories\\some-org\\scenario-builder-visual\\docs\\handoff\\${name}"`;
    const later = (text: string) => extractGoals([
      { kind: "user", text: "Lies bitte die README" },
      { kind: "assistant", text: "ok" },
      { kind: "user", text },
    ]);
    // The instruction starts past 200 raw chars here; the real session message looked like this.
    const goals = later(`bitte noch ${path("acceptance-tests.md")}\n${path("doc-guidelines.md")} lesen und dann mit der umsetzung von plan1 beginnen`);
    expect(goals).toContain("[Scope change]");
    expect(goals.at(-1)).toContain("mit der umsetzung von plan1 beginnen");
    expect(later("Dann starten wir mit Plan 2")).toContain("Dann starten wir mit Plan 2");
  });

  it("drops a bare go-ahead, or resolves it to the assistant's question", () => {
    const question = "Soll ich zuerst die zwei offenen Punkte aus Schritt 1 schließen (ponytail-Kommentare + Tests), dann weitermachen?";
    const goals = extractGoals([
      { kind: "user", text: "please continue" },
      { kind: "assistant", text: "Tests pass." },
      // A line that is only a pasted path is not a goal.
      { kind: "user", text: 'stop please document our changes first\n"C:\\Users\\Some User\\docs\\doc-guidelines.md"' },
      { kind: "assistant", text: `Dokumentation steht.\nIch habe bewusst **nicht** mit Schritt 2 begonnen. ${question}` },
      { kind: "user", text: "ja bitte umsetzen" },
    ]);
    expect(goals).toEqual(["stop please document our changes first", "[Scope change]", question]);
  });

  it("detects scope change with explicit pivot keywords", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Fix login bug" },
      { kind: "assistant", text: "ok" },
      { kind: "user", text: "Actually, instead let's refactor the auth module" },
    ];
    const goals = extractGoals(blocks);
    expect(goals).toContain("Fix login bug");
    expect(goals).toContain("[Scope change]");
    expect(goals.some((g) => g.includes("refactor"))).toBe(true);
  });

  it("detects scope change from new task statements", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Fix login bug" },
      { kind: "assistant", text: "done" },
      { kind: "user", text: "Now implement the user registration flow" },
    ];
    const goals = extractGoals(blocks);
    expect(goals).toContain("[Scope change]");
  });

  it("keeps latest scope change only", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Fix login bug" },
      { kind: "assistant", text: "done" },
      { kind: "user", text: "Actually, fix the signup page instead" },
      { kind: "assistant", text: "ok" },
      { kind: "user", text: "Change of plan, implement password reset" },
    ];
    const goals = extractGoals(blocks);
    const scopeIdx = goals.indexOf("[Scope change]");
    expect(goals[scopeIdx + 1]).toContain("password reset");
  });

  it("skips noise short user messages as goals", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "ok" },
      { kind: "assistant", text: "hello" },
      { kind: "user", text: "Fix the authentication module" },
    ];
    const goals = extractGoals(blocks);
    expect(goals[0]).toContain("Fix the authentication");
    expect(goals.some((g) => g === "ok")).toBe(false);
  });

  it("normalizes German acknowledgements and detects German task changes", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Super, ich denke wir sollten den aktuellen Stand dokumentieren" },
      { kind: "assistant", text: "erledigt" },
      { kind: "user", text: "Ja bitte und die TODOs auflösen" },
    ];
    const goals = extractGoals(blocks);
    expect(goals[0]).toBe("ich denke wir sollten den aktuellen Stand dokumentieren");
    expect(goals).toContain("[Scope change]");
    expect(goals).toContain("die TODOs auflösen");
  });

  it("does not treat acknowledgement-only German messages as goals", () => {
    const blocks: NormalizedBlock[] = [
      { kind: "user", text: "Ja bitte" },
      { kind: "assistant", text: "okay" },
      { kind: "user", text: "Lass uns das Hauptformular angehen" },
    ];
    expect(extractGoals(blocks)[0]).toBe("Lass uns das Hauptformular angehen");
  });
});
