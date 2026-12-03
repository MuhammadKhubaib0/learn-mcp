// Concurrency test: many callers at once must each get their OWN note back.
//
// Why: a Worker copy serves many requests at the same time. If anything in the
// request path were shared and held per-call data, concurrent calls could cross
// over and one caller could receive another's note. This test fires 20
// create_note calls in parallel, each with a different account, then reads each
// note back and checks it holds exactly what that caller sent.

import { describe, expect, it } from "vitest";
import { callTool, savedNoteId } from "./mcp-client";

describe("create_note under concurrency", () => {
  it("gives each of 20 parallel callers their own note", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Customer ${String(i + 1).padStart(2, "0")}`);

    // Start all 20 requests before awaiting any, so they really overlap.
    const created = await Promise.all(
      accounts.map((account, i) =>
        callTool("create_note", { account, body: `Body for ${account}`, kind: "call" }, i + 1),
      ),
    );

    const ids = created.map((result, i) => {
      expect(result.content[0]!.text).toContain(accounts[i]!);
      return savedNoteId(result);
    });
    // 20 different notes, not one note overwritten 20 times.
    expect(new Set(ids).size).toBe(20);

    // Each note holds its own caller's account and body, and nobody else's.
    for (const [i, id] of ids.entries()) {
      const text = (await callTool("get_note", { id })).content[0]!.text;
      expect(text).toContain(`Account: ${accounts[i]}`);
      expect(text).toContain(`Body for ${accounts[i]}`);
    }
  });
});
