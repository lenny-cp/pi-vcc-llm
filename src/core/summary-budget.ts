// E03-D: bounded summary construction. Pure, deterministic rendering policy.
//
// Units are JavaScript UTF-16 code units (String.prototype.length) everywhere
// in this module — never tokens, never UTF-8 bytes. Character counts are not
// measured tokenizer capacity.
//
// The policy is "bounded-when-feasible", not an unconditional hard cap:
//
//  - Mandatory content (preamble + MANDATORY_SECTIONS) is never pruned,
//    truncated or erased (D3). If mandatory content alone exceeds maxChars,
//    or the semantic rendering alone exceeds semanticMaxChars, the full
//    coherent composition is kept unchanged and the budget reports explicit
//    infeasibility with actual lengths.
//  - Historical accumulation is bounded first (D2): whole historical records
//    are dropped oldest-first, in the documented OPTIONAL_DROP_PRIORITY
//    order. Records are never cut mid-record — no JSON, text fragment or
//    code is sliced, so no surrogate pair can be split either.
//  - The semantic section is included whole or reported infeasible, never
//    cut and never silently omitted (R10 acceptance correction): when
//    mandatory content plus the section plus the join separator cannot fit
//    under maxChars, no pruning can make it fit, so the full coherent
//    composition (semantic + separator + deterministic) is kept unchanged
//    and the budget reports explicit infeasibility with the actual lengths.
//    Persisted memory integrity alone is not enough: critical semantic
//    memory must remain available in the rendered context. In every case
//    the memory also stays in the session JSONL for recall.
//  - Historical pruning follows the documented OPTIONAL_DROP_PRIORITY
//    independently of document order (R11): compile() emits Type Catalog
//    before Earlier Turns, yet Earlier Turns still drops first. Surviving
//    sections keep their original rendering order.
//  - The reported status is derived from the actual rendered component
//    lengths (R13), never assumed from the pruning loop.
//  - When nothing needs pruning, the composed output is byte-for-byte the
//    unbounded composition (parse/render round-trips exactly).

import { HEADER_NAMES, SEPARATOR } from "./summarize";
import type { SummaryBudgetV1 } from "./compaction-report";

/** Contract shape of report.summaryBudget (docs/lim-evaluation-contract.md,
 * "Bounded summary extension (E03-D)"); the canonical definitions and the
 * strict reader live in compaction-report.ts. This module only produces the
 * bounded-chars shape. */
export type { SummaryBudgetV1, SummaryBudgetPolicy, SummaryBudgetStatus, SummaryBudgetUnit } from "./compaction-report";

/** Mandatory sections (D2/D3): the current task (Session Goal), explicit
 * user constraints (User Preferences), unresolved blockers (Outstanding
 * Context) and durable source references (Files And Changes, Commits).
 * These — plus the preamble and their headers — survive every budget pass.
 * Any section header outside this list is treated as optional. */
export const MANDATORY_SECTIONS: readonly string[] = [
  "Session Goal",
  "User Preferences",
  "Outstanding Context",
  "Files And Changes",
  "Commits",
];

/** Optional historical sources in drop-priority order (most redundant
 * first). "Brief Transcript" is the brief section after the separator; the
 * others are header sections. A historical unit is one dropped record: a
 * brief block, an Earlier Turns line, a Type Catalog file entry, or a whole
 * unknown optional section. Section headers and the capBrief breadcrumb
 * crumb are not counted as units. */
export const OPTIONAL_DROP_PRIORITY: readonly string[] = [
  "Brief Transcript",
  "Earlier Turns",
  "Type Catalog",
];

/** A brief block starts at a transcript role header line; content lines of
 * other shapes (blank lines, tool detail lines) belong to the enclosing
 * block or, before the first block, to the capBrief crumb. */
const BRIEF_BLOCK_HEADER = /^\[(user|assistant|tool_error)\]/;
const TYPE_CATALOG_TRAILER = /^- \(\d+ more files with signatures omitted\)$/;
/** Bullet record start: "- text" (continuations are indented or unbulleted). */
const RECORD_START = /^- \S/;

const splitRecords = (lines: string[]): OptionalRecord[] => {
  const records: OptionalRecord[] = [];
  for (const line of lines) {
    if (RECORD_START.test(line) || records.length === 0) {
      records.push({ lines: [line] });
    } else {
      records[records.length - 1].lines.push(line);
    }
  }
  return records;
};

