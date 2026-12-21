import { createHash } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import type { NormalizedBlock } from "../types";
import { FILE_READ_TOOLS, FILE_WRITE_TOOLS } from "../extract/shared-symbols";
import { extractPath } from "./tool-args";
import { sanitize } from "./sanitize";
import { clip, textOf } from "./content";

type Event = {
  path: string;
  op: "read" | "changed" | "checked" | "attempted";
  range?: string;
  fingerprint?: string;
  tool?: string;
};
export type FileIndex = { schemaVersion: 1; events: Event[] };
type FileState = {
  path: string; changed: boolean; checked?: string; attempted?: boolean;
  reads: Map<string, string>; stale: boolean; recent: boolean;
};

function priorIndexes(branch: unknown[]): FileIndex[] {
  return branch.flatMap(value => {
    const e = value as { type?: string; details?: { compactor?: string; fileIndex?: FileIndex } };
    const index = e?.details?.fileIndex;
    return e?.type === "compaction" && e.details?.compactor === "pi-vcc" &&
      index?.schemaVersion === 1 && Array.isArray(index.events) ? [index] : [];
  });
}

function fold(indexes: FileIndex[], fresh?: FileIndex) {
  const files = new Map<string, FileState>();
  for (const index of fresh ? [...indexes, fresh] : indexes) {
    for (const event of index.events) {
      if (!event || typeof event.path !== "string") continue;
      const file: FileState = files.get(event.path) ?? {
        path: event.path, changed: false, stale: false, recent: false, reads: new Map(),
      };
      if (event.op === "changed") {
        file.stale ||= file.reads.size > 0;
        file.reads.clear();
        file.changed = true;
        file.checked = undefined;
        file.attempted = false;
      } else if (event.op === "attempted") {
        file.attempted = true;
        file.checked = undefined;
      } else if (event.op === "checked" && file.changed && typeof event.tool === "string") {
        file.checked = event.tool;
      } else if (event.op === "read" && typeof event.range === "string" && typeof event.fingerprint === "string") {
        const old = file.reads.get(event.range);
        if (old && old !== event.fingerprint) {
          file.stale = true;
          file.checked = undefined;
          file.reads.clear();
        }
        file.reads.set(event.range, event.fingerprint);
      }
      file.recent = index === fresh;
      files.delete(event.path);
      files.set(event.path, file);
    }
  }
  const rank = (f: FileState) => f.changed && !f.checked ? 0 : f.attempted ? 1 : f.changed ? 2 : 3;
  return [...files.values()].reverse().sort((a,b) => rank(a) - rank(b) || Number(b.recent) - Number(a.recent));
}

const label = (file: FileState) => [
  file.changed ? file.checked ? "check passed: " + file.checked : "changed, unverified" : file.attempted ? "attempt only" : "read",
  file.stale ? "old read stale" : "", file.attempted && file.changed ? "later attempt" : "",
].filter(Boolean).join(", ");

export function buildFileIndex(branch: unknown[], blocks: NormalizedBlock[], messages: Message[],
  extra: string[], previous?: string) {
  const prior = priorIndexes(branch);
  const index: FileIndex = { schemaVersion: 1, events: [] };
  const events = index.events;
  // Import legacy paths once. All subsequent checkpoints store only new observations.
  if (!prior.length && previous) {
    const section = previous.split("[Files And Changes]\n")[1]?.split("\n\n")[0] ?? "";
    for (const line of section.split("\n")) {
      const match = line.match(/^- (Read|Modified|Created): (.*)$/);
      if (!match) continue;
      for (const path of match[2].replace(/\+recall: /g, "").split(", ")) {
        if (path) events.push({ path, op: match[1] === "Read" ? "read" : "changed" });
      }
    }
  }
  const results = new Map(messages.flatMap(m => m.role === "toolResult" ? [[m.toolCallId, m] as const] : []));
  for (const b of blocks) {
    if (b.kind !== "tool_call") continue;
    const raw = extractPath(b.args);
    if (!raw) continue;
    const path = sanitize(raw).replace(/\n/g, " ").trim();
    if (!path) continue;
    const msg = messages[b.sourceIndex ?? -1];
    const call = msg?.role === "assistant" && Array.isArray(msg.content)
      ? msg.content.find(p => p.type === "toolCall" && p.name === b.name && p.arguments === b.args) : undefined;
    const result = call?.type === "toolCall" ? results.get(call.id) : undefined;
    if (FILE_WRITE_TOOLS.has(b.name)) {
      events.push({ path, op: result?.isError === false ? "changed" : "attempted" });
    } else if (FILE_READ_TOOLS.has(b.name)) {
      if (result?.isError) continue;
      const text = result && textOf(result.content);
      const range = [b.args.offset ?? 1, b.args.limit ?? "end"].map(v =>
        typeof v === "number" && Number.isSafeInteger(v) ? v : v === "end" ? v : "?").join(":");
      events.push({ path, op: "read", ...(text ? { range,
        fingerprint: createHash("sha256").update(text).digest("hex").slice(0, 16) } : {}) });
    } else if (["validate_file", "check_file", "test_file"].includes(b.name) && result?.isError === false) {
      events.push({ path, op: "checked", tool: b.name });
    }
  }
  for (const path of extra) events.push({ path, op: "changed" });
  const files = fold(prior, index);
  const lines: string[] = [];
  let size = 0;
  for (const file of files) {
    if (!file.recent && !file.changed && !file.attempted) continue;
    const line = label(file) + " — " + file.path;
    if (size + line.length + 3 > 2800) continue;
    lines.push(line);
    size += line.length + 3;
  }
  if (files.length) lines.unshift(`${files.length} files, ${files.filter(f => (f.changed && !f.checked) || f.attempted).length} pending, ${files.length - lines.length} indexed only. vcc_recall source=files:1`);
  return { index, lines };
}

export function indexedFileCount(branch: unknown[]): number | null {
  const indexes = priorIndexes(branch);
  if (!indexes.length) return null;
  const paths = new Set<string>();
  for (const index of indexes) {
    for (const event of index.events) if (typeof event?.path === "string") paths.add(event.path);
  }
  return paths.size;
}

export function recallFiles(branch: unknown[], request: string) {
  const [, pageText, ...filter] = request.split(":");
  const page = Number(pageText ?? 1);
  if (!Number.isSafeInteger(page) || page < 1) return "Use files:1 or files:1:path fragment";
  const query = filter.join(":").toLowerCase();
  const files = fold(priorIndexes(branch)).filter(f => f.path.toLowerCase().includes(query));
  const rows = files.slice((page - 1) * 10, page * 10).map(f => {
    const ranges = [...f.reads.keys()].slice(-4).join(", ");
    return clip(sanitize(f.path), 280) + " — " + label(f) + (ranges ? " (read offset:limit " + ranges + ")" : "");
  });
  return [`File index page ${page}/${Math.ceil(files.length / 10)} (${files.length} matches)`, ...rows].join("\n");
}
