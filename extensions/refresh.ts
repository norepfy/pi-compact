import type { ContextEvent, ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { handoff } from "./checkpoint.ts";
import { hint, objective, routedText } from "./annotations.ts";
import { history, isRecallOutput } from "./history.ts";

// Replacing an archived source does not update copies in recent tool results.
// A search or wrapper can mix many sources, so expire the whole response on
// the next edit. Keep its tool pairing, never its payload or auxiliary data.
function expireCopies(messages: ContextEvent["messages"], sm: ExtensionContext["sessionManager"]) {
  if (!messages.some(m => m.role === "toolResult" && isRecallOutput(m, true))) return messages;
  // Tool IDs can be reused after a restart.
  const key = (m: {toolCallId: string; timestamp: number}) => m.timestamp + ":" + m.toolCallId;
  let stale: Set<string> | undefined;
  try {
    const branch = sm.getBranch();
    const edit = branch.findLastIndex(e => e.type === "context_edit");
    if (edit < 0) return messages;
    const ids = new Set<string>();
    for (let i = 0; i < edit; i++) {
      const entry = branch[i];
      if (entry.type === "message" && entry.message.role === "toolResult" && isRecallOutput(entry.message, true))
        ids.add(key(entry.message));
    }
    if (!ids.size) return messages;
    stale = ids;
  } catch {
    // Unverifiable copies cannot be forwarded even if the branch is damaged.
  }
  return messages.map(m => {
    if (m.role !== "toolResult" || !isRecallOutput(m, true) || (stale && !stale.has(key(m)))) return m;
    const {role, toolCallId, toolName, timestamp, isError} = m;
    return {role, toolCallId, toolName, timestamp, isError,
      content: [{type: "text" as const, text: "Prior output unavailable after a context edit."}]};
  });
}

export function registerRefresh(pi: ExtensionAPI): void {
  // Rebuild once even without later edits: a resumed checkpoint may come
  // from an older renderer. Immutable branch entries, not IDs, scope the cache.
  const refreshed = new WeakMap<SessionEntry, ReturnType<typeof handoff>>();

  pi.on("context", (event, { sessionManager }) => {
    const messages = expireCopies(event.messages, sessionManager);
    const current = messages === event.messages ? undefined : { messages };
    if (!messages.some(m => m.role === "compactionSummary")) return current;

    // Walk only the live suffix. Remove targets as we encounter them: Pi
    // already applies those edits to retained messages in its projection.
    const changes = new Map<string, SessionEntry>();
    let entry = sessionManager.getLeafEntry();
    let request: SessionEntry[] | undefined;
    while (entry && entry.type !== "compaction") {
      // Only a real post-cut request can switch topics. Context hooks can
      // inject synthetic user messages; use the edited branch instead.
      if (!request && ((entry.type === "message" && entry.message.role === "user") ||
          (entry.type === "custom_message" && routedText("", hint(entry)) !== undefined))) {
        const edit = changes.get(entry.id);
        if (!edit) request = [entry];
        else if (edit.type === "context_edit" && edit.replacement && hint(entry)?.kind !== "events") request = [entry, edit];
      }
      changes.delete(entry.id);
      if (entry.type === "context_edit" && !changes.has(entry.targetId)) changes.set(entry.targetId, entry);
      if (objective(entry)) changes.set(entry.id, entry);
      entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
    }
    const details = entry?.details as { piCompact?: number; limit?: number; ceiling?: number; focus?: string; protectFrom?: string } | undefined;
    if (!entry || details?.piCompact !== 1) return current;
    const cut = entry;

    const omit = () => ({ messages: messages.filter(m => m.role !== "compactionSummary") });
    try {
      const keep = entry.firstKeptEntryId ?? entry.id;
      while (entry.id !== keep) {
        entry = entry.parentId ? sessionManager.getEntry(entry.parentId) : undefined;
        if (!entry) return omit();
        changes.delete(entry.id);
      }

      // A clear or replacement after the cut can supersede an archived
      // goal. Cache by the newest relevant change, not just the last edit.
      const key = changes.values().next().value ?? cut;
      let result = refreshed.get(key);
      // Revisit the cut on a topic change only if spare slots were contested.
      const latest = request && history(request).next().value;
      const topic = latest ? (routedText(latest.text, latest.history) ?? latest.text).slice(0, 480) : "";
      if (!result || (result.topic !== undefined && result.topic !== topic)) {
        const { limit, ceiling = limit, focus, protectFrom } = details;
        if (typeof limit !== "number" || !Number.isFinite(limit) ||
            typeof ceiling !== "number" || !Number.isFinite(ceiling) || ceiling < limit) return omit();
        let budget = limit;
        for (const change of changes.values()) {
          if (change.type !== "context_edit") continue;
          if (!change.targetId) return omit();
          budget = ceiling;
        }
        const branch = sessionManager.getBranch(key.id);
        const end = branch.findIndex(e => e.id === keep);
        if (end < 0) return omit();
        // Only a new cut must shrink. A valid edit may need more space
        // (e.g. a replaced receipt creates a separate unresolved action).
        // Prefer the complete suffix, then show explicit gaps, never stale text.
        result = handoff(branch, end, budget, focus, protectFrom, topic);
        if (!result && protectFrom) result = handoff(branch, end, budget, focus, undefined, topic);
        if (!result) return omit();
        refreshed.set(key, result);
      }
      const { summary } = result;
      if (summary === cut.summary) return current;
      return { messages: messages.map(m => m.role === "compactionSummary" ? { ...m, summary } : m) };
    } catch {
      // Pi catches handler errors and would dispatch the stale summary.
      return omit();
    }
  });
}
