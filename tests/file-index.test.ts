import { expect, test } from "bun:test";
import { buildFileIndex, recallFiles } from "../src/core/file-index";
import { normalize } from "../src/core/normalize";
import { compile } from "../src/core/summarize";

const pair = (name: string, id: string, text: string, isError = false, offset = 1): any[] => [
  { role: "assistant", content: [{ type: "toolCall", name, id, arguments: { path: "a, b.ts", offset, limit: 5 } }] },
  { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }], isError },
];
function cut(branch: any[], messages: any[], extra: string[] = []) {
  const { index, lines } = buildFileIndex(branch, normalize(messages), messages, extra);
  return { type: "compaction", details: { compactor: "pi-vcc", fileIndex: index }, lines };
}
test("a bounded overview retains pending changes and paginates inactive paths", () => {
  const paths = Array.from({ length: 500 }, (_, i) => "very-long-file-name-" + i + ".ts");
  const first = cut([], [], paths);
  expect(first.lines.join("\n").length).toBeLessThan(3000);
  expect(first.lines[0]).toContain("500 pending");
  expect(recallFiles([first], "files:50")).toContain(paths[0]);
  const next = cut([first], pair("read", "r", "sample"));
  expect(next.details.fileIndex.events).toHaveLength(1);
  expect(recallFiles([first, next], "files:1:a, b")).toContain("1:5");
});
test("matching ranges invalidate earlier read fingerprints, checks expire on write", () => {
  const first = cut([], [...pair("edit", "e", "ok"), ...pair("check_file", "c", "ok"), ...pair("read", "r", "private")]);
  expect(first.lines.join()).toContain("check passed");
  expect(JSON.stringify(first.details)).not.toContain("private");
  const other = cut([first], pair("read", "x", "different", false, 5));
  expect(other.lines.join()).not.toContain("stale");
  const next = cut([first, other], pair("read", "y", "different"));
  expect(next.lines.join()).toContain("old read stale");
  expect(next.lines.join()).toContain("unverified");
  expect(cut([first], pair("write", "w", "ok")).lines.join()).toContain("unverified");
  expect(cut([], pair("edit", "f", "error", true)).lines.join()).toContain("attempt only");
});
test("legacy file section migrates without growing again on merge", () => {
  const previousSummary = "[Files And Changes]\n- Modified: important.ts, +recall: old.ts\n- Read: old-read.ts";
  const messages = pair("read", "r", "hello");
  const summary = compile({ messages, previousSummary, fileOverview: blocks =>
    buildFileIndex([], blocks, messages, [], previousSummary).lines });
  expect(summary).toContain("important.ts");
  expect(summary).toContain("old.ts");
  expect(summary).toContain("a, b.ts");
  expect(summary).not.toContain("+recall:");
});
