import type { SemanticCompactionSettings } from "../core/settings";
import {
  SemanticClientError,
  requestSemanticCompletion,
  type SemanticClientFailure,
} from "./client";
import {
  SemanticMemorySchema,
  TEXT_MAX_CHARS,
  emptySemanticMemory,
  firstSchemaIssue,
  parseSemanticMemory,
  repairSemanticMemory,
  type SemanticMemory,
} from "./schema";
import {
  buildSemanticInput,
  type SemanticMessageSource,
} from "./input";

export const SEMANTIC_MEMORY_CUSTOM_TYPE = "pi-vcc-semantic-memory-v1";
const SEMANTIC_SUMMARY_MARKER = "<!-- pi-vcc-semantic:v1 -->";

export type SemanticFailureCode =
  | SemanticClientFailure
  | "endpoint-policy"
  | "insufficient-context"
  | "invalid-json"
  | "schema-validation"
  | "persistence"
  | "internal";

export class SemanticCompactionError extends Error {
  constructor(
    public readonly code: SemanticFailureCode,
    /** First schema violation ("path: rule"), never model text. */
    public readonly schemaIssue?: string,
  ) {
    super(code);
    this.name = "SemanticCompactionError";
  }
}

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();
const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const evidence = (ids: string[] | undefined, knownIds: Set<string>): string[] | undefined => {
  if (!ids) return undefined;
  const normalized = [...new Set(ids.map(oneLine).filter((id) => knownIds.has(id)))]
    .sort(compareText);
  return normalized.length ? normalized : undefined;
};

const dedupeById = <T extends { id: string }>(items: T[]): T[] => {
  const byId = new Map<string, T>();
  for (const item of items) byId.set(item.id, item);
  return [...byId.values()];
};

const normalizeSemanticMemory = (
  memory: SemanticMemory,
  updatedAt: string,
  knownIds: Set<string>,
): SemanticMemory => {
  const currentState = memory.currentState
    ? {
        summary: oneLine(memory.currentState.summary),
        lastValidatedResult: memory.currentState.lastValidatedResult
          ? oneLine(memory.currentState.lastValidatedResult) || undefined
          : undefined,
        nextAction: memory.currentState.nextAction
          ? oneLine(memory.currentState.nextAction) || undefined
          : undefined,
        evidenceEntryIds: evidence(memory.currentState.evidenceEntryIds, knownIds),
      }
    : undefined;
  const textItems = <T extends { id: string; text: string; evidenceEntryIds?: string[] }>(
    items: T[],
  ): T[] => dedupeById(items.map((item) => ({
    ...item,
    id: oneLine(item.id),
    text: oneLine(item.text),
    evidenceEntryIds: evidence(item.evidenceEntryIds, knownIds),
  })).filter((item) => item.id && item.text))
    .sort((a, b) => compareText(a.text, b.text) || compareText(a.id, b.id));

  const decisions = dedupeById(memory.decisions.map((item) => ({
    ...item,
    id: oneLine(item.id),
    decision: oneLine(item.decision),
    rationale: item.rationale ? oneLine(item.rationale) || undefined : undefined,
    evidenceEntryIds: evidence(item.evidenceEntryIds, knownIds),
  })).filter((item) => item.id && item.decision))
    .sort((a, b) => compareText(a.decision, b.decision) || compareText(a.id, b.id));

  const rejectedApproaches = dedupeById(memory.rejectedApproaches.map((item) => ({
    ...item,
    id: oneLine(item.id),
    approach: oneLine(item.approach),
    reason: item.reason ? oneLine(item.reason) || undefined : undefined,
    evidenceEntryIds: evidence(item.evidenceEntryIds, knownIds),
  })).filter((item) => item.id && item.approach))
    .sort((a, b) => compareText(a.approach, b.approach) || compareText(a.id, b.id));

  const openQuestions = dedupeById(memory.openQuestions.map((item) => ({
    ...item,
    id: oneLine(item.id),
    question: oneLine(item.question),
    evidenceEntryIds: evidence(item.evidenceEntryIds, knownIds),
  })).filter((item) => item.id && item.question))
    .sort((a, b) => compareText(a.question, b.question) || compareText(a.id, b.id));

  return {
    schemaVersion: 1,
    updatedAt,
    ...(currentState?.summary ? { currentState } : {}),
    goals: textItems(memory.goals),
    findings: textItems(memory.findings),
    decisions,
    rejectedApproaches,
    openQuestions,
    blockers: textItems(memory.blockers),
    preferences: textItems(memory.preferences),
  };
};

