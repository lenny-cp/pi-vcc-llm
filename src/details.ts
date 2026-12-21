import type { ContextBudgetPlan } from "./core/context-budget";
import type { planRetention } from "./core/adaptive-retention";
import type { Lifecycle } from "./semantic/lifecycle";
import type { FileIndex } from "./core/file-index";
import type { UpdatePlan } from "./semantic/incremental";
import type { CompactionReportV1 } from "./core/compaction-report";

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
  retention?: ReturnType<typeof planRetention>;
  lifecycle?: Lifecycle;
  fileIndex?: FileIndex;
  updatePlan?: UpdatePlan;
  /** Total VCC preparation time including semantic attempts, before Pi persists the cut. */
  preparationMs?: number;
  /** Content-free prepared outcome. The containing session entry proves persistence. */
  report?: CompactionReportV1;
  /** ISO-8601 timestamp of when this compaction ran */
  timestamp?: string;
  /** Token count before compaction */
  tokensBefore?: number;
  /** Number of messages kept in tail */
  keptCount?: number;
  /** Estimated token count of kept tail */
  keptTokensEst?: number;
  /** Outcome of the optional semantic memory pass. "empty" is legacy only:
   * since E03-A, empty candidates are rejected before append (report status
   * "failed", failureCode "empty-candidate"); the status remains in the type
   * so historical readers keep supporting it. */
  semanticCompaction?: {
    status: "success" | "empty" | "failed";
    model?: string;
    failureCode?: string;
    /** First schema violation of the model answer ("path: rule"), also when it was repaired. */
    schemaIssue?: string;
    durationMs: number;
  };
}
