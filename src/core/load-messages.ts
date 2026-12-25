import { readFileSync } from "fs";
import type { Message } from "@earendil-works/pi-ai";
import { renderMessage, type RenderedEntry } from "./render-entries";

interface LoadedMessages {
  rendered: RenderedEntry[];
  rawMessages: Message[];
}

export const loadAllMessages = (
  sessionFile: string,
  full: boolean,
  allowedEntryIds?: Set<string>,
  /** Optional filter by global message index (for compaction-scoped searches) */
  entryFilter?: (globalIndex: number) => boolean,
): LoadedMessages => {
  const content = readFileSync(sessionFile, "utf-8");
  const entries: any[] = [];
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    try { entries.push(JSON.parse(line)); } catch {}
  }
  const rendered: RenderedEntry[] = [];
  const rawMessages: Message[] = [];
  let messageIndex = 0;
  for (const e of entries) {
    const isMessage = e.type === "message" && e.message;
    if (!isMessage) continue;

    const allowed = (!allowedEntryIds || allowedEntryIds.has(e.id)) &&
      (!entryFilter || entryFilter(messageIndex));
    // Pi omits !! shell commands from model context. Keep their global
    // positions reserved so later #N references still point to the same entry.
    const excluded = e.message.role === "bashExecution" && e.message.excludeFromContext;
    if (allowed && !excluded) {
      rendered.push(renderMessage(e.message, messageIndex, full));
      rawMessages.push(e.message);
    }
    messageIndex++;
  }

  return { rendered, rawMessages };
};