// Closed items render once, in the compaction that closed them, then leave the
// memory the model sees, so they stop occupying the per-category item limits.
const withoutClosedItems = (memory: SemanticMemory): SemanticMemory => ({
  ...memory,
  goals: memory.goals.filter((item) => item.status !== "completed"),
  decisions: memory.decisions.filter((item) => item.status !== "superseded"),
  openQuestions: memory.openQuestions.filter((item) => item.status !== "resolved"),
  blockers: memory.blockers.filter((item) => item.status !== "resolved"),
});

const loadSemanticMemory = (branchEntries: unknown[]): SemanticMemory | null => {
  for (let index = branchEntries.length - 1; index >= 0; index--) {
    const entry = branchEntries[index] as any;
    if (entry?.type !== "custom" || entry.customType !== SEMANTIC_MEMORY_CUSTOM_TYPE) continue;
    // Entries persisted before `findings` existed lack only that category.
    const parsed = parseSemanticMemory(entry.data) ??
      parseSemanticMemory({ findings: [], ...entry.data });
    if (parsed) return parsed;
  }
  return null;
};

const section = (heading: string, lines: string[]): string =>
  lines.length ? `## ${heading}\n${lines.join("\n")}` : "";

const renderSemanticMemory = (memory: SemanticMemory, stale = false): string => {
  const operationalState = memory.currentState
    ? [
        `- Current state: ${memory.currentState.summary}`,
        ...(memory.currentState.lastValidatedResult
          ? [`- Last validated result: ${memory.currentState.lastValidatedResult}`]
          : []),
        ...(memory.currentState.nextAction
          ? [`- Next action: ${memory.currentState.nextAction}`]
          : []),
      ]
    : [];
  const sections = [
    section("Operational State", operationalState),
    section("Current Goals", memory.goals.map((item) => `- [${item.status}] ${item.text}`)),
    section("Key Findings", memory.findings.map((item) => `- ${item.text}`)),
    section("Active Decisions", memory.decisions.flatMap((item) => [
      `- [${item.status}] Decision: ${item.decision}`,
      ...(item.rationale ? [`  Rationale: ${item.rationale}`] : []),
    ])),
    section("Rejected Approaches", memory.rejectedApproaches.flatMap((item) => [
      `- Approach: ${item.approach}`,
      ...(item.reason ? [`  Reason: ${item.reason}`] : []),
    ])),
    section("Open Questions", memory.openQuestions.map((item) => `- [${item.status}] ${item.question}`)),
    section("Blockers", memory.blockers.map((item) => `- [${item.status}] ${item.text}`)),
    section("User Preferences", memory.preferences.map((item) => `- ${item.text}`)),
  ].filter(Boolean);
  if (!sections.length) return "";
  const heading = stale
    ? "# OPERATIONAL STATE (from an earlier compaction; may be outdated)"
    : "# OPERATIONAL STATE";
  return `${SEMANTIC_SUMMARY_MARKER}\n${heading}\n\n${sections.join("\n\n")}`;
};

/** Last persisted memory, marked stale, for a compaction whose own pass failed. */
export const renderPreviousSemanticMemory = (branchEntries: unknown[]): string => {
  const previous = loadSemanticMemory(branchEntries);
  return previous ? renderSemanticMemory(withoutClosedItems(previous), true) : "";
};

export const stripSemanticSummary = (summary: string | undefined): string | undefined => {
  if (!summary) return summary;
  if (summary.startsWith(SEMANTIC_SUMMARY_MARKER)) {
    const separator = "\n\n---\n\n";
    const separatorIndex = summary.indexOf(separator);
    return separatorIndex >= 0
      ? summary.slice(separatorIndex + separator.length).trimStart()
      : "";
  }
  const markerIndex = summary.lastIndexOf(`\n\n${SEMANTIC_SUMMARY_MARKER}`);
  if (markerIndex < 0) return summary;
  return summary.slice(0, markerIndex).trimEnd();
};

const ITEM_LIMITS = Object.entries(SemanticMemorySchema.properties)
  .flatMap(([key, schema]) => {
    const maxItems = (schema as { maxItems?: number }).maxItems;
    return maxItems ? [`${key} ${maxItems}`] : [];
  })
  .join(", ");

