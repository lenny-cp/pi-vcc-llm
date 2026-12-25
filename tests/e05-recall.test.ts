import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAllMessages } from "../src/core/load-messages";
import { limitRecall, RECALL_LIMIT_BYTES } from "../src/core/format-recall";
import { registerRecallTool } from "../src/tools/recall";
import { registerVccRecallCommand } from "../src/commands/vcc-recall";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "e05-recall-"));
  file = join(dir, "test.jsonl");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user = (id: string, content: string) => ({ id, type: "message", message: { role: "user", content } });
function session(entries: any[], branch = entries) {
  writeFileSync(file, entries.map(e => JSON.stringify(e)).join("\n"));
  let tool: any;
  let command: any;
  let reply = "";
  const pi: any = {
    registerTool: (value: any) => { tool = value; },
    registerCommand: (_: string, value: any) => { command = value; },
    sendMessage: (value: any) => { reply = value.content; },
  };
  registerRecallTool(pi);
  registerVccRecallCommand(pi);
  const ctx = {
    sessionManager: { getSessionFile: () => file, getBranch: () => branch, getEntries: () => entries },
    ui: { notify: (text: string) => { reply = text; } },
  };
  return {
    tool: async (params: object): Promise<string> =>
      (await tool.execute("t", params, undefined, undefined, ctx)).content[0].text,
    command: async (text: string) => {
      reply = "";
      await command.handler(text, ctx);
      return reply;
    },
  };
}

test("streaming preserves a split code point, long line, CRLF and final record", () => {
  expect(loadAllMessages(file, true).rendered).toEqual([]);
  const prefix = JSON.stringify(user("a", "MARK")).split("MARK")[0];
  const body = "a".repeat(65535 - prefix.length) + "📌" + "b".repeat(140000);
  writeFileSync(file, JSON.stringify(user("a", body)) + "\r\n\n{bad\nnull\n" + JSON.stringify(user("b", "end")));
  const data = loadAllMessages(file, true);
  expect(data.rendered.map(e => e.index)).toEqual([0, 1]);
  expect(data.rendered[0].summary === body).toBe(true);
  expect(data.rendered[1].summary).toBe("end");
});

test("recent and expand keep original positions across filtered entries", async () => {
  const entries = Array.from({ length: 100 }, (_, i) => user(String(i), "record " + i));
  const recall = session(entries);
  const recent = loadAllMessages(file, false, undefined, i => i % 2 === 0, 3);
  expect(recent.rendered.map(e => e.index)).toEqual([94, 96, 98]);
  expect(recent.rawMessages).toHaveLength(3);
  expect(await recall.tool({})).not.toContain("#74 ");
  expect(await recall.command("")).toContain("#75 ");
  expect(await recall.tool({ expand: [88, 2] })).toMatch(/#88 [\s\S]*#2 /);
});

test("both clients respect branch, global cut ordinal and first kept boundary", async () => {
  const a = user("a", "active-start");
  const b = user("b", "active-end");
  const keep = user("k", "retained");
  const cut = { type: "compaction", id: "c", firstKeptEntryId: "k",
    details: { compactor: "pi-vcc", messageRange: ["a", "k"] } };
  const branch = [a, b, keep, cut];
  const recall = session([a, user("x", "sibling"), b, keep, cut, { ...cut, id: "off" }], branch);
  for (const scope of ["compaction:0", "compaction:latest"]) {
    for (const output of [await recall.tool({ scope }), await recall.command("scope:" + scope)]) {
      expect(output).toContain("active-start");
      expect(output).toContain("#2 [user] active-end");
      expect(output).not.toContain("sibling");
      expect(output).not.toContain("retained");
    }
  }
  expect(await recall.tool({ scope: "compaction:1" })).toContain("No compaction");
  expect(await recall.tool({ scope: "compaction:0", expand: [1] })).toContain("Cannot expand");
  expect(await recall.command("scope:compaction:1")).toContain("No compaction");
});

test("no active branch does not implicitly opt into the whole session", async () => {
  const recall = session([user("a", "other-branch")], []);
  expect(await recall.tool({})).not.toContain("other-branch");
  expect(await recall.command("")).not.toContain("other-branch");
  expect(await recall.tool({ scope: "all" })).toContain("other-branch");
});

test("UTF-8 budget includes metadata and truncation notice for search and expansion", async () => {
  const payload = "needle " + "📌漢".repeat(20000);
  const recall = session([user("a", payload)]);
  const exact = "a".repeat(RECALL_LIMIT_BYTES);
  expect(limitRecall(exact) === exact).toBe(true);
  for (const text of [await recall.tool({ expand: [0] }), await recall.tool({ query: "needle", expand: [0] }),
    await recall.command("needle")]) {
    expect(Buffer.byteLength(text) <= RECALL_LIMIT_BYTES).toBe(true);
    expect(text.includes("[Recall truncated")).toBe(true);
    expect(text.includes("�")).toBe(false);
  }
});
