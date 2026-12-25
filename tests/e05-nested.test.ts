import { expect, test } from "bun:test";
import { normalize } from "../src/core/normalize";
import { buildSections } from "../src/core/build-sections";
import { buildFileIndex } from "../src/core/file-index";
import { renderMessage } from "../src/core/render-entries";
import { searchEntries } from "../src/core/search-entries";

const trace = (calls: unknown[], complete = true): any[] => [
  { role: "assistant", content: [{ type: "toolCall", name: "codemode", arguments: { code: "run()" }, id: "s" }] },
  { role: "toolResult", toolName: "codemode", toolCallId: "s", isError: false,
    content: [{ type: "text", text: "export function unrelated() {}" }], nestedCalls: { calls, complete } },
];

test("nested calls retain their own status, without sharing file contents or result symbols", () => {
  const messages = trace([
    { name: "read", arguments: { path: "input.ts" }, status: "ok" },
    { name: "write", arguments: { path: "output.ts", content: "private-body" }, status: "ok" },
    { name: "edit", arguments: { path: "unfinished.ts" }, status: "unfinished" },
    { name: "bash", arguments: { command: "bun test" }, status: "error" },
    { name: "edit", arguments: { path: "invalid.ts" }, status: "unknown" },
    { name: "read", argumentsBytes: 24000, status: "ok" },
  ], false);
  const blocks = normalize(messages);
  const sections = buildSections({ blocks });
  expect(sections.briefTranscript).toContain('read "input.ts"');
  expect(sections.briefTranscript).toContain("[partial trace]");
  expect(sections.briefTranscript).toContain("[unfinished]");
  expect(sections.typeCatalog.join()).not.toContain("unrelated");
  const index = buildFileIndex([], blocks, messages, []).index;
  expect(index.events).toEqual([
    { path: "input.ts", op: "read" }, { path: "output.ts", op: "changed" },
    { path: "unfinished.ts", op: "attempted" },
  ]);
  const entry = renderMessage(messages[1], 17);
  expect(entry.summary).toContain('bash "bun test" [error]');
  expect(entry.summary).not.toContain("private-body");
  expect(searchEntries([entry], [messages[1]], "output.ts")[0].index).toBe(17);
  expect(searchEntries([entry], [messages[1]], "private-body")).toEqual([]);
});

test("actions outside the short preview remain searchable and expandable", () => {
  const [, message] = trace(Array.from({ length: 60 }, (_, i) =>
    ({ name: "read", arguments: { path: "file" + i + ".ts" }, status: "ok" })));
  const entry = renderMessage(message, 4);
  expect(entry.summary).toContain("+48 more");
  expect(searchEntries([entry], [message], "file59.ts")[0].index).toBe(4);
  expect(renderMessage(message, 4, true).summary).toContain("file59.ts");
});