const SYSTEM_PROMPT = `You maintain a compact semantic memory for a software-development session.

Extract only information explicitly supported by the supplied conversation. Do not invent facts,
decisions, motivations, results, or user preferences. Distinguish carefully between proposed,
discussed, tested, accepted, active, rejected, superseded, and unresolved. A proposal is not a
decision. A test is not necessarily successful. A discussed configuration is not necessarily active.

Entries with role "thinking" are the assistant's private reasoning: hypotheses, not facts. Use them
only to recover rationales, rejected alternatives and their reasons, and open questions. Never treat
thinking alone as evidence that something was decided, done, validated, or preferred by the user.
When thinking conflicts with user, assistant, or tool entries, those entries win.

Entries with role "tool_output" are clipped excerpts of tool results such as file contents or
command output. They show what a file or command contained; use them for findings.

Do not copy exact technical records such as commands, error messages, benchmark values, or file
contents into the memory; a separate deterministic compiler owns those. Keep a path or name
verbatim where a finding needs it.

Focus only on the current operational state, the last validated result, the next concrete action,
goals, findings, decisions and rationales, rejected approaches and reasons, unresolved questions,
blockers, and durable user workflow preferences. Findings are what the session learned and still
relies on: requirements or binding values from files that were read, constraints, and corrections
of earlier assumptions (for example that a branch was already merged or a document is outdated).
Update the previous memory with the new entries, remove
duplicates, mark superseded or resolved items, and preserve still-relevant previous items.
Closed items (completed goals, superseded decisions, resolved questions and blockers) are shown
once and then removed from the previous memory you receive; do not re-add them. Hard item limits:
${ITEM_LIMITS}. When a category is full, keep the most relevant active items.

Return valid JSON only, with no Markdown or code fences. Follow the output schema exactly: no
extra fields, every text field at most ${TEXT_MAX_CHARS} characters.
Keep the memory sparse: omit unsupported optional fields and use empty arrays when a category has no durable item.`;

const buildSemanticPrompts = (
  previousMemoryJson: string,
  entriesText: string,
): { system: string; user: string } => ({
  system: SYSTEM_PROMPT,
  user: `Previous semantic memory:

<previous_memory>
${previousMemoryJson}
</previous_memory>

New session entries:

<new_entries>
${entriesText}
</new_entries>

Return the updated semantic memory as valid JSON only.`,
});

export const runSemanticCompaction = async (options: {
  settings: SemanticCompactionSettings;
  model?: string;
  branchEntries: unknown[];
  sources: SemanticMessageSource[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => string;
}): Promise<{ memory: SemanticMemory; rendered: string; schemaIssue?: string }> => {
  const now = options.now ?? (() => new Date().toISOString());
  const previous = withoutClosedItems(
    loadSemanticMemory(options.branchEntries) ?? emptySemanticMemory(now()),
  );
  const previousJson = JSON.stringify(previous);
  let input: ReturnType<typeof buildSemanticInput>;
  try {
    input = buildSemanticInput({
      sources: options.sources,
      includeToolMetadata: options.settings.includeToolMetadata,
      maxThinkingChars: options.settings.maxThinkingChars,
      maxToolOutputChars: options.settings.maxToolOutputChars,
      maxInputChars: options.settings.maxInputChars,
      previousMemoryJson: previousJson,
    });
  } catch {
    throw new SemanticCompactionError("insufficient-context");
  }
  if (!input.entries.length) throw new SemanticCompactionError("insufficient-context");

  let content: string;
  try {
    content = await requestSemanticCompletion({
      settings: options.settings,
      model: options.model,
      prompts: buildSemanticPrompts(previousJson, input.text),
      jsonSchema: {
        name: "pi_vcc_semantic_memory",
        schema: SemanticMemorySchema as unknown as Record<string, unknown>,
      },
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
  } catch (error) {
    if (error instanceof SemanticClientError) {
      throw new SemanticCompactionError(error.code);
    }
    throw new SemanticCompactionError("network");
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(content);
  } catch {
    throw new SemanticCompactionError("invalid-json");
  }
  // Recorded even when the repair succeeds, so what the model got wrong stays visible.
  const schemaIssue = firstSchemaIssue(decoded);
  const repaired = schemaIssue ? repairSemanticMemory(decoded, now()) : decoded;
  const parsed = parseSemanticMemory(repaired);
  if (!parsed) {
    throw new SemanticCompactionError("schema-validation", firstSchemaIssue(repaired));
  }
  // Evidence must point to messages, not arbitrary session metadata,
  // compaction checkpoints or the semantic-memory record itself. The hook
  // supplies the active branch and its messages; standalone callers can also
  // supply explicit message sources. Membership is not semantic entailment.
  const knownIds = new Set(
    [
      ...options.branchEntries.flatMap((entry) => {
        const candidate = entry as { type?: unknown; id?: unknown } | null;
        return candidate?.type === "message" ? [candidate.id] : [];
      }),
      ...input.entries.map((entry) => entry.entryId),
    ].filter((id): id is string => typeof id === "string" && id.length > 0),
  );
  const memory = normalizeSemanticMemory(parsed, now(), knownIds);
  return { memory, rendered: renderSemanticMemory(memory), ...(schemaIssue ? { schemaIssue } : {}) };
};

export const semanticFailureCode = (error: unknown): SemanticFailureCode =>
  error instanceof SemanticCompactionError ? error.code : "internal";
