import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { history, type Excerpt } from "./history.ts";
import { eventExcerpts, objectiveSource, routedText } from "./annotations.ts";

const HEADER = "History (partial)";
const BUCKETS = {
  answer:   { share: 0.15, first: 1400, rest: 400 },
  progress: { share: 0.14, first: 720,  rest: 350 },
  evidence: { share: 0.20, first: 480,  rest: 320 },
};
type Bucket = keyof typeof BUCKETS;
const RECEIPT_MIN = 80;
const MIN_EXCERPT = 48;

// Strip only a complete Codemode success envelope, after history has
// applied edits. "Script completed" is not an outcome of the nested work.
function checkpointText(item: Excerpt) {
  const text = item.prose ?? item.text;
  if (item.role !== "tool:codemode") return text;
  const header = /^(\[images: \d+\]\n)?Script completed\r?\nWall time \d+(?:\.\d+)? seconds\r?\nOutput:\r?\n(?:\r?\n)?/.exec(text);
  if (!header) return text;
  let body = text.slice(header[0].length);
  if (/^==> text 1\/\d+ <==\r?\n/.test(body))
    body = body.replace(/^==> text \d+\/\d+ <==\r?\n/gm, "");
  // Temporary image paths duplicate the recall pointer from history.
  if (item.images?.length) {
    body = body.replace(/^\[Image saved to \/tmp\/pi-codemode-[a-f0-9]{16}\.\w+ \(image\/\w+, \d+(?:\.\d+)?[A-Z]+\)\](?:\r?\n|$)/gm, "");
  }
  return body.trim() ? (header[1] ?? "") + body : (header[1]?.trimEnd() || "(empty)");
}

function bucket(role: string): Bucket {
  if (role === "answer") return role;
  return role === "assistant" || role === "custom" || role === "branch" ? "progress" : "evidence";
}

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const tail = Math.floor(limit / 3);
  return text.slice(0, limit - tail - 3) + " … " + text.slice(-tail);
}

interface RecordLine {
  order: number;
  label: string;
  text: string;
  priority: number;
  action?: { id: string; args: string } | null;
  unresolved?: boolean;
  complete?: string;
  userId?: string;
}

