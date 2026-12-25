import type { Message } from "@earendil-works/pi-ai";
import { renderMessage, type RenderedEntry } from "./render-entries";
import { forEachSessionEntry } from "./jsonl";

interface LoadedMessages {
  rendered: RenderedEntry[];
  rawMessages: Message[];
}

export const loadAllMessages = (
  sessionFile: string,
  full: boolean,
  allowedEntryIds?: Set<string>,
  entryFilter?: (globalIndex: number) => boolean,
  recentLimit?: number,
): LoadedMessages => {
  const rendered: RenderedEntry[] = [];
  const rawMessages: Message[] = [];
  let messageIndex = 0;
  // Recent history only needs the last few matches. Defer rendering until
  // the scan finishes so large older tool results are never formatted.
  const indices: number[] = [];
  forEachSessionEntry(sessionFile, e => {
    if (e.type !== "message" || !e.message) return;
    const index = messageIndex++;
    if (allowedEntryIds && !allowedEntryIds.has(e.id)) return;
    if (entryFilter && !entryFilter(index)) return;
    if (e.message.role === "bashExecution" && e.message.excludeFromContext) return;

    if (recentLimit !== undefined && rawMessages.length >= recentLimit) {
      rawMessages.shift();
      indices.shift();
    }
    rawMessages.push(e.message);
    indices.push(index);
  });
  for (let i = 0; i < rawMessages.length; i++) {
    rendered.push(renderMessage(rawMessages[i], indices[i], full));
  }
  return { rendered, rawMessages };
};

/** Keep zero-based session ordinals stable. A scoped lookup may only select
 * a checkpoint on the active branch and only render messages on that branch. */
export function resolveCompactionMessageRange(
  sessionFile: string, scope: string, lineage: Set<string>,
): [number, number] | undefined {
  const match = /^compaction:(latest|\d+)$/.exec(scope);
  if (!match) return undefined;
  const ids = new Map<string, number>();
  let index = 0;
  let ordinal = 0;
  let selected: [number, number] | undefined;
  forEachSessionEntry(sessionFile, e => {
    if (e.type === "message" && e.message) {
      if (lineage.has(e.id)) ids.set(e.id, index);
      index++;
      return;
    }
    if (e.type !== "compaction" || e.details?.compactor !== "pi-vcc") return;
    const current = ordinal++;
    if (!lineage.has(e.id) || (match[1] !== "latest" && current !== Number(match[1]))) return;
    selected = undefined;
    const range = e.details.messageRange;
    if (!Array.isArray(range) || range.length !== 2) return;
    const start = ids.get(range[0]);
    const last = ids.get(range[1]);
    if (start === undefined || last === undefined) return;
    // The fork stores the first kept ID at the right boundary. Some older
    // sessions instead name the last included message.
    const end = last - Number(range[1] === e.firstKeptEntryId);
    if (start <= end) selected = [start, end];
  });
  return selected;
}
