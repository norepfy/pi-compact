import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { history } from "./history.ts";

const PAGE = 4000;
const QUERY = 256;

function reply(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}

export function registerRecall(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "session_recall",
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
      const entries = history(ctx.sessionManager.getBranch());
      if (id !== undefined) {
        if (!id || query !== undefined || before !== undefined) throw new Error("Provide either id or query.");
        const start = offset ?? 0;
        if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid offset.");
        for (const entry of entries) {
          if (entry.id !== id) continue;
          if (image !== undefined) {
            if (offset !== undefined) throw new Error("Choose either offset or image.");
            const block = entry.images?.[image - 1];
            if (!block) return reply("Image not found.");
            return { content: [block], details: {} };
          }
          const { text } = entry;
          if (start >= text.length) return reply("End of entry.");
          let end = Math.min(start + PAGE, text.length);
          if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
          const next = end < text.length ? `\nNext offset=${end}` : "";
          return reply(`[${id} ${entry.role.slice(0, 40)}] offset=${start}\n${text.slice(start, end)}${next}`);
        }
        return reply("Entry not found.");
      }

      if (!query?.trim() || query.length > QUERY || offset !== undefined || image !== undefined)
        throw new Error(`Provide a query (1–${QUERY} characters) or an id with optional offset.`);
      const hits: string[] = [];
      for (const { id, role, text } of entries) {
        if (before) {
          if (id === before) before = undefined;
          continue;
        }
        const at = text.indexOf(query);
        if (at < 0) continue;
        const start = Math.max(0, at - 100);
        hits.push(`[${id} ${role.slice(0, 40)}] offset=${start}\n${text.slice(start, at + query.length + 100)}`);
        if (hits.length === 8) {
          hits.push("Older: before=" + id);
          break;
        }
      }
      return reply(hits.join("\n\n") || "No matches.");
    },
  });
}