export interface ParsedSummary {
  preamble: string;
  sections: { header: string; body: string }[];
  /** null when the deterministic summary carries no brief section. */
  brief: { crumb: string[]; blocks: { lines: string[] }[] } | null;
}

const headerStartsHere = (text: string, at: number): boolean =>
  at === 0 || (text[at - 1] === "\n" && (at === 1 || text[at - 2] === "\n"));

/** Locate known section headers that start a line and are preceded by the
 * blank-line join (or the text start), in document order. */
const knownHeaderPositions = (text: string): { header: string; start: number }[] => {
  const found: { header: string; start: number }[] = [];
  for (const header of HEADER_NAMES) {
    const tag = `[${header}]\n`;
    let from = 0;
    for (;;) {
      const at = text.indexOf(tag, from);
      if (at === -1) break;
      if (headerStartsHere(text, at)) found.push({ header, start: at });
      from = at + 1;
    }
  }
  found.sort((a, b) => a.start - b.start);
  return found;
};

/** Title-case bracket header lines (e.g. "[Custom Section]") inside the
 * header block. Brief role headers are lowercase, so they never collide. */
const UNKNOWN_HEADER = /^\[([A-Z][A-Za-z ]*)\]\n/;

/** Extend the known header positions with unknown Title-case section headers
 * found inside the header block only (before the brief separator). Unknown
 * sections are optional; their whole body is one droppable record. */
const allHeaderPositions = (text: string): { header: string; start: number }[] => {
  const known = knownHeaderPositions(text);
  if (known.length === 0) return known;
  const lastStart = known[known.length - 1].start;
  const sepAt = text.indexOf(SEPARATOR, lastStart);
  const blockEnd = sepAt === -1 ? text.length : sepAt;
  const extra: { header: string; start: number }[] = [];
  const knownStarts = new Set(known.map((k) => k.start));
  for (let at = 0; at < blockEnd; at++) {
    if (at > 0 && text[at - 1] !== "\n") continue;
    const m = UNKNOWN_HEADER.exec(text.slice(at));
    if (m && headerStartsHere(text, at) && !knownStarts.has(at)) {
      extra.push({ header: m[1], start: at });
    }
  }
  return [...known, ...extra].sort((a, b) => a.start - b.start);
};

const parseBrief = (text: string): { crumb: string[]; blocks: { lines: string[] }[] } => {
  const lines = text.split("\n");
  const crumb: string[] = [];
  const blocks: { lines: string[] }[] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (BRIEF_BLOCK_HEADER.test(line)) {
      current = [line];
      blocks.push({ lines: current });
    } else if (current) {
      current.push(line);
    } else {
      crumb.push(line);
    }
  }
  return { crumb, blocks };
};

const renderBrief = (brief: { crumb: string[]; blocks: { lines: string[] }[] }): string => {
  const parts: string[] = [];
  if (brief.crumb.length > 0) parts.push(brief.crumb.join("\n"));
  for (const block of brief.blocks) parts.push(block.lines.join("\n"));
  return parts.join("\n");
};

/** Parse a compiled deterministic summary into preamble, known sections and
 * the brief. renderSummary(parseSummary(text)) === text for every text the
 * compiler produces (verified by tests), which is what makes the "nothing
 * pruned" budget output byte-identical. */
export const parseSummary = (text: string): ParsedSummary => {
  if (!text) return { preamble: "", sections: [], brief: null };
  const positions = allHeaderPositions(text);
  if (positions.length === 0) {
    return { preamble: text, sections: [], brief: null };
  }
  const preamble = text.slice(0, positions[0].start).replace(/\n+$/, "");
  // The brief, when present, follows the header block after SEPARATOR.
  // Records are single-line items or whole blocks, so the first separator
  // after the header block is the brief boundary.
  const lastStart = positions[positions.length - 1].start;
  const briefAt = text.indexOf(SEPARATOR, lastStart);
  const blockEnd = briefAt === -1 ? text.length : briefAt;
  const sections = positions.map((pos, i) => {
    const contentStart = pos.start + pos.header.length + 3; // "[Header]\n"
    const end = i + 1 < positions.length ? positions[i + 1].start : blockEnd;
    let body = text.slice(contentStart, end);
    if (body.endsWith("\n\n")) body = body.slice(0, -2);
    return { header: pos.header, body };
  });
  const brief = briefAt === -1 ? null : parseBrief(text.slice(briefAt + SEPARATOR.length));
  return { preamble, sections, brief };
};

