import { estimateTokens, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "./checkpoint.ts";
import { registerRecall } from "./recall.ts";
import { registerRefresh } from "./refresh.ts";

export default function compact(pi: ExtensionAPI) {
  registerRecall(pi);
  registerRefresh(pi);

  // Pi cannot cut *inside* one assistant + tool batch. If that batch alone
  // nearly fills the window, archive it only at the completed turn boundary.
  pi.on("turn_end", (event, ctx) => {
    if (event.outcome !== "completed" || !event.toolResults.length || event.entries.length) return;
    const window = ctx.model?.contextWindow;
    if (!window) return;
    const size = event.toolResults.reduce((n, m) => n + estimateTokens(m), estimateTokens(event.message));
    if (size < window * 0.9 || pi.getSettings().compaction?.enabled === false) return;
    const branch = ctx.sessionManager.getBranch();
    if (branch.at(-1)?.id !== event.toolResultEntryIds.at(-1)) return;
    const summary = checkpoint(branch, branch.length, window / 5);
    if (summary) return { entries: [{ type: "compaction", summary, firstKeptEntryId: null,
      details: { piCompact: 1, limit: window / 5 } }] };
  });

  pi.on("session_before_compact", (event, ctx) => {
    const { preparation: p, branchEntries, signal } = event;
    const end = branchEntries.findIndex(e => e.id === p.firstKeptEntryId);
    if (signal.aborted || end < 0) return { cancel: true };
    // Even a small first cut may consist almost entirely of the task.
    // Require a strict reduction in Pi's estimate, not a fixed compression ratio.
    const discarded = [...p.messagesToSummarize, ...p.turnPrefixMessages];
    const removed = discarded.reduce((n, m) => n + estimateTokens(m), Math.ceil((p.previousSummary?.length ?? 0) / 4));
    const limit = (ctx.model?.contextWindow ?? 65536) / 5;
    const budget = Math.min((removed - 1) * 4, limit);
    const focus = event.customInstructions?.trim().slice(0, 256);
    const protect = event.reason === "manual" && budget < limit
      ? discarded.filter(m => m.role === "user").length : 0;
    const summary = checkpoint(branchEntries, end, budget, focus, protect);
    if (!summary) return { cancel: true };
    return { compaction: { summary, firstKeptEntryId: p.firstKeptEntryId, tokensBefore: p.tokensBefore,
      details: { piCompact: 1, limit: budget, focus, protect } } };
  });
}
