// Concurrency test: many callers at once must each get their OWN answer.
//
// Why: a Worker isolate serves many requests at the same time. If anything in the
// request path were shared and held per-call data, concurrent calls could cross
// over and one caller could receive another's data. This test fires 20
// tools/call requests in parallel, each with a different name, and checks every
// response carries exactly the name that was sent.

import { describe, expect, it } from "vitest";
import { greeting, modernCall } from "./mcp-client";

describe("greet under concurrency", () => {
  it("returns each caller's own name across 20 parallel requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${String(i + 1).padStart(2, "0")}`);

    // Start all 20 requests before awaiting any, so they really overlap.
    const responses = await Promise.all(
      names.map((name, i) => modernCall(i + 1, "tools/call", { name: "greet", arguments: { name } })),
    );

    responses.forEach((body, i) => {
      const expected = greeting(names[i]!);
      expect(body).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: {
          content: [{ type: "text", text: expected }],
          structuredContent: { greeting: expected },
        },
      });
    });

    // And no name appears in anyone else's response.
    const serialized = responses.map((body) => JSON.stringify(body));
    names.forEach((name, i) => {
      expect(serialized.filter((s) => s.includes(name))).toEqual([serialized[i]]);
    });
  });
});