/** Reassemble a parsed summary. Byte-identical to the source for any
 * compiler output (round-trip verified in tests). */
const compose = (
  preamble: string,
  sections: { header: string; body: string }[],
  brief: { crumb: string[]; blocks: { lines: string[] }[] } | null,
): string => {
  let deterministic = preamble;
  const sectionTexts = sections.map((s) => `[${s.header}]\n${s.body}`);
  if (sectionTexts.length > 0) {
    const block = sectionTexts.join("\n\n");
    deterministic = deterministic ? `${deterministic}\n\n${block}` : block;
  }
  if (brief) {
    const briefText = renderBrief(brief);
    if (briefText) {
      deterministic = deterministic ? `${deterministic}${SEPARATOR}${briefText}` : briefText;
    }
  }
  return deterministic;
};

export const renderSummary = (parsed: ParsedSummary): string =>
  compose(parsed.preamble, parsed.sections, parsed.brief);

export interface SummaryBudgetInput {
  deterministicSummary: string;
  /** The rendered semantic section (marker + headings + sections), whole. */
  semanticSection: string | null;
  maxChars: number;
  semanticMaxChars: number;
}

export interface SummaryBudgetResult {
  summary: string;
  budget: SummaryBudgetV1;
}

/** One droppable historical record: its lines, rendered joined by "\n". */
interface OptionalRecord {
  lines: string[];
}

const optionalPriority = (header: string): number => {
  const index = OPTIONAL_DROP_PRIORITY.indexOf(header);
  return index === -1 ? OPTIONAL_DROP_PRIORITY.length : index;
};

