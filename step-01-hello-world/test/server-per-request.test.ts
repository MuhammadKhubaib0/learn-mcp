// Guard test: the Worker must build a NEW McpServer for every request.
//
// Why: connecting an McpServer to a request locks it to that request's protocol
// version (2026-07-28, or the older 2025 version that starts with initialize).
// With the factory in src/server.ts each request gets a fresh server, so both
// kinds of client work in any order. If someone "optimises" index.ts to create
// one server at module level, the first request locks it, and every client on
// the other version gets "Method not found" or a missing-envelope error. That
// would show up in production as one client (say ChatGPT) failing at random.
//
// Each case sends one version first and then the other, in the same Worker, so a
// shared server is locked by the first call and the second call fails.

import { describe, expect, it } from "vitest";
import { greeting, LEGACY_VERSION, legacyCall, legacyInitialize, modernCall } from "./mcp-client";

async function expectModernGreet(id: number, name: string) {
  expect(await modernCall(id, "tools/call", { name: "greet", arguments: { name } })).toMatchObject({
    id,
    result: { structuredContent: { greeting: greeting(name) } },
  });
}

async function expectLegacyGreet(id: number, name: string) {
  expect(await legacyInitialize(id)).toMatchObject({
    id,
    result: { protocolVersion: LEGACY_VERSION, serverInfo: { name: "learn-mcp-step-01" } },
  });
  expect(await legacyCall(id + 1, "tools/call", { name: "greet", arguments: { name } })).toMatchObject({
    id: id + 1,
    result: { structuredContent: { greeting: greeting(name) } },
  });
}

describe("a fresh McpServer per request", () => {
  it("serves an older client after a 2026-07-28 client", async () => {
    await expectModernGreet(1, "Modern first");
    await expectLegacyGreet(2, "Legacy second");
  });

  it("serves a 2026-07-28 client after an older client", async () => {
    await expectLegacyGreet(1, "Legacy first");
    await expectModernGreet(3, "Modern second");
  });
});
