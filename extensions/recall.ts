import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { callText, history, type Excerpt } from "./history.ts";

const PAGE = 4000;
const QUERY = 256;
const CONTEXT = 100;
const LINE_BREAK = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/g;

function reply(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}

function splitsPair(text: string, at: number) {
  return (text.codePointAt(at - 1) ?? 0) > 0xffff;
}

function snippetEnd(text: string, matchEnd: number) {
  let stop = matchEnd + CONTEXT;
  if (splitsPair(text, stop)) stop++;
  if (stop >= text.length) return text.length;

  // Include the last matched unit: a query ending in a break must not extend the next line.
  const from = matchEnd - 1;
  const limit = stop + CONTEXT;
  const br = text.slice(from, limit + 1).search(LINE_BREAK);
  const lineEnd = br < 0 ? text.length : from + br;
  return lineEnd > stop && lineEnd <= limit ? lineEnd : stop;
}

function inline(value: string) {
  return value.toWellFormed().replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\[\]\\]/gu,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function render(entry: Excerpt, start: number, end: number, snippet = false) {
  const label = inline(entry.id) + " " + inline(entry.role.slice(0, 40));
  const metadata = entry.metadata ? " metadata=" + inline(entry.metadata.slice(0,128)) : "";
  // Quote after slicing: offsets always refer to the original UTF-16 text.
  const body = entry.text.slice(start, end).replace(LINE_BREAK, "$&> ");
  const left = snippet && start > 0 ? "… " : "";
  const right = snippet && end < entry.text.length ? " …" : "";
  return `[${label}] offset=${start}${metadata}\n> ${left}${body}${right}`;
}

// Count distinct terms in one passage, not across an entire log. Each regex
// tracks its next hit; jump to the earliest window that can add a new term.
function passage(text: string, terms: RegExp[]) {
  const hits = terms.map(term => {
    term.lastIndex = 0;
    return term.exec(text);
  });
  let best = { score: 0, start: 0, end: 0 };
  while (true) {
    let start = Infinity;
    for (const hit of hits) if (hit) start = Math.min(start, hit.index);
    if (!Number.isFinite(start)) return best;
    let score = 0, end = start, outside = Infinity;
    for (const hit of hits) {
      if (!hit) continue;
      const stop = hit.index + hit[0].length;
      if (stop <= start + QUERY) {
        score++;
        end = Math.max(end, stop);
      } else {
        outside = Math.min(outside, stop);
      }
    }
    if (score > best.score) best = { score, start, end };
    if (!Number.isFinite(outside)) return best;
    for (const [i, hit] of hits.entries()) {
      if (!hit || hit.index >= outside - QUERY) continue;
      const term = terms[i];
      term.lastIndex = outside - QUERY;
      if (splitsPair(text, term.lastIndex)) term.lastIndex++;
      hits[i] = term.exec(text);
    }
  }
}

function snippet(entry: Excerpt, start: number, end: number) {
  const { text } = entry;
  let from = Math.max(0, start - CONTEXT);
  if (splitsPair(text, from)) from--;
  let to = snippetEnd(text, end);
  // Calls render one per line. Do not mix neighboring commands into a
  // match; keep source offsets and any lines spanned by the query itself.
  if (entry.calls && start >= (entry.prose?.length ?? 0)) {
    from = Math.max(from, text.lastIndexOf("\n", start - 1) + 1);
    const next = text.indexOf("\n", end);
    if (next >= 0) to = Math.min(to, next);
  }
  return render(entry, from, to, true);
}

function quote(entry: Excerpt, start = 0, end = entry.text.length) {
  let stop = Math.min(end, start + 240);
  if (splitsPair(entry.text, stop)) stop--;
  return render(entry, start, stop, true);
}

function trace(entries: () => Iterable<Excerpt>, id: string) {
  // history() walks newest first. From a receipt, find only its verified
  // owner, never another command with the same call ID.
  let seed: Excerpt | undefined;
  const pairs: string[][] = [];
  const receipts = new Map<string, string[]>();
  for (const entry of entries()) {
    if (entry.id === id) {
      seed = entry;
      if (!entry.calls && !entry.metadata?.startsWith("call=")) break;
    }
    if (!seed) continue;
    if (entry !== seed && !entry.calls?.some(call => call.resultId === id)) continue;
    let start = entry.prose ? entry.prose.length + 1 : 0;
    for (const call of entry.calls ?? []) {
      const end = start + callText(call).length;
      if (entry === seed || call.resultId === id) {
        if (pairs.length === 4) {
          pairs.push(["[…truncated]"]);
          break;
        }
        const pair = [quote(entry, start, end), "pair: unknown"];
        pairs.push(pair);
        if (call.resultId) receipts.set(call.resultId, pair);
      }
      start = end + 1;
    }
    if (pairs.length) break;
  }
  if (!seed) return reply("Entry not found.");
  if (!pairs.length) return reply(seed.metadata?.startsWith("call=") ? "pair: unknown" : "pair: none");

  // Fetch only visible receipts; don't keep a branch-sized text index.
  if (receipts.size) for (const entry of entries()) {
    const pair = receipts.get(entry.id);
    if (!pair) continue;
    pair[1] = quote(entry);
    receipts.delete(entry.id);
    if (!receipts.size) break;
  }
  const truncated = "\n\n[…truncated]";
  let output = "";
  for (const pair of pairs) {
    const block = (output ? "\n\n" : "") + pair.join("\n\n");
    if (output.length + block.length + truncated.length > PAGE) return reply(output + truncated);
    output += block;
  }
  return reply(output);
}