export const applySummaryBudget = (input: SummaryBudgetInput): SummaryBudgetResult => {
  const { deterministicSummary, semanticSection, maxChars, semanticMaxChars } = input;
  const parsed = parseSummary(deterministicSummary);
  const semanticLen = semanticSection === null ? 0 : semanticSection.length;

  // --- Mandatory baseline (D3): preamble + mandatory sections + their joins.
  const mandatorySections = parsed.sections.filter((s) => MANDATORY_SECTIONS.includes(s.header));
  let mandatoryChars = parsed.preamble ? parsed.preamble.length : 0;
  for (const s of mandatorySections) mandatoryChars += `[${s.header}]\n${s.body}`.length;
  const componentCount = (parsed.preamble ? 1 : 0) + mandatorySections.length;
  if (componentCount > 1) mandatoryChars += 2 * (componentCount - 1);

  // --- D3 infeasibility: the semantic rendering or the mandatory content
  // alone exceeds its budget. Never truncate, never erase: keep the full
  // coherent composition unchanged and report explicit infeasibility with
  // the actual lengths. Nothing was dropped, so droppedHistoricalUnits is 0.
  const semanticOver = semanticSection !== null && semanticLen > semanticMaxChars;
  const mandatoryOver = mandatoryChars > maxChars;
  // R10: coexistence failure (mandatory + separator + semantic rendering
  // exceeds maxChars while the semantic section alone fits semanticMaxChars)
  // is explicit infeasibility with both components preserved — never a
  // silent omission of the semantic rendering. Pruning only removes optional
  // records, so nothing can make this composition fit; it is kept whole.
  const coexistenceOver = semanticSection !== null
    && mandatoryChars + SEPARATOR.length + semanticLen > maxChars;
  if (semanticOver || mandatoryOver || coexistenceOver) {
    const finalSummary = semanticSection === null
      ? deterministicSummary
      : `${semanticSection}${SEPARATOR}${deterministicSummary}`;
    return {
      summary: finalSummary,
      budget: {
        schemaVersion: 1,
        policy: "bounded-chars",
        status: "infeasible",
        unit: "utf16-code-units",
        maxChars,
        semanticMaxChars,
        semanticChars: semanticLen,
        deterministicChars: deterministicSummary.length,
        separatorChars: semanticSection === null ? 0 : SEPARATOR.length,
        totalChars: finalSummary.length,
        droppedHistoricalUnits: 0,
      },
    };
  }

  // --- Feasible: build the prunable state.
  //
  // The infeasibility checks above guarantee the semantic section fits under
  // semanticMaxChars and that mandatory + separator + section fit under
  // maxChars, so a feasible run always includes the semantic section whole
  // (R10) — it is never cut and never silently skipped.
  const includeSemantic = semanticSection !== null;

  // Ordered section state: mandatory sections stay fixed; optional sections
  // become droppable record lists, preserving document order.
  const ordered = parsed.sections.map((s) => {
    if (MANDATORY_SECTIONS.includes(s.header)) {
      return { mandatory: true as const, header: s.header, body: s.body };
    }
    const lines = s.body === "" ? [] : s.body.split("\n");
    const priority = optionalPriority(s.header);
    if (s.header === "Type Catalog") {
      // Each file entry is one record ("- file:" plus its indented
      // signatures); the omitted-files trailer is not a unit and is dropped
      // with the section. The whole section disappears once its records do.
      const trailer = lines.filter((l) => TYPE_CATALOG_TRAILER.test(l));
      const content = lines.filter((l) => !TYPE_CATALOG_TRAILER.test(l));
      return { mandatory: false as const, header: s.header, priority, records: splitRecords(content), trailer };
    }
    if (s.header === "Earlier Turns") {
      // Bullet records, chronological, oldest first.
      return { mandatory: false as const, header: s.header, priority, records: splitRecords(lines), trailer: [] as string[] };
    }
    // Unknown optional section: the whole body is one record.
    return {
      mandatory: false as const, header: s.header, priority,
      records: lines.length > 0 ? [{ lines }] : [], trailer: [] as string[],
    };
  });
  let briefState = parsed.brief
    ? { crumb: parsed.brief.crumb, blocks: parsed.brief.blocks.map((b) => ({ lines: [...b.lines] })) }
    : null;

  const renderDeterministic = (): string =>
    compose(parsed.preamble, ordered.flatMap((entry) => {
      if (entry.mandatory) return [{ header: entry.header, body: entry.body }];
      if (entry.records.length === 0) return [];
      return [{ header: entry.header, body: [...entry.records.flatMap((r) => r.lines), ...entry.trailer].join("\n") }];
    }), briefState && briefState.blocks.length > 0 ? briefState : null);

  let dropped = 0;
  const totalWith = (deterministic: string): number =>
    deterministic.length + (includeSemantic ? SEPARATOR.length + semanticLen : 0);

  let deterministic = renderDeterministic();
  let total = totalWith(deterministic);
  // Drop one whole historical record per pass, oldest first, in the
  // documented priority order, until the final summary fits.
  while (total > maxChars) {
    const before = total;
    if (briefState && briefState.blocks.length > 0) {
      briefState.blocks.shift();
    } else {
      // R11: drop from the section with the highest documented priority
      // (lowest OPTIONAL_DROP_PRIORITY index), independent of document
      // order — compile() emits Type Catalog (priority 2) before Earlier
      // Turns (priority 1), yet Earlier Turns still drops first. Ties among
      // unknown sections keep document order. Surviving sections keep their
      // original rendering order because rendering walks `ordered` as-is.
      let target: (typeof ordered)[number] | null = null;
      for (const entry of ordered) {
        if (entry.mandatory || entry.records.length === 0) continue;
        if (target === null || entry.priority < target.priority) target = entry;
      }
      if (target === null) break; // only mandatory content remains; it already fits
      target.records.shift();
    }
    dropped++;
    const next = renderDeterministic();
    total = totalWith(next);
    if (total >= before) break; // defensive: a drop must strictly shrink the summary
    deterministic = next;
  }

  const finalSummary = includeSemantic
    ? `${semanticSection}${SEPARATOR}${deterministic}`
    : deterministic;
  // R13: the status is derived from the actual rendered component lengths,
  // never assumed from the pruning loop. within-budget may only be claimed
  // when both measured limits hold; anything else is explicit infeasibility.
  const renderedSemanticChars = includeSemantic ? semanticLen : 0;
  const overBudget = finalSummary.length > maxChars
    || renderedSemanticChars > semanticMaxChars;
  return {
    summary: finalSummary,
    budget: {
      schemaVersion: 1,
      policy: "bounded-chars",
      status: overBudget ? "infeasible" : "within-budget",
      unit: "utf16-code-units",
      maxChars,
      semanticMaxChars,
      semanticChars: renderedSemanticChars,
      deterministicChars: deterministic.length,
      separatorChars: includeSemantic ? SEPARATOR.length : 0,
      totalChars: finalSummary.length,
      droppedHistoricalUnits: dropped,
    },
  };
};