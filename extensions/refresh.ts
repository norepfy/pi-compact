import type { ContextEditEntry, ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { checkpoint } from "./checkpoint.ts";
import { validReplacement } from "./history.ts";

export function registerRefresh(pi: ExtensionAPI): void {
  // Rebuild once even without later edits: a resumed checkpoint may come
  // from an older renderer. Immutable branch entries, not IDs, scope the cache.
  const refreshed = new WeakMap<SessionEntry, string>();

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
    if (!entry || details?.piCompact !== 1) return;
    const cut = entry;

    const omit = () => ({ messages: messages.filter(m => m.role !== "compactionSummary") });
    try {
      const keep = entry.firstKeptEntryId ?? entry.id;
      while (entry.id !== keep) {
        entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
        if (!entry) return omit();
        edits.delete(entry.id);
      }

      // The first remaining edit is the newest one affecting the prefix.
      const key = edits.values().next().value ?? cut;
      let summary = refreshed.get(key);
      if (summary === undefined) {
        const { limit, focus } = details;
        if (typeof limit !== "number" || !Number.isFinite(limit)) return omit();
        for (const { replacement } of edits.values()) {
          if (!validReplacement(replacement)) return omit();
        }
        const branch = sessionManager.getBranch(key.id);
        const end = branch.findIndex(e => e.id === keep);
        if (end < 0) return omit();
        summary = checkpoint(branch, end, limit, focus);
        if (!summary) return omit();
        refreshed.set(key, summary);
      }
      if (summary === cut.summary) return;
      return { messages: messages.map(m => m.role === "compactionSummary" ? { ...m, summary } : m) };
    } catch {
      // Pi catches handler errors and would dispatch the stale summary.
      return omit();
    }
  });
}
