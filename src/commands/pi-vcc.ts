import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PI_VCC_COMPACT_INSTRUCTION } from "../hooks/before-compact";
import { sessionStatistics } from "../core/compaction-status";
import { loadSettings } from "../core/settings";

export const registerPiVccCommand = (pi: ExtensionAPI) => {
  pi.registerCommand("pi-vcc-status", {
    description: "Show VCC statistics, memory health and next update for the active branch",
    handler: async (_args, ctx) => {
      const branch = ctx.sessionManager.getBranch();
      ctx.ui.notify(sessionStatistics(branch, loadSettings().semanticCompaction, ctx.model?.id, ctx.ui.theme), "info");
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
