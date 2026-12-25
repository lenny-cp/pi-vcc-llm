import { BUDGET_RESET } from "../core/semantic-budget";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PI_VCC_COMPACT_INSTRUCTION } from "../hooks/before-compact";
import { sessionStatistics } from "../core/compaction-status";
import { loadSettings } from "../core/settings";

export const registerPiVccCommand = (pi: ExtensionAPI) => {
  pi.registerCommand("pi-vcc-status", {
    description: "Show branch statistics and next update. Use reset-budget to reset learning for this provider and model.",
    handler: async (args, ctx) => {
      if (args?.trim() === "reset-budget") {
        const { provider, id } = ctx.model ?? {};
        if (!provider || !id) {
          ctx.ui.notify("Select a model before resetting its semantic budget.", "warning");
          return;
        }
        pi.appendEntry(BUDGET_RESET, { provider, model: id });
        ctx.ui.notify("Reset Full and Delta budget history for the selected provider and model on this branch.", "info");
        return;
      }
      const branch = ctx.sessionManager.getBranch();
      ctx.ui.notify(sessionStatistics(branch, loadSettings().semanticCompaction, ctx.model?.id, ctx.ui.theme, ctx.model), "info");
    },
  });
  pi.registerCommand("pi-vcc", {
    description: "Compact conversation with pi-vcc structured summary",
    handler: async (_args, ctx) => {
      ctx.compact({
        customInstructions: PI_VCC_COMPACT_INSTRUCTION,
        onError: (err) => {
          if (err.message === "Compaction cancelled" || err.message === "Already compacted") {
            ctx.ui.notify("Nothing to compact", "warning");
          } else {
            ctx.ui.notify(`Compaction failed: ${err.message}`, "error");
          }
        },
      });
    },
  });
};
