import { estimateTokens, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { handoff, MAX_CHARS } from "./checkpoint.ts";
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
    const result = handoff(branch, branch.length, window / 5);
    if (result) return { entries: [{ type: "compaction", summary: result.summary, firstKeptEntryId: null,
      details: { piCompact: 1, limit: window / 5, firstUser: result.firstUser } }] };
  });

  pi.on("session_before_compact", (event, ctx) => {
    const { preparation: p, branchEntries, signal } = event;
    const end = branchEntries.findIndex(e => e.id === p.firstKeptEntryId);
    if (signal.aborted || end < 0) return { cancel: true };
    // Even a small first cut may consist almost entirely of the task.
    // Require a strict reduction in Pi's estimate, not a fixed compression ratio.
    const discarded = [...p.messagesToSummarize, ...p.turnPrefixMessages];
    const removed = discarded.reduce((n, m) => n + estimateTokens(m), Math.ceil((p.previousSummary?.length ?? 0) / 4));
    const ceiling = Math.min(MAX_CHARS, (ctx.model?.contextWindow ?? 65536) / 5);
    const budget = Math.min((removed - 1) * 4, ceiling);
    const focus = event.customInstructions?.trim().slice(0, 256);
    const prior = branchEntries.findLast(e => e.type === "compaction");
    const details = prior?.details as { piCompact?: number; firstUser?: string } | undefined;
    const anchor = details?.piCompact === 1 ? details.firstUser : undefined;
    const protectFrom = event.reason === "manual" && budget < ceiling
      ? anchor ?? prior?.firstKeptEntryId ?? prior?.id ?? branchEntries[0]?.id : undefined;
    const result = handoff(branchEntries, end, budget, focus, protectFrom);
    if (!result) return { cancel: true };
    return { compaction: { summary: result.summary, firstKeptEntryId: p.firstKeptEntryId, tokensBefore: p.tokensBefore,
      details: { piCompact: 1, limit: budget, ceiling, focus, protectFrom, firstUser: result.firstUser } } };
  });
}