function label(item: Pick<Excerpt, "id" | "role" | "metadata">) {
  const info = [item.id, item.role.slice(0, 40), item.metadata?.slice(0, 64)].filter(Boolean).join(" ");
  return "\n[" + info.replace(/[\[\]<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "_") + "] ";
}

// Only the renderer can start a record or close Pi's summary envelope.
function quote(text: string) {
  return text.replace(/([\r\n\v\f\u0085\u2028\u2029])(?=\[)/g, "$1│ ")
    .replace(/<\/?summary>/gi, tag => "&lt;" + tag.slice(1));
}

// Fold only exact repetitions of a delimited phrase at the end of a line.
// No distinct text is cut out. A fixed search window avoids regex backtracking.
function foldRun(line: string) {
  if (line.length < 128 || !/[\s。！？.!?]$/u.test(line)) return line;
  for (let width = 2; width <= Math.min(80, line.length / 3); width++) {
    const phrase = line.slice(-width);
    if (!phrase.isWellFormed() || !line.endsWith(phrase, line.length - width)) continue;
    let at = line.length - width;
    while (at >= width && line.endsWith(phrase, at)) at -= width;
    const count = (line.length - at) / width;
    if (count >= 3 && count * width >= 128 && (!at || /[\s。！？.!?]/u.test(line[at - 1]))) {
      return line.slice(0, at) + "⟦" + phrase + "⟧×" + count;
    }
  }
  return line;
}

// A command, a retraction and a new exception can occur in any order or
// language. Keep a complete suffix, never quote a user across a missing span.
function requests(pool: RecordLine[], budget: number) {
  const lines: RecordLine[] = [];
  const crowded = pool.reduce((sum, x) => sum + x.label.length + x.text.length, 0) > budget;
  for (const item of pool) {
    // Reserve a bare gap marker if the next item's ID might not fit.
    const room = budget - item.label.length - (lines.length + 1 < pool.length ? 2 : 0);
    if (room < 1) {
      if (budget >= 2) lines.push({ ...item, label: "\n", text: "…", userId: undefined });
      break;
    }
    let text = item.text;
    if (crowded && (lines.length || text.length > room) && text.length <= 65536)
      text = text.split("\n").map(foldRun).join("\n");
    if (text.length <= room) text = quote(text);
    if (text.length > room) {
      lines.push({ ...item, text: "…", userId: undefined });
      break;
    }
    lines.push({ ...item, text });
    budget -= item.label.length + text.length;
  }
  return lines;
}

// Mark the edges at extraction time. The focused window may fit the
// renderer completely even though neither edge is a real message boundary.
function focusWindow(text: string, at: number, length: number) {
  const start = Math.max(0, at - 140);
  const end = at + length + 140;
  return (start ? "… " : "") + text.slice(start, end) + (end < text.length ? " …" : "");
}

function excerpt(text: string, size: number) {
  return clip(quote(clip(text, size)), size);
}

// Keep the whole action or just its source ID. Never fabricate an executable
// fragment by joining the ends of a long command.
function render(item: RecordLine, size: number) {
  let prefix = "";
  if (item.action === null) prefix = "action=unknown ";
  else if (item.action) {
    const args = quote(item.action.args);
    const id = item.action.id;
    prefix = "action=" + (/^[\w-]{1,32}$/.test(id) ? id : "unknown") + " ";
    if (prefix.length > size / 2) prefix = "action=unknown ";
    const room = size - prefix.length - args.length - 1;
    const intact = room >= item.text.length && room >= quote(item.text).length;
    prefix += intact || args.length <= Math.floor(size / 3) ? args + " " : "… ";
  }
  return prefix + excerpt(item.text, size - prefix.length);
}

// Whole compound identifiers stay intact (R-42 is not R-420).
// Segment ordinary words without assuming spaces or a particular language.
const words = new Intl.Segmenter("und", { granularity: "word" });
function* references(text: string) {
  for (const token of text.normalize("NFC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+(?:[-_.:/][\p{L}\p{M}\p{N}]+)*/gu) ?? []) {
    if (token.length < 2) continue;
    if (/^[a-z0-9]+$|[-_.:/]/.test(token)) yield token;
    else for (const { segment, isWordLike } of words.segment(token)) {
      if (isWordLike && segment.length > 1) yield segment;
    }
  }
}

function shape(item: RecordLine) {
  return (clip(item.action?.args ?? "", 128) + "\n" + clip(item.text, 180)).replace(/\d+/g, "#");
}

function select(pool: RecordLine[], kind: Bucket, budget: number) {
  const lines: RecordLine[] = [];
  const { first, rest } = BUCKETS[kind];
  // A normalized log shape is not an identity. Give each one a turn
  // before admitting repetitions, including receipts differing only by ID.
  const counts = new Map<string, number>();
  const layouts = new Set<string>();
  const rounds: RecordLine[][] = [];
  for (const item of pool.toSorted((a,b) => b.priority - a.priority)) {
    const key = shape(item);
    let round = counts.get(key) ?? 0;
    if (round && kind !== "evidence") continue;
    counts.set(key, round + 1);
    // Vary output layouts before repeating a template with different values.
    // Never merge receipts or demote unresolved calls and requested targets.
    if (kind === "evidence") {
      const layout = key.replace(/[\p{L}\p{M}\p{N}_#]+/gu, "#");
      if (item.priority < 3 && layouts.has(layout)) round++;
      layouts.add(layout);
    }
    (rounds[round] ??= []).push(item);
  }
  // Multiple targets share the space; a long receipt should not consume
  // the slots for all later ones. Keep a usable minimum for each excerpt.
  const ranked = rounds.flat();
  const matched = kind === "evidence" ? ranked.filter(line => line.priority >= 3) : [];
  const share = matched.length > 1 ?
    Math.max(RECEIPT_MIN, Math.floor((budget - matched.reduce((n,l) => n + l.label.length, 0)) / matched.length)) : first;
  for (const item of ranked) {
    const room = Math.floor(budget) - item.label.length;
    if (room < MIN_EXCERPT) continue;
    const size = Math.min(room, lines.length ? rest : first, item.priority >= 3 ? share : first);
    const text = render(item, size);
    const complete = item.action && item.text.length + item.action.args.length <= first
      ? render(item, Infinity) : undefined;
    lines.push({ ...item, text, complete });
    budget -= item.label.length + text.length;
  }
  return lines;
}

// Only spare space may follow a topic switch. Select whole short results,
// keeping the existing action binding, omission counts and time order.
function supplement(evidence: RecordLine[], visible: Set<number>, budget: number, topic: string) {
  const seen = new Set<string>();
  const choices = [];
  let needed = 0;
  for (const item of evidence) {
    if (!item.action || item.unresolved || item.text.length > BUCKETS.evidence.first) continue;
    const key = shape(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (visible.has(item.order) || item.label.length + item.text.length > budget) continue;
    const text = render(item, BUCKETS.evidence.first);
    const size = item.label.length + text.length;
    if (size > budget || !text.endsWith(quote(item.text))) continue;
    choices.push({ item, text, size, score: 0 });
    needed += size;
  }
  const contested = needed > budget;
  if (contested && topic) {
    // Compare word trigrams (short words intact), once per distinct fragment.
    // No permission or status inference. Equal scores keep newest first.
    const terms = new Set<string>();
    const words = new Intl.Segmenter("und", { granularity: "word" });
    for (const { segment, isWordLike } of words.segment(topic.toLowerCase())) {
      if (!isWordLike) continue;
      if (segment.length < 3) terms.add(segment);
      for (let i = 2; i < segment.length; i++) terms.add(segment.slice(i - 2, i + 1));
    }
    for (const choice of choices) {
      const body = choice.item.text.toLowerCase();
      for (const term of terms) if (body.includes(term)) choice.score++;
    }
    // A lone fragment can be a single character. Don't churn the cached prefix for it.
    if (choices.some(c => c.score > 1)) choices.sort((a, b) => b.score - a.score);
  }
  const extra = [];
  for (const { item, text, size } of choices) {
    if (size > budget) continue;
    budget -= size;
    extra.push({ ...item, text });
  }
  return { extra, topic: contested ? topic : undefined };
}

function eventGap(count: number, prioritized: number) {
  return count ? `\n[omitted event groups: ${count} (${prioritized} prioritized); history partial]` : "";
}

function omissions(missing: number, omitted: number) {
  return (missing ? "\n[omitted unresolved calls: " + missing + "; status unknown]" : "") +
    (omitted ? "\n[omitted tool results: " + omitted + "; execution history incomplete]" : "");
}

function cost(lines: RecordLine[]) {
  return lines.reduce((sum, line) => sum + line.label.length + line.text.length, 0);
}

export const MAX_CHARS = 11000;

export function checkpoint(branch: SessionEntry[], end: number, budget: number, focus = "", protectFrom?: string) {
  return handoff(branch, end, budget, focus, protectFrom)?.summary;
}

export function handoff(branch: SessionEntry[], end: number, budget: number, focus = "", protectFrom?: string, topic = "") {
  let heading = HEADER;
  const capacity = Math.min(MAX_CHARS, Math.floor(budget));
  if (!(capacity - heading.length >= 200)) return;
  const needle = focus.trim().toLowerCase();
  const users: RecordLine[] = [];
  const pools: Record<Bucket, RecordLine[]> = { answer: [], progress: [], evidence: [] };
  const batches: Parameters<typeof eventExcerpts>[0] = [];
  const goalId = objectiveSource(branch, end);
  let goal: RecordLine | undefined;
  let match: RecordLine | undefined;
  let order = 0;
  const results = new Map<string, RecordLine>();
  // history hides the damaged target and its previous versions. Keep the
  // independent evidence, but never present earlier consent as current.
  const damaged = () => { heading = HEADER + "\n[Edited content unavailable; recheck permissions before acting.]"; };
  for (const item of history(branch, end, undefined, damaged)) {
    for (const call of item.calls ?? []) {
      let line = call.resultId ? results.get(call.resultId) : undefined;
      const action = { id: item.id, args: JSON.stringify(call.args) };
      if (line) {
        line.action = action;
        if (match?.order === line.order) match.action = action;
      } else {
        // A crash can leave an invocation on disk without a receipt. This
        // proves neither success nor failure. Keep it even alongside prose.
        const source = { id: item.id, role: "call:" + call.name,
          metadata: "status=unknown call=" + call.id };
        line = { order: order++, label: label(source), text: "no verified result",
          priority: 5, action, unresolved: true };
        pools.evidence.push(line);
      }
      // Focus can recover the receipt, never an isolated command fragment.
      if (needle && !match && action.args.toLowerCase().includes(needle)) match = line;
    }
    const text = checkpointText(item);
    const i = order++;
    const instruction = item.role === "user" ? text : routedText(text, item.history);
    if (instruction !== undefined) {
      const source = item.role === "user" ? item : { ...item, role: "user via chat" };
      const header = item.images?.length ? { ...source, metadata: "images omitted; check before acting" } : source;
      users.push({ order:i, label:label(header), text:instruction, priority:0, userId:item.id });
      if (item.history?.kind !== "events") continue;
    }
    // No resume commands, checkpoints or clipped goal fragments in progress
    // or keyword matches. A historical objective cannot start a run.
    if (item.history?.kind === "control") continue;
    if (item.history?.kind === "objective") {
      if (item.id === goalId && text.trim()) {
        goal = { order: i, label: label({ id: item.id, role: "historical_goal_no_grant" }),
          text: item.incompleteInput ? "" : text, priority: 0 };
      }
      continue;
    }
    // Group before ranking, including focus. Queue traffic cannot
    // consume the candidate slots for unrelated work in progress.
    if (item.history?.kind === "events") {
      batches.push({ id: item.id, order: i, text, items: item.history.items });
      continue;
    }
    const pool = pools[bucket(item.role)];
    if (needle && !match) {
      const pos = text.toLowerCase().indexOf(needle);
      if (pos >= 0) match = { order:i, label:label(item), text:focusWindow(text, pos, needle.length), priority:0 };
    }
    if (!text) continue;
    const priority = !pool.length ? 4 : item.role.startsWith("error:") ? 2 :
      text !== "(empty)" && (pool === pools.evidence || text.length <= 360) ? 1 : 0;
    if (pool === pools.evidence || pool.length < 64 || priority >= 2 || match?.order === i) {
      const line: RecordLine = {order:i, label:label(item), text, priority};
      if (item.role.startsWith("tool:") || item.role.startsWith("error:")) {
        line.action = null;
        if (match?.order === i) match.action = null;
        results.set(item.id, line);
      }
      pool.push(line);
    }
  }
  // Do not discard results before pairing. Even an old "OK" can be the
  // only receipt for a target named by the user. Bound the reference input
  // by the largest possible contiguous request suffix.
  const evidence = pools.evidence;
  const unknown = evidence.filter(line => line.unresolved).length;
  const notices = omissions(unknown, evidence.length - unknown).length;
  const remaining = capacity - heading.length;
  if (remaining < 200) return;
  const available = remaining - notices;
  const candidates = requests(users, available);
  const targets = new Set(candidates.flatMap(line => [...references(line.text)]));
  if (targets.size) {
    // Bound each target's boost: retain its newest observation and the first
    // matching action in the visible request span. Intervening receipts still
    // rank on their own evidence, regardless of how varied the logs look.
    const first = new Map<string, RecordLine>();
    const oldestRequest = candidates.at(-1)!.order;
    for (const line of results.values()) {
      if (!line.action) continue;
      for (const ref of references(line.action.args)) {
        if (!targets.has(ref)) continue;
        if (!first.has(ref)) line.priority = Math.max(line.priority, 3);
        if (!first.has(ref) || line.order < oldestRequest) first.set(ref, line);
      }
    }
    for (const line of first.values()) line.priority = Math.max(line.priority, 3);
  }
  // Plan a complete user suffix before spending on detail. Reserve a
  // short answer and half the evidence share (including omission notices)
  // even for unnumbered actions.
  // The latest request alone takes precedence if it needs more room.
  const evidenceLimit = remaining * BUCKETS.evidence.share;
  // Keep the prior complete user suffix and newly archived requests on
  // small cuts. Count visible sources, not slots invalidated by edits.
  let protect = 0;
  if (protectFrom) {
    const start = branch.findIndex(e => e.id === protectFrom);
    if (start < 0) return;
    const span = new Set(branch.slice(start, end).map(e => e.id));
    while (protect < users.length && span.has(users[protect].userId!)) protect++;
  }
  const required = Math.max(1, protect);
  const latest = cost(candidates.slice(0, required)) + (users.length > required ? 2 : 0);
  // The tail gets one third of a clipped answer. Protect 80 characters
  // on both ends when possible, in addition to the source label.
  const answer = pools.answer[0];
  const answerFloor = answer ? Math.max(0, Math.min(
    answer.label.length + Math.max(MIN_EXCERPT, Math.min(answer.text.length, 240)),
    remaining * BUCKETS.answer.share, available - latest)) : 0;
  const evidenceFloor = Math.min(Math.max(0, evidenceLimit / 2 - notices),
    evidence.reduce((sum, line) => sum + line.label.length + RECEIPT_MIN, 0));
  const suffix = requests(users, Math.floor(available - evidenceFloor - answerFloor));
  const spare = Math.max(0, available - Math.max(latest, cost(suffix)));
  const evidenceBudget = Math.min(evidenceLimit, Math.max(0, spare - answerFloor));
  const lines = select(evidence, "evidence", evidenceBudget);
  const focusShare = match ? 0.07 : 0;
  const extra = Math.max(0, spare - cost(lines) - answerFloor);
  const scale = Math.min(remaining, extra / (BUCKETS.answer.share + BUCKETS.progress.share + focusShare));
  lines.push(...select(pools.answer, "answer",
    Math.min(remaining * BUCKETS.answer.share, answerFloor + scale * BUCKETS.answer.share)));
  const progressLimit = Math.floor(scale * BUCKETS.progress.share);
  lines.push(...select(pools.progress, "progress", progressLimit));
  if (match && !lines.some(line => line.order === match!.order &&
      (line.text.toLowerCase().includes(needle) || line.action?.args.toLowerCase().includes(needle)))) {
    const room = Math.floor(scale * focusShare) - match.label.length;
    if (room >= MIN_EXCERPT) lines.push({...match, text:render(match,room)});
  }
  const visible = new Set(lines.map(line => line.order));
  let missing = 0, omitted = 0;
  for (const line of pools.evidence) {
    if (visible.has(line.order)) continue;
    if (line.unresolved) missing++;
    else omitted++;
  }
  const gaps = omissions(missing, omitted);
  const included = requests(users, remaining - gaps.length - cost(lines));
  // Decline the cut if formatting alone would displace a new request.
  if (protect && !included[protect - 1]?.userId) return;
  lines.push(...included);
  // Use only spare room after real requests and evidence. Never isolate
  // the objective from a newer correction that fell beyond the suffix.
  if (goal) {
    const room = remaining - gaps.length - cost(lines) - goal.label.length;
    if (room >= 1) {
      const order = goal.order;
      const intact = users.every((item, i) => item.order > order || included[i]?.userId === item.userId);
      const body = intact && goal.text.length <= room ? quote(goal.text) : "";
      lines.push({ ...goal, text: body && body.length <= room ? body : "…" });
    }
  }
  // Full progress notes needn't hide concurrent outcomes when the
  // checkpoint is otherwise mostly empty. Borrow only unallocated space,
  // capped at one progress share (at least one short slot on small cuts).
  let room = Math.min(Math.max(progressLimit, BUCKETS.progress.rest), remaining - gaps.length - cost(lines));
  const events = eventExcerpts(batches, needle).map(event => ({
    label: label(event), order: event.order, priority: Number(event.important),
    text: excerpt(event.text, BUCKETS.progress.first),
  }));
  let absent = events.length;
  let prioritized = events.reduce((n, event) => n + event.priority, 0);
  const marker = cost(events) > room ? eventGap(absent, prioritized).length : 0;
  for (const event of events) {
    const available = room - marker - event.label.length;
    if (event.text.length > available) {
      if (available < BUCKETS.progress.rest && (available < MIN_EXCERPT || absent < events.length)) continue;
      event.text = clip(event.text, available);
    }
    const size = event.label.length + event.text.length;
    lines.push(event);
    room -= size;
    absent--;
    prioritized -= event.priority;
  }
  const skipped = room >= marker ? eventGap(absent, prioritized) : "";
  // Supplement earlier turns only within the intact request suffix. Don't
  // spend the remaining window on more logs from the current task.
  const oldest = included.findLast(line => line.userId);
  const prior = oldest && oldest !== included[0]
    ? evidence.filter(line => line.order > included[0].order && line.order < oldest.order) : [];
  const fill = supplement(prior, visible, remaining - gaps.length - skipped.length - cost(lines), topic);
  lines.push(...fill.extra);
  // Restore whole short action/receipt pairs only from otherwise unused space.
  let free = remaining - gaps.length - skipped.length - cost(lines);
  for (const line of lines) {
    if (!line.complete || line.complete.length > line.text.length + free) continue;
    free -= line.complete.length - line.text.length;
    line.text = line.complete;
  }
  const records = lines.sort((a,b) => b.order - a.order).map(line => line.label + line.text);
  const header = heading + omissions(missing, omitted - fill.extra.length) + skipped;
  return { summary: (header + records.join("")).toWellFormed(), topic: fill.topic,
    firstUser: oldest?.userId };
}
