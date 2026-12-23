import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { history, type Excerpt } from "./history.ts";

const HEADER = "History (partial)";
const BUCKETS = {
  user:     { share: 0.44, first: 3200, rest: 640 },
  answer:   { share: 0.15, first: 1400, rest: 400 },
  progress: { share: 0.14, first: 720,  rest: 350 },
  evidence: { share: 0.20, first: 480,  rest: 320 },
};
type Bucket = keyof typeof BUCKETS;

function bucket(role: string): Bucket {
  if (role === "user" || role === "answer") return role;
  return role === "assistant" || role === "custom" || role === "branch" ? "progress" : "evidence";
}

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const tail = Math.floor(limit / 3);
  return text.slice(0, limit - tail - 3) + " … " + text.slice(-tail);
}

// Ranking only: never infer success, permission or task state from a pattern.
const change = /\b(?:instead|supersede\w*|cancel\w*|revok\w*|correction|must|never|do not|only|approved?|pending|blocked)\b|改为|改成|撤销|取消|禁止|不能|不得|不再|仅限|必须|待办|变更|只允许|暂缓/i;
const grant = /\b(?:approved?|approval|permission|authori[sz](?:e|ed|ation)|allow(?:ed)?|may|go ahead|green light|consent|permitted|you can)\b|同意|授权|批准|许可|可以|允许|放行|准许/i;
const outcome = /\b(?:receipt|confirmation|transaction|completed|submitted|deployed|committed|rolled back|failed|blocked)\b|回执|收据|已完成|已执行|已提交|已发送|失败|阻塞/i;

interface RecordLine {
  order: number;
  label: string;
  text: string;
  priority: number;
  anchor?: number;
}