function ranked(entries: Iterable<Excerpt>, search: string) {
  const keywords = search.trim().split(/\s+/u);
  if (!keywords[0] || keywords.length > 16 || search.length > QUERY)
    throw new Error("Invalid search: provide 1–256 UTF-16 units and at most 16 whitespace-separated keywords.");
  const terms = [...new Map(keywords.map(s => [s.toLowerCase(), s])).values()]
    .map(s => new RegExp(s.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "giu"));
  const hits: { score: number; text: string }[] = [];
  for (const entry of entries) {
    const { score, start, end } = passage(entry.text, terms);
    if (!score || (hits.length === 5 && score <= hits[4].score)) continue;
    hits.push({ score, text: snippet(entry, start, end) });
    hits.sort((a, b) => b.score - a.score);
    if (hits.length > 5) hits.pop();
    if (hits.length === 5 && hits[4].score === terms.length) break;
  }
  return reply(hits.map(hit => hit.text).join("\n\n") || "No matches.");
}

export function registerRecall(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "session_recall",
    // Wrappers can persist a result (e.g. Codemode store/load) without its
    // source, so a later edit could not invalidate that copy.
    exposure: "model-only",
    label: "Session recall",
    description: "Recall active-branch history: literal query (optional before id), ranked keyword search (no cursor), read id (offset or 1-based image), or id + trace: true for one verified call/result hop.",
    parameters: Type.Object({
      search: Type.Optional(Type.String({ minLength: 1, maxLength: QUERY })),
      trace: Type.Optional(Type.Boolean()),
      query: Type.Optional(Type.String({ minLength: 1, maxLength: QUERY })),
      id: Type.Optional(Type.String({ minLength: 1 })),
      before: Type.Optional(Type.String({ minLength: 1 })),
      image: Type.Optional(Type.Integer({ minimum: 1 })),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    async execute(_call, { search, query, id, offset, before, image, trace: linked }, _signal, _update, ctx) {
      const branch = ctx.sessionManager.getBranch();
      if (linked) {
        if (!id || [query, search, offset, before, image].some(x => x !== undefined))
          throw new Error("Use trace with id only.");
        return trace(() => history(branch), id);
      }
      if (search !== undefined) {
        if (query !== undefined || id !== undefined) throw new Error("Provide only one of search, query, or id.");
        if (before !== undefined || offset !== undefined || image !== undefined)
          throw new Error("search cannot be combined with before, offset, or image.");
        return ranked(history(branch), search);
      }
      if (id !== undefined) {
        if (!id || query !== undefined || before !== undefined) throw new Error("Provide either id or query.");
        let start = offset ?? 0;
        if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid offset.");
        for (const entry of history(branch)) {
          if (entry.id !== id) continue;
          if (image !== undefined) {
            if (offset !== undefined) throw new Error("Choose either offset or image.");
            const block = entry.images?.[image - 1];
            if (!block) return reply("Image not found.");
            return { content: [block], details: {} };
          }
          const { text } = entry;
          if (start >= text.length) return reply("End of entry.");
          if (splitsPair(text, start)) start--;
          let end = Math.min(start + PAGE, text.length);
          if (splitsPair(text, end)) end--;
          const next = end < text.length ? `\nNext offset=${end}` : "";
          return reply(render(entry, start, end) + next);
        }
        return reply("Entry not found.");
      }

      if (!query?.trim() || query.length > QUERY || offset !== undefined || image !== undefined)
        throw new Error(`Provide a query (1–${QUERY} characters) or an id with optional offset.`);
      const end = before === undefined ? branch.length : branch.findIndex(entry => entry.id === before);
      if (end < 0) throw new Error("Invalid before cursor for this branch.");
      const hits: string[] = [];
      for (const entry of history(branch, end)) {
        const { text } = entry;
        const at = text.indexOf(query);
        if (at < 0) continue;
        hits.push(snippet(entry, at, at + query.length));
        if (hits.length === 8) {
          hits.push("Older: before=" + inline(entry.id));
          break;
        }
      }
      return reply(hits.join("\n\n") || "No matches.");
    },
  });
}
