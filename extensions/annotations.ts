import type { SessionEntry } from "@earendil-works/pi-coding-agent";

const states = ["progress", "request", "instruction", "result", "failure", "interrupted", "unknown"] as const;
type State = typeof states[number];
type Span = { key: string; state: State; start: number; end: number; time?: number };
type Hint = { kind: "objective"; id?: string } | { kind: "request" | "control" } | { kind: "events"; items: Span[] };

// Hints select and rank *visible* text. Never render arbitrary details,
// reconstruct an edited span, or interpret a hint as a permission.
export function hint(entry: SessionEntry): Hint | undefined {
  const value = entry.type === "custom_message" ? entry.details : entry.type === "custom" ? entry.data : undefined;
  const h = (value as { history?: Hint } | undefined)?.history;
  if (h?.kind === "objective" || h?.kind === "request" || h?.kind === "control") return h;
  if (h?.kind !== "events" || entry.type !== "custom_message" || !Array.isArray(h.items) || !h.items.length) return;
  // Pi steering can carry one mutable text block. Only accept a representation
  // whose offsets match history() exactly, without separators or image labels.
  const body = entry.content;
  const text = typeof body === "string" ? body :
    Array.isArray(body) && body.length === 1 && body[0]?.type === "text" ? body[0].text : undefined;
  if (typeof text !== "string") return;
  let previous = 0;
  for (const item of h.items) {
    if (typeof item?.key !== "string" || !item.key.length || item.key.length > 256 || !states.includes(item.state) ||
        !Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end) || item.start < previous ||
        item.start >= item.end || item.end > text.length ||
        (item.time !== undefined && !Number.isSafeInteger(item.time))) return;
    previous = item.end;
  }
  return h;
}

// A mixed batch can carry both instructions and unrelated event data.
export function routedText(text: string, h?: Hint) {
  if (h?.kind === "request") return text;
  if (h?.kind !== "events") return;
  const spans = h.items.filter(item => item.state === "instruction");
  if (spans.length) return spans.map(item => text.slice(item.start, item.end)).join("\n");
}

// Only the newest boundary can contribute an objective. A clear or an
// interrupted replacement must also invalidate a checkpoint before it.
export function objective(entry: SessionEntry) {
  const h = hint(entry);
  if (h?.kind === "objective") return h;
}

export function objectiveSource(branch: SessionEntry[], end: number) {
  const marker = branch.findLastIndex(e => e.type === "custom" && objective(e));
  if (marker < 0 || marker >= end) return;
  const id = objective(branch[marker])?.id;
  if (typeof id !== "string" || !id) return;
  const start = branch.findLastIndex(e => e.type === "custom_message" && objective(e));
  if (start <= marker || start >= end) return;
  const entry = branch[start];
  if (entry.type === "custom_message" && branch[marker].type === "custom" &&
      entry.customType === branch[marker].customType && objective(entry)?.id === id) return entry.id;
}

type Message = { id: string; order: number; text: string; items: Span[] };
type Event = { id: string; order: number; text: string; state: State; time?: number };
const important = (state: State) => state === "failure" || state === "interrupted" || state === "unknown";

// Newest delivery first. Within a batch keep simultaneous conflicting
// reports together as unknown instead of guessing which outcome won.
export function eventExcerpts(messages: Message[]) {
  const latest = new Map<string, Event>();
  for (const { id, order, text, items } of messages) {
    for (const { key, start, end, state, time } of items) {
      if (state === "instruction") continue;
      const prior = latest.get(key);
      const body = text.slice(start, end);
      if (prior) {
        if (prior.time !== undefined && time !== undefined && prior.time !== time) {
          if (prior.time > time) continue;
        } else {
          if (prior.order === order) {
            if (prior.text !== body) prior.text += " … " + body;
            if (prior.state !== state) prior.state = "unknown";
            if (time === undefined) prior.time = undefined;
          }
          continue;
        }
      }
      latest.set(key, { id, order, text: body, time, state });
    }
  }
  return Array.from(latest.values(), event => {
    const { state } = event;
    const rank = important(state) ? 3 : state === "result" ? 2 : state === "request" ? 1 : 0;
    return { ...event, role: "untrusted_" + state, important: important(state), rank };
  }).sort((a, b) => b.rank - a.rank || a.order - b.order);
}
