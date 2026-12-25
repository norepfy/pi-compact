import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { history, type Excerpt } from "./history.ts";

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

export function registerRecall(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "session_recall",
    // Wrappers can persist a result (e.g. Codemode store/load) without its
    // source, so a later edit could not invalidate that copy.
    exposure: "model-only",
    label: "Session recall",
    description: "Search branch history by literal query (before an optional id), or read an id with character offset or 1-based image number.",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ minLength: 1, maxLength: QUERY })),
      id: Type.Optional(Type.String({ minLength: 1 })),
      before: Type.Optional(Type.String({ minLength: 1 })),
      image: Type.Optional(Type.Integer({ minimum: 1 })),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    async execute(_call, { query, id, offset, before, image }, _signal, _update, ctx) {
      const branch = ctx.sessionManager.getBranch();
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
        let start = Math.max(0, at - CONTEXT);
        const stop = snippetEnd(text, at + query.length);
        if (splitsPair(text, start)) start--;
        hits.push(render(entry, start, stop, true));
        if (hits.length === 8) {
          hits.push("Older: before=" + inline(entry.id));
          break;
        }
      }
      return reply(hits.join("\n\n") || "No matches.");
    },
  });
}
