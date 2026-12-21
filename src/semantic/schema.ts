import { Type, type Static, type TSchema } from "typebox";
import { Check, Errors } from "typebox/value";

const Id = Type.String({ minLength: 1, maxLength: 80 });
export const TEXT_MAX_CHARS = 240;
const Text = Type.String({ minLength: 1, maxLength: TEXT_MAX_CHARS });
const EvidenceIds = Type.Optional(Type.Array(Id, { maxItems: 4 }));

const SemanticGoalSchema = Type.Object({
  id: Id,
  text: Text,
  status: Type.Union([
    Type.Literal("active"),
    Type.Literal("completed"),
    Type.Literal("paused"),
  ]),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

const SemanticDecisionSchema = Type.Object({
  id: Id,
  decision: Text,
  rationale: Type.Optional(Text),
  status: Type.Union([
    Type.Literal("proposed"),
    Type.Literal("tested"),
    Type.Literal("active"),
    Type.Literal("superseded"),
  ]),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

const RejectedApproachSchema = Type.Object({
  id: Id,
  approach: Text,
  reason: Type.Optional(Text),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

const OpenQuestionSchema = Type.Object({
  id: Id,
  question: Text,
  status: Type.Union([Type.Literal("open"), Type.Literal("resolved")]),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

const BlockerSchema = Type.Object({
  id: Id,
  text: Text,
  status: Type.Union([Type.Literal("active"), Type.Literal("resolved")]),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

/** User preferences and findings: a statement with evidence, no lifecycle. */
const TextItemSchema = Type.Object({
  id: Id,
  text: Text,
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false });

const CurrentStateSchema = Type.Optional(Type.Object({
  summary: Text,
  lastValidatedResult: Type.Optional(Text),
  nextAction: Type.Optional(Text),
  evidenceEntryIds: EvidenceIds,
}, { additionalProperties: false }));

export const SemanticMemorySchema = Type.Object({
  schemaVersion: Type.Literal(1),
  updatedAt: Type.String({ minLength: 1, maxLength: 40 }),
  currentState: CurrentStateSchema,
  goals: Type.Array(SemanticGoalSchema, { maxItems: 3 }),
  findings: Type.Array(TextItemSchema, { maxItems: 6 }),
  decisions: Type.Array(SemanticDecisionSchema, { maxItems: 5 }),
  rejectedApproaches: Type.Array(RejectedApproachSchema, { maxItems: 3 }),
  openQuestions: Type.Array(OpenQuestionSchema, { maxItems: 3 }),
  blockers: Type.Array(BlockerSchema, { maxItems: 3 }),
  preferences: Type.Array(TextItemSchema, { maxItems: 5 }),
}, { additionalProperties: false });

export type SemanticMemory = Static<typeof SemanticMemorySchema>;

export const parseSemanticMemory = (value: unknown): SemanticMemory | null =>
  Check(SemanticMemorySchema, value) ? value : null;

/** First schema violation as "path: rule". Carries no model text, so it is safe to persist. */
export const firstSchemaIssue = (value: unknown, schema: TSchema = SemanticMemorySchema): string | undefined => {
  const [error] = Errors(schema, value);
  return error ? `${error.instancePath || "/"}: ${error.message}` : undefined;
};

export const fitToSchema = (schema: any, value: unknown): unknown => {
  if (schema.type === "string" && typeof value === "string" && value.length > (schema.maxLength ?? Infinity)) {
    return `${value.slice(0, schema.maxLength - 1)}…`;
  }
  if (schema.type === "array" && Array.isArray(value)) {
    return value
      .map((item) => fitToSchema(schema.items, item))
      .filter((item) => Check(schema.items, item))
      .slice(0, schema.maxItems);
  }
  if (schema.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(schema.properties as Record<string, unknown>)
      .filter(([key]) => source[key] != null)
      .map(([key, property]) => [key, fitToSchema(property, source[key])]));
  }
  return value;
};

const CATEGORY_KEYS = Object.entries(SemanticMemorySchema.properties)
  .filter(([, schema]) => (schema as { type?: string }).type === "array")
  .map(([key]) => key);

/**
 * Fits a model answer to the schema without inventing content. Engines without a
 * grammar decoder (PolyStrata only checks for "one JSON object") return over-long
 * text, extra items or a stray field, and one bad item must not discard the whole
 * memory: over-long text is cut, unknown fields go, items that still fail are
 * dropped, missing categories become empty. TypeBox's own Repair would replace
 * invalid fields with generated values instead.
 */
export const repairSemanticMemory = (value: unknown, updatedAt: string): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const fitted = fitToSchema(SemanticMemorySchema, value) as Record<string, unknown>;
  for (const key of CATEGORY_KEYS) fitted[key] ??= [];
  if (
    fitted.currentState !== undefined &&
    !Check(SemanticMemorySchema.properties.currentState, fitted.currentState)
  ) delete fitted.currentState;
  return { ...fitted, schemaVersion: 1, updatedAt };
};

export const emptySemanticMemory = (updatedAt = new Date().toISOString()): SemanticMemory => ({
  schemaVersion: 1,
  updatedAt,
  currentState: undefined,
  goals: [],
  findings: [],
  decisions: [],
  rejectedApproaches: [],
  openQuestions: [],
  blockers: [],
  preferences: [],
});
