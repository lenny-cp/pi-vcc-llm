import { describe, it, expect } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { registerRecallTool } from "../src/tools/recall";

const makeSession = () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-vcc-recall-scope-"));
  const file = join(dir, "session.jsonl");
  const lines = [
    JSON.stringify({ type: "message", id: "m1", message: { role: "user", content: "active lineage token" } }),
    JSON.stringify({ type: "message", id: "m2", message: { role: "user", content: "off lineage secret" } }),
  ];
  writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return { dir, file };
};

const register = () => {
  let tool: any;
  registerRecallTool({ registerTool: (t: any) => { tool = t; } } as any);
  return tool;
};

const invoke = async (tool: any, file: string, params: Record<string, unknown>) => {
  const result = await tool.execute("tool-call", params, undefined, undefined, {
    sessionManager: {
      getSessionFile: () => file,
      getBranch: () => [{ id: "m1" }],
      getEntries: () => [{ id: "m1" }, { id: "m2" }],
    },
  });
  return result.content[0].text as string;
};

describe("vcc_recall scope", () => {
  it("defaults to active lineage and opts into all-session search explicitly", async () => {
    const { dir, file } = makeSession();
    try {
      const tool = register();

      const lineage = await invoke(tool, file, { query: "secret" });
      expect(lineage).toContain("No matches");

      const all = await invoke(tool, file, { query: "secret", scope: "all" });
      expect(all).toContain("scope: all");
      expect(all).toContain("off lineage secret");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("omits excluded shell commands from recall without renumbering visible messages", async () => {
    const { dir, file } = makeSession();
    try {
      const tool = register();
      const shell = (id: string, value: string, excludeFromContext: boolean) => ({
        type: "message", id,
        message: { role: "bashExecution", command: "echo " + value, output: value, exitCode: 0, excludeFromContext },
      });
      writeFileSync(file, [shell("m1", "hidden-output", true), shell("m2", "visible-output", false)]
        .map(e => JSON.stringify(e)).join("\n") + "\n");
      for (const scope of ["lineage", "all"]) {
        expect(await invoke(tool, file, { scope })).not.toContain("hidden-output");
        expect(await invoke(tool, file, { scope, query: "hidden-output" })).toContain("No matches");
        expect(await invoke(tool, file, { scope, expand: [0] })).toContain("Cannot expand");
      }
      expect(await invoke(tool, file, { scope: "all", expand: [1] })).toMatch(/#1[\s\S]*visible-output/);
      expect(await invoke(tool, file, { scope: "all", query: "visible-output" })).toContain("#1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps expand strict by default but allows off-lineage expand with scope all", async () => {
    const { dir, file } = makeSession();
    try {
      const tool = register();

      const lineage = await invoke(tool, file, { expand: [1] });
      expect(lineage).toContain("Cannot expand indices outside active lineage: 1");

      const all = await invoke(tool, file, { expand: [1], scope: "all" });
      expect(all).toContain("Scope: all");
      expect(all).toContain("#1 [user] off lineage secret");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
