import type { ContextEditEntry, SessionEntry } from "@earendil-works/pi-coding-agent";

export interface Excerpt {
  id: string;
  role: string;
  text: string;
  prose?: string;
  metadata?: string;
  images?: { type: "image"; data: string; mimeType: string }[];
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

// Use the selected branch, not getEntries(): a fork can have private siblings.
// A later edit takes precedence even when it was appended after the cut.
export function* history(
  branch: SessionEntry[], end = branch.length, want: (role: string) => boolean = () => true,
): Generator<Excerpt> {
  const edits = new Map<string, ContextEditEntry["replacement"]>();
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === "context_edit") {
      if (!edits.has(e.targetId)) edits.set(e.targetId, validReplacement(e.replacement) ? e.replacement : null);
      continue;
    }
    if (i >= end) continue;
    const edit = edits.get(e.id);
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
    if ("role" in m && m.role === "toolResult" && m.toolName === "session_recall") continue;
    const content = edit?.content ?? m.content ?? [];
    const images = typeof content === "string" ? [] : content.filter(b => b?.type === "image");
    const text = typeof content === "string" ? content :
      content.length === 1 && content[0]?.type === "text" ? content[0].text :
        content.filter(b => b?.type === "text").map(b => b.text).join("\n");
    const calls = role === "assistant" && want("calls") && Array.isArray(content)
      ? content.filter(b => b?.type === "toolCall").filter(c => c.name !== "session_recall")
        .map(c => c.name + " " + JSON.stringify(c.arguments) + " (call=" + c.id + ")").join("\n")
      : "";
    const result = "role" in m && m.role === "toolResult" ? m : undefined;
    const label = result ? (result.isError ? "error:" : "tool:") + result.toolName : source;
    if (text || calls || images.length || result) yield {
      id: e.id, role: result || text || images.length ? label : "calls", images,
      metadata: result ? "call=" + result.toolCallId : undefined,
      text: images.length || calls ? [images.length ? "[images: " + images.length + "]" : "", text, calls]
        .filter(Boolean).join("\n") : text || "(empty)", prose: text,
    };
  }
}
