import type { ContextBudgetPlan } from "./core/context-budget";

export interface PiVccCompactionDetails {
  compactor: "pi-vcc";
  version: number;
  sections: string[];
  sourceMessageCount: number;
  previousSummaryUsed: boolean;
  /** Entry IDs [firstSummarizedId, lastSummarizedId] that this compaction summarized */
  messageRange?: [string, string];
  /** @deprecated Legacy tokensBefore/sourceMessageCount; NOT a compression ratio. */
  compressionRatio?: number;
  /** Advisory budget calculation, not the actual cut policy or physical cache measurement. */
  budgetPlan?: ContextBudgetPlan;
  /** ISO-8601 timestamp of when this compaction ran */
  timestamp?: string;
  /** Token count before compaction */
  tokensBefore?: number;
  /** Number of messages kept in tail */
  keptCount?: number;
  /** Estimated token count of kept tail */
  keptTokensEst?: number;
  /** Outcome of the optional semantic memory pass. */
  semanticCompaction?: {
    status: "success" | "empty" | "failed";
    model?: string;
    failureCode?: string;
    /** First schema violation of the model answer ("path: rule"), also when it was repaired. */
    schemaIssue?: string;
    durationMs: number;
  };
}
