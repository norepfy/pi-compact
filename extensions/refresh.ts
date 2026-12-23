import type { ContextEditEntry, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "./checkpoint.ts";

export function registerRefresh(pi: ExtensionAPI): void {
  // An append-only edit object fixes its entire ancestry, unlike an ID across
  // sessions. Ordinary turns after it need not read the archived transcript.
  const refreshed = new WeakMap<ContextEditEntry, string>();

  pi.on("context", ({ messages }, { sessionManager }) => {
    if (!messages.some(m => m.role === "compactionSummary")) return;

    // Walk only the live suffix. Remove targets as we encounter them: Pi
    // already applies those edits to retained messages in its projection.
    const edits = new Map<string, ContextEditEntry>();
    let entry = sessionManager.getLeafEntry();
    while (entry && entry.type !== "compaction") {
      if (entry.type === "context_edit" && !edits.has(entry.targetId)) edits.set(entry.targetId, entry);
      edits.delete(entry.id);
      entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
    }
    const details = entry?.details as { piCompact?: number; limit?: number; focus?: string } | undefined;
    if (!entry || !edits.size || details?.piCompact !== 1) return;

    const omit = () => ({ messages: messages.filter(m => m.role !== "compactionSummary") });
    try {
      const keep = entry.firstKeptEntryId ?? entry.id;
      while (entry.id !== keep) {
        entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
        if (!entry) return omit();
        edits.delete(entry.id);
      }

      // The first remaining edit is the newest one affecting the prefix.
      const edit = edits.values().next().value;
      if (!edit) return;
      let summary = refreshed.get(edit);
      if (summary === undefined) {
        const { limit, focus } = details;
        if (typeof limit !== "number" || !Number.isFinite(limit)) return omit();
        for (const { replacement } of edits.values()) {
          if (replacement !== null && typeof replacement?.content !== "string" && !Array.isArray(replacement?.content)) {
            return omit();
          }
        }
        const branch = sessionManager.getBranch(edit.id);
        const end = branch.findIndex(e => e.id === keep);
        if (end < 0) return omit();
        summary = checkpoint(branch, end, limit, focus);
        if (!summary) return omit();
        refreshed.set(edit, summary);
      }
      return { messages: messages.map(m => m.role === "compactionSummary" ? { ...m, summary } : m) };
    } catch {
      // Pi catches handler errors and would dispatch the stale summary.
      return omit();
    }
  });
}
