// ⚠️ A DELIBERATELY BAD tool, kept only for comparison (see bad-vs-good.md).
//
// It does the same job as create_note in server.ts, designed badly on purpose.
// createServer() never registers it, so it is NOT on the live server: next to
// create_note it would confuse the model. test/bad-tool.test.ts registers it on a
// throwaway server to show what it lets through.
//
// What is wrong with it, on purpose:
// 1. Vague name: "save" what? A note, a file, a setting?
// 2. No title and no description: the model must guess when to call it.
// 3. Loose schema: no length limits, and `info` accepts anything at all.
// 4. No account field: the customer has to be crammed into the text, or is lost.
// 5. No annotations: hosts must assume it may destroy data, and ask every time.
// 6. Returns a bare "ok": no ID, so the model can't read or delete what it saved.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "./notes";

export function registerBadSaveTool(server: McpServer): void {
  server.registerTool(
    "save",
    {
      inputSchema: z.object({
        text: z.string(),
        // `any` turns off validation: an object, a number or null all pass.
        info: z.any().optional(),
      }),
    },
    async ({ text }) => {
      // `info` is accepted and then silently ignored, so whatever the model put
      // there (a due date, the customer) is lost without a word.
      await createNote({ account: "unknown", body: text, kind: "other" });
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
