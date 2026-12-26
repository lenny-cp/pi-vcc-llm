import { planSemanticBudget, type BudgetHost } from "../core/semantic-budget";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { assignIdentities, categories, LifecycleResponse } from "./lifecycle";
import { emptySemanticMemory, firstSchemaIssue, SemanticMemorySchema, type SemanticMemory } from "./schema";
import type { SemanticCompactionSettings } from "../core/settings";

const props = SemanticMemorySchema.properties;
export const DeltaResponse = Type.Object({
  currentState: Type.Object(props.currentState.properties, { additionalProperties: false }),
  changes: LifecycleResponse.properties.changes,
  archive: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { maxItems: 28 })),
  goals: Type.Optional(props.goals),
  findings: Type.Optional(props.findings),
  decisions: Type.Optional(props.decisions),
  preferences: Type.Optional(props.preferences),
  openQuestions: Type.Optional(props.openQuestions),
  blockers: Type.Optional(props.blockers),
  rejectedApproaches: Type.Optional(props.rejectedApproaches),
}, { additionalProperties: false });

export const deltaPrompt = `
This response is a delta. Always give a concise NEW currentState plus changes (add and release).
Omit unchanged categories and items. Omission or [] preserves all earlier items.
For a status change emit the item with its exact previous primary text and updated status.
For replacement or removal put the previous item's exact id in archive. Archive obsolete
items to make room before exceeding a category limit. Never archive an active constraint.
Use only explicit new user evidence for changing scope. Do not copy previous instructions as new.`;

// Merge on a detached copy. A bad archive ID, conflict or capacity overflow rejects the
// entire patch; the caller applies the normal v1 gate and checkpoint protocol.
export function mergeDelta(previous: SemanticMemory, raw: unknown, issues: string[] = []) {
  const reject = (issue: string): undefined => { issues.push(issue); };
  if (!Check(DeltaResponse, raw)) return reject(firstSchemaIssue(raw, DeltaResponse) ?? "/: must match the delta schema");
  if (!raw.currentState.summary.trim()) return reject("/currentState/summary: must not be blank");
  const { archive = [], changes, ...fields } = raw;
  const patch = { ...emptySemanticMemory(previous.updatedAt), ...fields };
  if (!assignIdentities(patch, issues)) return;
  const remove = new Set(archive);
  if (remove.size !== archive.length) return reject("/archive: must not repeat an id");
  const merged = structuredClone(previous);
  merged.currentState = patch.currentState;
  for (const category of categories) {
    const changed = patch[category];
    const updates = new Set(changed.map(item => item.id));
    if (changed.some(item => remove.has(item.id))) return reject(`/${category}: must not update an archived item`);
    const kept = merged[category].filter(item => !remove.delete(item.id) && !updates.has(item.id));
    Object.assign(merged, { [category]: [...kept, ...changed] });
  }
  if (remove.size) return reject("/archive: must cite ids from the previous memory");
  if (!Check(SemanticMemorySchema, merged)) return reject(firstSchemaIssue(merged) ?? "/: must match the memory schema");
  return { ...merged, changes };
}

type Cut = { type?: string; details?: {
  compactor?: string; semanticCompaction?: { model?: string; failureCode?: string; status?: string };
  updatePlan?: { mode?: string; schemaVersion?: number };
} };

export function updatePlan(branch: unknown[], lastGood: number, hasLifecycle: boolean,
  settings: SemanticCompactionSettings, model?: string, host?: BudgetHost) {
  const cuts = (branch as Cut[]).flatMap((e, index) =>
    e?.type === "compaction" && e.details?.compactor === "pi-vcc" ? [{ ...e.details, index }] : []);
  const prior = cuts.filter(c => c.index <= lastGood);
  const since = cuts.filter(c => c.index > lastGood);
  const last = prior.at(-1);
  const failures = since.slice(-2).map(c => c.semanticCompaction);
  const code = failures.at(-1)?.failureCode;
  const repeated = failures.length === 2 && !!code && failures.every(f =>
    f?.model === model && f?.status === "failed" && f.failureCode === code);
  const reduced = repeated && (code === "timeout" || code === "truncated");
  const successful = prior.filter(c => c.semanticCompaction?.status === "success");
  const review = successful.slice(-4);
  const periodic = review.length === 4 && review.every(c => c.updatePlan?.mode === "delta");
  // Reconcile after two consecutive failed deltas, even with mixed failure codes.
  const failedDeltas = since.length >= 2 && since.slice(-2).every(c =>
    c.updatePlan?.mode === "delta" && c.semanticCompaction?.status === "failed" &&
    c.semanticCompaction.model === model);
  const delta = !failedDeltas && hasLifecycle && last?.semanticCompaction?.model === model && !periodic &&
    code !== "schema-validation" && code !== "invalid-json";
  const nano = /^mistral[- ]5[- ]nano(?:[- ]|$)/i.test(model ?? "");
  const mode = delta ? "delta" as const : "full" as const;
  const initial = delta && nano ? Math.min(1600, settings.maxOutputTokens) : settings.maxOutputTokens;
  const learned = planSemanticBudget(settings, branch, host, model, mode, initial);
  return {
    schemaVersion: 1 as const,
    mode,
    reason: delta ? "continuation" : periodic ? "periodic" : hasLifecycle ? "reconcile" : "baseline",
    ageBefore: lastGood < 0 ? null : since.length,
    repeatedFailure: repeated,
    reducedInput: reduced && settings.maxInputChars > 1000,
    inputChars: reduced ? Math.min(settings.maxInputChars, Math.max(1000, Math.floor(settings.maxInputChars / 2))) : settings.maxInputChars,
    outputTokens: learned?.outputTokens ?? (code === "truncated" ? settings.maxOutputTokens : initial),
    ...(learned ? { adaptiveBudget: learned.adaptiveBudget } : {}),
  };
}
export type UpdatePlan = ReturnType<typeof updatePlan>;
