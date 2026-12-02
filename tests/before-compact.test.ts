import { describe, test, expect } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { buildOwnCut, detectChangedFiles } from "../src/hooks/before-compact";

const msg = (id: string, role: "user" | "assistant" | "toolResult", content = "x") => ({
  id,
  type: "message",
  message: { role, content },
});

const comp = (id: string, firstKeptEntryId?: string) => ({
  id,
  type: "compaction",
  firstKeptEntryId,
});

const toolCall = (id: string, callId: string, name = "read") => ({
  id,
  type: "message",
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id: callId, name, arguments: {} }],
  },
});

const toolResult = (id: string, callId: string, text: string) => ({
  id,
  type: "message",
  message: {
    role: "toolResult",
    toolCallId: callId,
    toolName: "read",
    content: [{ type: "text", text }],
    isError: false,
  },
});

describe("buildOwnCut", () => {
  test("no prior compaction: cuts at last user message", () => {
    const r = buildOwnCut([
      msg("m1", "user", "a"),
      msg("m2", "assistant", "b"),
      msg("m3", "user", "c"),
      msg("m4", "assistant", "d"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.firstKeptEntryId).toBe("m3");
    expect(r.messages).toHaveLength(2);
    expect(r.compactAll).toBe(false);
  });

  test("cancels with too_few_live_messages when liveMessages <= 2", () => {
    const r = buildOwnCut([
      comp("c1", "m1"),
      msg("m1", "user", "x"),
      msg("m2", "assistant", "y"),
    ]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe("too_few_live_messages");
  });

  test("orphan firstKeptEntryId triggers recovery (collect after compaction)", () => {
    // Prev compaction set firstKeptEntryId to a non-existent id (e.g. "" sentinel
    // from a previous compact-all). Recovery should collect msgs after compaction.
    const r = buildOwnCut([
      msg("old1", "user", "old"),
      msg("old2", "assistant", "old"),
      comp("c1", "ORPHAN_ID"),
      msg("m1", "user", "a"),
      msg("m2", "assistant", "b"),
      msg("m3", "user", "c"),
      msg("m4", "assistant", "d"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.firstKeptEntryId).toBe("m3");
    expect(r.messages).toHaveLength(2);
  });

  test("resumes from firstKeptEntryId after prior compaction", () => {
    const r = buildOwnCut([
      msg("old1", "user", "old"),
      msg("old2", "assistant", "old"),
      comp("c1", "m1"),
      msg("m1", "user", "a"),
      msg("m2", "assistant", "b"),
      msg("m3", "user", "c"),
      msg("m4", "assistant", "d"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.firstKeptEntryId).toBe("m3");
    expect(r.messages).toHaveLength(2);
  });

  test("single user prompt + autonomous tail: cut at mid-cycle boundary", () => {
    // The agentic scenario: user types 1 prompt, agent runs autonomously
    // (assistant + toolResult interleaved). No user > idx 0.
    // Instead of compact-all, find a completed tool-cycle boundary.
    const r = buildOwnCut([
      msg("m1", "user", "go"),
      msg("m2", "assistant", "calling tool"),
      msg("m3", "toolResult", "result"),
      msg("m4", "assistant", "more"),
      msg("m5", "toolResult", "result2"),
      msg("m6", "assistant", "done"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    // Should cut after the first completed cycle (m2→m3) or the second (m4→m5)
    // Mid-cycle logic picks nearest to midpoint of 6 = index 3
    // Cycle 1 ends at m3 (idx 3), cycle 2 ends at m5 (idx 5)
    // Distance: |3-3|=0 vs |5-3|=2, so picks m3
    expect(r.firstKeptEntryId).toBe("m4");
    expect(r.messages).toHaveLength(3); // m1, m2, m3
  });

  test("no user message: compact-all instead of cancelling", () => {
    // When there are enough live messages but none are from the user
    // (e.g., long assistant/tool chain), compact all rather than
    // cancelling and leaving the session unrecoverable.
    const r = buildOwnCut([
      msg("m1", "assistant", "a"),
      msg("m2", "assistant", "b"),
      msg("m3", "assistant", "c"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(true);
    expect(r.firstKeptEntryId).toBe("");
    expect(r.messages).toHaveLength(3);
  });

  test("compact-all then more chat: orphan recovery + normal cut", () => {
    // After a compact-all (firstKeptEntryId=""), user chats more turns,
    // next compaction should orphan-recover and find multiple users.
    const r = buildOwnCut([
      msg("o1", "user", "old"),
      msg("o2", "assistant", "old"),
      comp("c1", ""), // sentinel from prior compact-all
      msg("u1", "user", "new1"),
      msg("a1", "assistant", "reply1"),
      msg("u2", "user", "new2"),
      msg("a2", "assistant", "reply2"),
      msg("u3", "user", "new3"),
      msg("a3", "assistant", "reply3"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u3");
    expect(r.messages).toHaveLength(4); // u1, a1, u2, a2
  });

  test("compact-all then single user msg + autonomous: cut at mid-cycle boundary", () => {
    // After compact-all, only 1 user message in orphan range. Should find
    // a completed tool-cycle boundary instead of compacting all again.
    const r = buildOwnCut([
      msg("o1", "user", "old"),
      comp("c1", ""),
      msg("u1", "user", "okay"),
      msg("a1", "assistant", "x"),
      msg("t1", "toolResult", "y"),
      msg("a2", "assistant", "z"),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Single user at idx 0 of live range → mid-cycle boundary
    // Live messages: [u1, a1, t1, a2]. Midpoint=2. Completed cycle ends at t1 (idx 2).
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("a2");
  });

  test("matched tool calls do NOT push cut back to previous user", () => {
    // Regression: toolResult messages carry toolCallId at the message level,
    // not as a content part. The old code looked for part.type==="toolResult"
    // in content (which never matches), causing every toolCall to appear
    // "unmatched" and pushing the cut back one user turn.
    const r = buildOwnCut([
      msg("u1", "user", "first prompt"),
      msg("a1", "assistant", [{ type: "text", text: "let me check" }, { type: "toolCall", id: "tc_1", name: "read", arguments: { path: "foo.ts" } }]),
      { id: "t1", type: "message", message: { role: "toolResult", toolCallId: "tc_1", toolName: "read", content: [{ type: "text", text: "file contents" }], isError: false } },
      msg("u2", "user", "second prompt"),
      msg("a2", "assistant", [{ type: "text", text: "done" }]),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Cut should be at u2 (second user) since tc_1 has a matching toolResult
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
    expect(r.messages).toHaveLength(3); // u1, a1, t1
  });

  test("unmatched tool call still pushes cut back", () => {
    // When a toolCall genuinely has no toolResult, the cut should still
    // push back to keep the in-progress turn in the tail.
    const r = buildOwnCut([
      msg("u1", "user", "first prompt"),
      msg("a1", "assistant", "response 1"),
      msg("u2", "user", "second prompt"),
      msg("a2", "assistant", "response 2"),
      msg("u3", "user", "third prompt"),
      msg("a3", "assistant", [{ type: "text", text: "checking" }, { type: "toolCall", id: "tc_unmatched", name: "bash", arguments: { command: "ls" } }]),
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // tc_unmatched has no toolResult → push cut back from u3 to u2
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
  });

  test("Anthropic-style session: many matched toolCalls should not cause compact-all", () => {
    // Simulates the real Anthropic pattern: 2 user messages with many matched
    // toolCall/toolResult pairs between them. The bug caused all toolCalls to
    // appear "unmatched" → cut pushed back to first user → compact-all.
    const entries: any[] = [
      msg("u1", "user", "help me find bugs"),
    ];
    // Add 5 matched tool cycles (assistant with toolCall + toolResult)
    for (let i = 1; i <= 5; i++) {
      entries.push({ id: `a${i}`, type: "message", message: { role: "assistant", content: [
        { type: "thinking", thinking: `thinking ${i}` },
        { type: "toolCall", id: `tc_${i}`, name: "read", arguments: { path: `file${i}.ts` } },
      ] } });
      entries.push({ id: `t${i}`, type: "message", message: { role: "toolResult", toolCallId: `tc_${i}`, toolName: "read", content: [{ type: "text", text: `file ${i} contents` }], isError: false } });
    }
    // Second user message
    entries.push(msg("u2", "user", "now fix the bug"));
    // More matched tool cycles after second user
    for (let i = 6; i <= 8; i++) {
      entries.push({ id: `a${i}`, type: "message", message: { role: "assistant", content: [
        { type: "toolCall", id: `tc_${i}`, name: "edit", arguments: { path: `file${i}.ts` } },
      ] } });
      entries.push({ id: `t${i}`, type: "message", message: { role: "toolResult", toolCallId: `tc_${i}`, toolName: "edit", content: [{ type: "text", text: `edited file ${i}` }], isError: false } });
    }
    entries.push(msg("a9", "assistant", "all done"));

    const r = buildOwnCut(entries);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Cut should be at u2 — all toolCalls after u1 have matching toolResults
    // and all toolCalls after u2 also have matching toolResults
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
  });
});

describe("buildOwnCut oversized-turn guard (maxKeptTokens)", () => {
  // ~25k tokens; budget below is 10k so the guard must fire.
  const giant = "x".repeat(100_000);

  test("oversized kept turn splits at cycle boundary (giant in early cycle)", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read big file then continue"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", giant),
      toolCall("a3", "tc2"),
      toolResult("t2", "tc2", "small"),
      msg("a4", "assistant", "done"),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 10_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    // Kept tail starts after the giant's cycle; the giant is summarized.
    expect(r.firstKeptEntryId).toBe("a3");
    expect(r.messages).toHaveLength(5); // u1, a1, u2, a2, t1(giant)
    expect(
      (r.messages as any[]).some(
        (m) => m.role === "toolResult" && m.content?.[0]?.text === giant,
      ),
    ).toBe(true);
  });

  test("oversized kept turn with giant in last cycle keeps only the final assistant", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read big file at the end"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", "small"),
      toolCall("a3", "tc2"),
      toolResult("t2", "tc2", giant),
      msg("a4", "assistant", "done"),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 10_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    // Only a4 fits after the giant cycle is summarized.
    expect(r.firstKeptEntryId).toBe("a4");
    expect(r.messages).toHaveLength(7); // everything before a4, incl. giant t2
    expect(
      (r.messages as any[]).some(
        (m) => m.role === "toolResult" && m.content?.[0]?.text === giant,
      ),
    ).toBe(true);
  });

  test("kept turn that is a single oversized cycle with no trailing message falls back to compact-all", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read big file"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", giant),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 10_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(true);
    expect(r.firstKeptEntryId).toBe("");
  });

  test("turn under budget keeps the whole turn (no split)", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read small file"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", "small"),
      msg("a3", "assistant", "done"),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 10_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
    expect(r.messages).toHaveLength(2); // u1, a1
  });

  // ~5k tokens each: a turn of three fits the 40k hard cap but not a 8k target.
  const mid = "y".repeat(20_000);

  test("turn under the hard cap but over the target splits at the target", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read three files"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", mid),
      toolCall("a3", "tc2"),
      toolResult("t2", "tc2", mid),
      toolCall("a4", "tc3"),
      toolResult("t3", "tc3", mid),
      msg("a5", "assistant", "done"),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 40_000, targetKeptTokens: 8_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("a4"); // only the last ~5k cycle + a5 kept
  });

  test("turn with no boundary under the target but under the hard cap is kept whole", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read one file"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", mid + mid),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 40_000, targetKeptTokens: 8_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
  });

  test("single long agentic turn is summarized down to the target", () => {
    const entries: any[] = [
      msg("u1", "user", "implement the plan"),
      toolCall("a1", "tc1"),
      toolResult("t1", "tc1", mid),
      toolCall("a2", "tc2"),
      toolResult("t2", "tc2", mid),
      toolCall("a3", "tc3"),
      toolResult("t3", "tc3", "small"),
      toolCall("a4", "tc4"),
      toolResult("t4", "tc4", "small"),
      toolCall("a5", "tc5"),
      toolResult("t5", "tc5", "small"),
      toolCall("a6", "tc6"),
      toolResult("t6", "tc6", mid),
    ];
    const r = buildOwnCut(entries, { maxKeptTokens: 40_000, targetKeptTokens: 8_000 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    // a3..t6 ≈ 5k fits the target, a2.. ≈ 10k does not; the count midpoint
    // alone would have kept from a4.
    expect(r.firstKeptEntryId).toBe("a3");
  });

  test("without maxKeptTokens option, oversized turn is kept whole (backward compat)", () => {
    const entries: any[] = [
      msg("u1", "user", "do task"),
      msg("a1", "assistant", "ok"),
      msg("u2", "user", "read big file"),
      toolCall("a2", "tc1"),
      toolResult("t1", "tc1", giant),
      msg("a3", "assistant", "done"),
    ];
    const r = buildOwnCut(entries); // no budget → guard disabled
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.compactAll).toBe(false);
    expect(r.firstKeptEntryId).toBe("u2");
    expect(r.messages).toHaveLength(2); // u1, a1
  });
});

describe("detectChangedFiles", () => {
  test("lists files a tool call names that changed after the range began", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-vcc-mtime-"));
    const since = Date.now() - 60_000;
    for (const name of ["changed.ts", "untouched.ts", "CURRENT_TASK.md"]) writeFileSync(join(dir, name), "x");
    const old = new Date(since - 60_000);
    utimesSync(join(dir, "untouched.ts"), old, old);
    const call = (name: string, args: Record<string, unknown>) => ({ type: "toolCall", name, arguments: args });
    const messages = [
      { role: "user", content: "go", timestamp: since },
      { role: "assistant", content: [
        call("read", { path: "untouched.ts" }),
        call("bash", { command: `python3 - <<'EOF'
p = "changed.ts"
open(p, "w").write("y")
EOF
cat CURRENT_TASK.md missing.ts` }),
      ] },
    ];
    try {
      expect(detectChangedFiles(messages, dir)).toEqual(["changed.ts", "CURRENT_TASK.md"]);
      // Without timestamps (old transcripts, fixtures) nothing is guessed.
      expect(detectChangedFiles(messages.map(({ timestamp: _, ...m }: any) => m), dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