function label(item: Excerpt) {
  const info = [item.id, item.role.slice(0, 40), item.metadata?.slice(0, 64)].filter(Boolean).join(" ");
  return "\n[" + info.replace(/[\[\]<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu, "_") + "] ";
}

function excerpt(text: string, size: number, anchor = -1) {
  if (text.length > size && anchor > size / 2 && anchor < text.length - size / 4) {
    const part = Math.floor(size / 4);
    const start = anchor - Math.floor(part / 2);
    text = text.slice(0, part) + " … " + text.slice(start, start + 2 * part - 6) + " … " + text.slice(-part);
  }
  return clip(quote(clip(text, size)), size);
}

// Only the renderer can start a record or close Pi's summary envelope.
function quote(text: string) {
  return text.replace(/([\r\n\v\f\u0085\u2028\u2029])(?=\[)/g, "$1│ ")
    .replace(/<\/?summary>/gi, tag => "&lt;" + tag.slice(1));
}

// Try to keep every distinct instruction first. A long sequence of numbered
// polls can share a literal suffix: keep each number and the newest full copy.
// Never factor a change of direction or a potential permission this way.
function fitRequests(pool: RecordLine[], budget: number) {
  const capacity = budget;
  const crowded = pool.reduce((n,x) => n + x.label.length + x.text.length, 0) > capacity;
  const lines: RecordLine[] = [];
  const templates = new Set<string>();
  const seen = new Set<string>();
  let gap = false;
  for (const item of pool) {
    const raw = item.text;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const permit = grant.test(raw);
    let text = raw;
    if (permit && (gap || raw.length + item.label.length > capacity)) {
      // Keep a lookup ID, not part of a grant. Newer complete records
      // should not lose their space because this older one cannot fit.
      text = "…";
      gap = true;
    } else if (raw.length > capacity) return;
    else if (crowded && raw.length > 180 && item.anchor === undefined && !permit) {
      const number = /\d+/.exec(raw);
      if (number) {
        const end = number.index + number[0].length;
        const tail = raw.slice(end);
        const template = raw.slice(0, number.index) + "0" + tail;
        if (tail.length > 180 && templates.has(template)) text = raw.slice(0,end) + " …";
        else templates.add(template);
      }
    }
    text = quote(text);
    budget -= item.label.length + text.length;
    if (budget < 0) return;
    lines.push({ ...item, text });
  }
  return lines;
}

function select(pool: RecordLine[], kind: Bucket, budget: number) {
  if (kind === "user") {
    const full = fitRequests(pool, budget);
    if (full) return full;
  }
  const lines: RecordLine[] = [];
  const { first, rest } = BUCKETS[kind];
  const ranked = pool.toSorted((a,b) => b.priority - a.priority);
  // Give each log shape a turn before its repetitions. A digit-normalized
  // shape is not an identity: two similar receipts may refer to different jobs.
  const counts = new Map<string, number>();
  const rounds: RecordLine[][] = [];
  for (const item of ranked) {
    let round = 0;
    if (kind !== "user") {
      const key = clip(item.text, 180).replace(/\d+/g, "#");
      round = counts.get(key) ?? 0;
      if (round && kind !== "evidence") continue;
      counts.set(key,round+1);
    }
    (rounds[round] ??= []).push(item);
  }
  let gap = Infinity;
  for (const item of rounds.flat()) {
    const room = Math.floor(budget) - item.label.length;
    if (room < 48) {
      gap = Math.min(gap, item.order);
      continue;
    }
    const limit = Math.min(room, lines.length ? rest : first);
    const clipped = kind === "user" && (item.text.length > limit || quote(item.text).length > limit);
    if (clipped) gap = Math.min(gap, item.order);
    // Even within a single request a permission can precede its withdrawal.
    const text = clipped && grant.test(item.text)
      ? "…" : excerpt(item.text, limit, item.anchor);
    lines.push({ ...item, text });
    budget -= item.label.length + text.length;
  }
  return kind === "user" && gap < Infinity
    ? lines.filter(line => line.order <= gap || !grant.test(line.text))
    : lines;
}

export function checkpoint(branch: SessionEntry[], end: number, budget: number, focus = "") {
  const remaining = Math.min(11000, Math.floor(budget)) - HEADER.length;
  if (remaining < 200) return;
  const needle = focus.trim().toLowerCase();
  const pools: Record<Bucket, RecordLine[]> = { user: [], answer: [], progress: [], evidence: [] };
  let match: RecordLine | undefined;
  let userMatch: { order: number; at: number } | undefined;
  let order = 0;
  for (const item of history(branch, end, role => role !== "calls" || !!needle || pools.evidence.length < 8)) {
    const kind = bucket(item.role);
    const pool = pools[kind];
    const text = item.prose || item.text;
    const i = order++;
    if (needle && !match && !userMatch) {
      const pos = item.text.toLowerCase().indexOf(needle);
      // A separate focused user fragment could bypass the gap filter
      // or sever "do not" from its action. Only shift an existing excerpt.
      if (pos >= 0 && kind === "user") userMatch = {order:i, at:pos};
      else if (pos >= 0) match = { order:i, label:label(item), text:item.text.slice(Math.max(0,pos-32),pos+Math.max(140,needle.length)), priority:0 };
    }
    // Inspect bounded ends, never parse a large log as a whole.
    const sample = text.length <= 640 ? text : text.slice(0,320) + " " + text.slice(-320);
    const anchor = kind === "user" ? change.exec(text)?.index : undefined;
    const salient = kind === "user" ? anchor !== undefined : outcome.test(sample);
    const priority = !pool.length ? 4 : salient ? 2 : text.length <= 360 ? 1 : 0;
    if (pool.length < 64 || priority >= 2 || kind === "user")
      pool.push({order:i, label:label(item), text, priority, anchor});
  }
  const origin = pools.user.at(-1);
  if (origin && origin.priority < 2) origin.priority = 1;
  const lines: RecordLine[] = [];
  for (const kind of Object.keys(BUCKETS) as Bucket[]) {
    const extra = kind === "user" && !match ? 0.07 : 0;
    lines.push(...select(pools[kind], kind, remaining * (BUCKETS[kind].share + extra)));
  }
  if (userMatch) {
    const source = pools.user.find(line => line.order === userMatch.order);
    const kept = lines.find(line => line.order === userMatch.order);
    if (source && kept && source.anchor === undefined && !grant.test(source.text) &&
        !kept.text.toLowerCase().includes(needle)) {
      kept.text = excerpt(source.text, kept.text.length, userMatch.at);
    }
  }
  if (match && !lines.some(line => line.order === match!.order && line.text.toLowerCase().includes(needle))) {
    const room = Math.floor(remaining * 0.07) - match.label.length;
    if (room >= 48) lines.push({...match, text:excerpt(match.text,room)});
  }
  const records = lines.sort((a,b) => b.order - a.order).map(line => line.label + line.text);
  return (HEADER + records.join("")).toWellFormed();
}
