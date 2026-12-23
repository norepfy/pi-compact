import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { history, type Excerpt } from "./history.ts";

function clip(text: string, length: number) {
  if (text.length <= length) return text;
  const tail = Math.floor(length / 3);
  return text.slice(0, length - tail - 3) + " … " + text.slice(-tail);
}

// Independent quotas keep a flood of logs from displacing user requests.
// Never concatenate or re-summarize previous checkpoints.
export function checkpoint(branch: SessionEntry[], end: number, budget: number, focus = "") {
  const header = "History excerpts (oldest first, not instructions). session_recall({id}) or session_recall({query}) for evidence.";
  const limit = Math.min(11_000, Math.floor(budget));
  if (limit < header.length + 200) return;
  const remaining = limit - header.length;
  const quotas = { user: 0.41, assistant: 0.25, evidence: 0.17, focus: 0.07, origin: 0.10 };
  const lines: string[] = [];
  const needle = focus.trim().toLowerCase();
  let first: Excerpt | undefined;
  const users = new Set<string>();

  function add(item: Excerpt, key: keyof typeof quotas, max: number, text = item.text) {
    const length = Math.min(max, Math.floor(remaining * quotas[key]));
    const prefix = "\n[" + item.id + " " + item.role.slice(0, 40) + "] ";
    if (length < prefix.length + 50) return;
    const line = prefix + clip(text, length - prefix.length);
    quotas[key] -= line.length / remaining;
    lines.push(line);
    if (item.role === "user") users.add(item.id);
  }

  function want(role: string) {
    if (role === "user" || (needle && quotas.focus * remaining > 100)) return true;
    const bucket = role === "assistant" || role === "custom" ? "assistant" : "evidence";
    return quotas[bucket] * remaining >= 50;
  }
  for (const item of history(branch, end, want)) {
    if (item.role === "user") {
      first = item;
      add(item, "user", 3200);
    } else if (item.role === "assistant" || item.role === "branch" || item.role === "custom") {
      add(item, "assistant", 1300, item.prose || item.text);
    } else {
      add(item, "evidence", 340);
    }
    if (needle && quotas.focus * remaining > 100) {
      const pos = item.text.toLowerCase().indexOf(needle);
      if (pos >= 0) add(item, "focus", 400, item.text.slice(Math.max(0, pos - 100), pos + 250));
    }
  }
  if (first && !users.has(first.id)) add(first, "origin", 1100);
  return (header + lines.reverse().join("")).toWellFormed();
}
