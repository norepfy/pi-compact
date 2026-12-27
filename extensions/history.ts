import type { ContextEditEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { hint } from "./annotations.ts";

export interface Excerpt {
  id: string;
  role: string;
  history?: ReturnType<typeof hint>;
  incompleteInput?: boolean;
  text: string;
  prose?: string;
  // A missing result ID means execution is unknown, not that the call failed.
  calls?: { id: string; name: string; args: object; resultId?: string }[];
  metadata?: string;
  images?: { type: "image"; data: string; mimeType: string }[];
}

// A wrapper (including Codemode) can return transformed recall output. If
// the host truncated its nested-call log, an edit makes the origin uncertain.
export function isRecallOutput(message: { toolName: string; nestedCalls?: {
  complete: boolean; calls: { name: string }[];
} }, afterEdit: boolean) {
  if (message.toolName === "session_recall") return true;
  const nested = message.nestedCalls;
  if (!nested) return false;
  return (afterEdit && !nested.complete) || !Array.isArray(nested.calls) ||
    nested.calls.some(c => c?.name === "session_recall");
}

// Persisted JSON may not satisfy the SDK type. Never treat a broken edit as
// an absent edit: that would expose the original text and images again.
export function validReplacement(value: ContextEditEntry["replacement"]) {
  if (value === null || typeof value?.content === "string") return true;
  return Array.isArray(value?.content) && value.content.every(block => {
    switch (block?.type) {
      case "text": return typeof block.text === "string";
      case "image": return typeof block.data === "string" && typeof block.mimeType === "string";
      case "thinking": return typeof block.thinking === "string";
      case "toolCall": return typeof block.id === "string" && typeof block.name === "string" &&
        !!block.arguments && typeof block.arguments === "object" && !Array.isArray(block.arguments);
      default: return false;
    }
  });
}

export function callText(call: { name: string; args: object; id: string }) {
  return call.name + " " + JSON.stringify(call.args) + " (call=" + call.id + ")";
}

// Use the selected branch, not getEntries(): a fork can have private siblings.
// A later edit takes precedence even when it was appended after the cut.
export function* history(
  branch: SessionEntry[], end = branch.length, want: (role: string) => boolean = () => true,
): Generator<Excerpt> {
  const edits = new Map<string, ContextEditEntry["replacement"]>();
  // Traversing backwards, a batch of results precedes its assistant message.
  // Every other message ends it, even a hidden or failed invocation.
  const pending = new Map<string, { id: string; name: string } | null>();
  // A text checkpoint cannot faithfully carry a prior goal through an
  // unreadable edit or a newer non-text correction. Raw recall is unchanged.
  let incompleteInput = false;
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === "context_edit") {
      if (!edits.has(e.targetId)) {
        const valid = validReplacement(e.replacement);
        if (!valid) incompleteInput = true;
        edits.set(e.targetId, valid ? e.replacement : null);
      }
      continue;
    }
    if (i >= end) continue;
    const batch = e.type === "message" && e.message.role === "assistant" && pending.size
      ? new Map(pending) : undefined;
    if ((e.type === "message" && e.message.role !== "toolResult") ||
        e.type === "custom_message" || e.type === "branch_summary" || e.type === "compaction") pending.clear();
    const edit = edits.get(e.id);
    if (edit === null && e.type === "message" && e.message.role === "toolResult")
      pending.set(e.message.toolCallId, null);
    // Pi does not support replacing branch summaries or shell transcripts.
    if (edit === null || (edit && (e.type === "branch_summary" ||
        (e.type === "message" && e.message.role === "bashExecution")))) continue;
    if (e.type === "branch_summary") {
      yield { id: e.id, role: "branch", text: e.summary };
      continue;
    }
    if (e.type !== "message" && e.type !== "custom_message") continue;
    const m = e.type === "message" ? e.message : e;
    if ("role" in m && m.role === "bashExecution") {
      if (!m.excludeFromContext && want("bash")) {
        const metadata = [m.cancelled ? "cancelled" : "exit=" + (m.exitCode ?? "?"), m.truncated && "truncated"]
          .filter(Boolean).join(" ");
        yield { id: e.id, role: "bash", text: m.command + "\n" + m.output, metadata };
      }
      continue;
    }
    if (!("content" in m)) continue;
    const role = "role" in m ? m.role : "custom";
    if (role !== "user" && role !== "assistant" && role !== "toolResult" && role !== "custom") continue;
    if ("role" in m && m.role === "assistant" && (m.stopReason === "aborted" || m.stopReason === "error")) continue;
    const source = "role" in m && m.role === "assistant" && m.stopReason === "stop" ? "answer" : role;
    if (!want(source) && !(role === "assistant" && want("calls"))) continue;
    if ("role" in m && m.role === "toolResult" && isRecallOutput(m, edits.size > 0)) {
      pending.set(m.toolCallId, null);
      continue;
    }
    const content = edit?.content ?? m.content ?? [];
    const images = typeof content === "string" ? [] : content.filter(b => b?.type === "image");
    const text = typeof content === "string" ? content :
      content.length === 1 && content[0]?.type === "text" ? content[0].text :
        content.filter(b => b?.type === "text").map(b => b.text).join("\n");
    const calls = role === "assistant" && want("calls") && Array.isArray(content)
      ? content.filter(b => b?.type === "toolCall").filter(c => c.name !== "session_recall") : [];
    const result = "role" in m && m.role === "toolResult" ? m : undefined;
    const annotation = e.type === "custom_message" ? hint(e) : undefined;
    const label = result ? (result.isError ? "error:" : "tool:") + result.toolName :
      annotation?.kind === "request" ? "external_request_no_grant" : source;
    if ((role === "user" || annotation?.kind === "request" || annotation?.kind === "objective") &&
        Array.isArray(content) && content.some(b => b?.type !== "text")) incompleteInput = true;
    if (result && want("calls")) {
      const key = result.toolCallId;
      pending.set(key, edit || pending.has(key) ? null : { id: e.id, name: result.toolName });
    }
    const prose = images.length ? "[images: " + images.length + "]" + (text ? "\n" + text : "") : text;
    if (calls.length) {
      const seen = new Set<string>();
      // Hidden recall calls still make a duplicate call ID ambiguous.
      if (Array.isArray(content)) for (const call of content) {
        if (call?.type !== "toolCall") continue;
        if (seen.has(call.id)) batch?.delete(call.id);
        seen.add(call.id);
      }
      const actions = calls.map(call => {
        const result = edit ? undefined : batch?.get(call.id);
        return { id: call.id, name: call.name, args: call.arguments,
          resultId: result?.name === call.name ? result.id : undefined };
      });
      yield {
        id: e.id, role: prose ? label : "calls", images, prose, calls: actions,
        get text() {
          const raw = actions.map(callText);
          return [prose, ...raw].filter(Boolean).join("\n");
        },
      };
    } else if (prose || result) {
      yield {
        id: e.id, role: label, images, incompleteInput, text: prose || "(empty)",
        history: edit && annotation?.kind === "events" ? undefined : annotation,
        metadata: result ? "call=" + result.toolCallId : undefined,
      };
    }
  }
}
