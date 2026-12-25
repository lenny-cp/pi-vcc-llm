import { Type } from "typebox";
import { recallCheckpointSources } from "../semantic/memory";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadAllMessages, resolveCompactionMessageRange } from "../core/load-messages";
import { searchEntries, type SearchHit } from "../core/search-entries";
import { formatRecallOutput, limitRecall } from "../core/format-recall";
import { getActiveLineageEntryIds } from "../core/lineage";
import { normalizeRecallScope } from "../core/recall-scope";
import { renderMessage } from "../core/render-entries";
import type { Message } from "@earendil-works/pi-ai";

const DEFAULT_RECENT = 25;
const PAGE_SIZE = 5;

export const invalidExpandIndices = (requested: number[], available: Set<number>): number[] =>
  requested.filter((i) => !Number.isInteger(i) || !available.has(i));

const reply = (text: string) => ({
  content: [{ type: "text" as const, text: limitRecall(text) }], details: undefined,
});

export const registerRecallTool = (pi: ExtensionAPI) => {
  pi.registerTool({
    name: "vcc_recall",
    label: "VCC Recall",
    description:
      "Search session history. Defaults to active lineage; use scope:'all' to include off-lineage branches." +
      " Use source:'memory' for working and session state, 'history:1:terms' to find past tasks, 'at:<id>' to inspect one, 'files:1:path' for file activity. " +
      "Use scope:'compaction:N' to search within a specific compaction's message range.",
    promptSnippet:
      "vcc_recall: Search history; default scope is active lineage. " +
      "Use scope:'all' for off-lineage branches. " +
      "Use scope:'compaction:N' or scope:'compaction:latest' for targeted search within a compaction segment. " +
      "expand:[indices] returns expanded entries within the 50 KiB reply limit, composable with query to expand matched results.",
    parameters: Type.Object({
      source: Type.Optional(Type.String({ description: "Active branch only. Use alone: memory, history:1[:terms], at:<id>[:list|:<key>], list, <key>, files:1[:path]." })),
      query: Type.Optional(
        Type.String({ description: "Search terms or regex pattern (e.g. 'hook|inject', 'fail.*build'). Multi-word = OR ranked by relevance." }),
      ),
      expand: Type.Optional(
        Type.Array(Type.Number(), { description: "Entry indices to expand within the 50 KiB reply limit. Works alone (any index in scope) or alongside query (expands matching entries on the current page)." }),
      ),
      page: Type.Optional(
        Type.Number({ description: "Page number (1-based) for paginated search results. Default: 1." }),
      ),
      scope: Type.Optional(
        Type.String({ description: "Search scope. Options: 'lineage' (default), 'all' (entire session), 'compaction:N' (zero-based session index, active branch), 'compaction:latest' (most recent compaction segment)." }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (params.source !== undefined) {
        const text = Object.keys(params).some(k => k !== "source")
          ? "Use source alone without query, expand, page or scope."
          : recallCheckpointSources(ctx.sessionManager.getBranch(), params.source.trim());
        return reply(text);
      }
      const sessionFile = ctx.sessionManager.getSessionFile();
      if (!sessionFile) {
        return reply("No session file available.");
      }

      const rawScope = normalizeRecallScope(params.scope);
      const scopeStr = String(params.scope ?? "").toLowerCase();
      const isCompactionScope = scopeStr.startsWith("compaction:");

      const lineageEntryIds = rawScope === "all" ? undefined : getActiveLineageEntryIds(ctx.sessionManager, false);
      let entryFilter: ((idx: number) => boolean) | undefined;
      let scopeLabel = "";

      if (isCompactionScope && lineageEntryIds) {
        const range = resolveCompactionMessageRange(sessionFile, scopeStr, lineageEntryIds);
        if (!range) {
          return reply(`No compaction found for scope: ${scopeStr}. Use scope:'lineage' (default) or scope:'all'.`);
        }
        const [start, end] = range;
        entryFilter = (idx: number) => idx >= start && idx <= end;
        scopeLabel = ` (scope: ${scopeStr}, messages [#${start}, #${end}])`;
      }

      const expandSet = new Set(params.expand ?? []);
      const hasExpand = expandSet.size > 0;

      if (hasExpand && !params.query?.trim()) {
        const { rendered: fullMsgs } = loadAllMessages(sessionFile, true, lineageEntryIds,
          i => expandSet.has(i) && (!entryFilter || entryFilter(i)));
        const requested = [...expandSet];
        const byIndex = new Map(fullMsgs.map((m) => [m.index, m]));
        const invalid = invalidExpandIndices(requested, new Set(byIndex.keys()));
        if (invalid.length > 0) {
          return reply(`Cannot expand indices outside ${rawScope === "all" ? "session history" : "active lineage"}${scopeLabel}: ${invalid.join(", ")}`);
        }

        const expanded = requested.map((i) => byIndex.get(i)).filter((m): m is NonNullable<typeof m> => Boolean(m));
        const output = (scopeLabel || (rawScope === "all" ? "Scope: all" : "")) + "\n" + formatRecallOutput(expanded);
        return reply(output);
      }

      const { rendered: msgs, rawMessages } = loadAllMessages(sessionFile, false, lineageEntryIds,
        entryFilter, params.query?.trim() ? undefined : DEFAULT_RECENT);
      const allResults = params.query?.trim()
        ? searchEntries(msgs, rawMessages, params.query)
        : msgs.slice(-DEFAULT_RECENT);

      if (params.query?.trim()) {
        const searchScopeLabel = scopeLabel || (rawScope === "all" ? " (scope: all)" : "");
        const page = Math.max(1, params.page ?? 1);
        const totalPages = Math.ceil(allResults.length / PAGE_SIZE);
        // Cap pages: don't let the agent page through hundreds of results.
        // If totalPages is too large, suggest narrowing the query instead.
        const MAX_PAGES = 5;
        if (allResults.length > 0 && page > Math.min(totalPages, MAX_PAGES)) {
          return reply(`Too many results to page through (${allResults.length} matches across ${totalPages} pages). Try a more specific query or use scope:'compaction:N' to narrow the range${searchScopeLabel}.`);
        }
        const start = (page - 1) * PAGE_SIZE;
        const pageResults = allResults.slice(start, start + PAGE_SIZE) as SearchHit[];
        const header = totalPages > 1
          ? `Page ${page}/${totalPages} (${allResults.length} total matches${searchScopeLabel})`
          : `${allResults.length} matches${searchScopeLabel}`;

        // Compose: when expand indices accompany a query, swap the truncated
        // snippet for full untruncated content on any paged result whose
        // index is in expandSet. rawMessages (loaded above with full=false)
        // are parallel to `msgs`, so we re-render only the requested
        // indices at full=true instead of re-reading the session file.
        const expanded: number[] = [];
        if (hasExpand) {
          const msgByIndex = new Map<number, Message>();
          for (let i = 0; i < msgs.length; i++) {
            msgByIndex.set(msgs[i].index, rawMessages[i]);
          }
          for (const r of pageResults) {
            if (!expandSet.has(r.index)) continue;
            const raw = msgByIndex.get(r.index);
            if (!raw) continue;
            const full = renderMessage(raw, r.index, true);
            // formatEntry prefers `snippet` for matched entries; set both
            // so the full content renders regardless of match state.
            r.snippet = full.summary;
            r.summary = full.summary;
            expanded.push(r.index);
          }
        }

        const footerParts: string[] = [];
        if (page < totalPages && page < MAX_PAGES) {
          footerParts.push(`--- Use page:${page + 1} for more results ---`);
        } else if (totalPages > MAX_PAGES) {
          footerParts.push(`--- Results truncated at ${MAX_PAGES} pages. Use a more specific query or scope to narrow results. ---`);
        }
        if (hasExpand) {
          const notExpanded = [...expandSet].filter((i) => !expanded.includes(i));
          const noun = expanded.length === 1 ? "entry" : "entries";
          if (expanded.length > 0 && notExpanded.length === 0) {
            footerParts.push(`--- expanded ${expanded.length} ${noun} to full content ---`);
          } else if (expanded.length > 0) {
            footerParts.push(`--- expanded ${expanded.length} ${noun} to full content; not on this page: ${notExpanded.join(", ")} ---`);
          } else if (notExpanded.length > 0) {
            footerParts.push(`--- no expand indices on this page: ${notExpanded.join(", ")} ---`);
          }
        }
        const footer = footerParts.length ? "\n" + footerParts.join("\n") : "";
        const output = formatRecallOutput(pageResults, params.query, header) + footer;
        return reply(output);
      }

      const output = (scopeLabel || (rawScope === "all" ? "Scope: all" : "")) + "\n" + formatRecallOutput(allResults, params.query);
      return reply(output);
    },
  });
};

