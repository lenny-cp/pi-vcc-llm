import type { NestedCall, NormalizedBlock } from "../types";
import { clip } from "./content";
import { extractPath } from "./tool-args";
import { sanitize } from "./sanitize";

/**
 * Tool calls a tool made while it ran, such as the calls of a codemode
 * script. Pi records them as `nestedCalls` on the calling tool's result
 * message: what ran, with its arguments and status. Results are not recorded.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The nested calls recorded on a tool result message. Pi omits arguments over its size limit; they read as `{}`. */
export const nestedCallsOf = (msg: unknown): NestedCall[] => {
  const calls = isRecord(msg) && msg.role === "toolResult" && isRecord(msg.nestedCalls) ? msg.nestedCalls.calls : undefined;
  if (!Array.isArray(calls)) return [];
  const out: NestedCall[] = [];
  for (const call of calls) {
    if (!isRecord(call) || typeof call.name !== "string" || !call.name) continue;
    if (call.status !== "ok" && call.status !== "error" && call.status !== "unfinished") continue;
    out.push({
      name: call.name,
      args: isRecord(call.arguments) ? call.arguments : {},
      ...(call.status === "error" || call.status === "unfinished" ? { status: call.status } : {}),
      ...(typeof call.error === "string" && call.error ? { error: call.error } : {}),
    });
  }
  return out;
};

/**
 * Blocks with each tool call followed by its nested calls as tool calls of
 * their own, under the parent's `#N`. For extractors that read tool calls
 * (files, commits, tracked commands), so a call made from a script counts
 * like one the model made directly. Pi records what a nested call printed only
 * when it failed (the start of it, as `error`); one that succeeded has the
 * script's result, marked `shared` when the script made other calls too. One
 * still running when the script ended is not known to have done anything, and
 * counts as failed.
 */
export const withNestedCalls = (blocks: NormalizedBlock[], forCommits = false): NormalizedBlock[] =>
  blocks.flatMap((b): NormalizedBlock[] => {
    if (b.kind !== "tool_call" || !b.nested?.length) return [b];
    const succeeded = { text: forCommits ? b.result?.text ?? "" : "", isError: false, ...(b.nested.length > 1 || b.incomplete ? { shared: true } : {}) };
    return [b, ...b.nested.map((n): NormalizedBlock => ({
      kind: "tool_call",
      name: n.name,
      args: n.args,
      sourceIndex: b.sourceIndex,
      result: n.status ? { text: sanitize(n.error ?? ""), isError: true } : succeeded,
    }))];
  });

/** Only include action metadata, never file bodies or the whole script. */
export function nestedSummary(calls: NestedCall[], incomplete: boolean, limit: number): string {
  const clean = (text: string) => sanitize(text).replace(/\s+/g, " ").trim();
  const labels = calls.slice(0, limit).map(call => {
    const target = extractPath(call.args) ?? call.args.command ?? call.args.query;
    const value = typeof target === "string" ? clip(clean(target), 100) : "";
    const status = call.status ? ` [${call.status}]` : "";
    return clip(clean(call.name), 48) + (value ? ` "${value}"` : "") + status;
  });
  if (calls.length > limit) labels.push(`+${calls.length - limit} more`);
  if (incomplete) labels.push("[partial trace]");
  return labels.join(", ");
}
