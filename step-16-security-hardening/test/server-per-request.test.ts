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
import { LEGACY_VERSION, legacyCall, legacyInitialize, modernCall } from "./mcp-client";
import { UNTRUSTED_NOTICE } from "../src/server";

// whoami is read-only and needs no database, so it is a safe tool to probe with.
// Since step 16 (risk R1) its result is the data, then the untrusted-text notice,
// with the field list in _meta, so this also proves both protocol versions get it.
const listCall = { name: "whoami", arguments: {} };
const listResult = {
  content: [{ type: "text" }, { type: "text", text: UNTRUSTED_NOTICE }],
  _meta: { "io.stockroom/untrusted": ["name", "company"] },
};

async function expectModernList(id: number) {
  expect(await modernCall(id, "tools/call", listCall)).toMatchObject({ id, result: listResult });
}

async function expectLegacyList(id: number) {
  expect(await legacyInitialize(id)).toMatchObject({
    id,
    result: { protocolVersion: LEGACY_VERSION, serverInfo: { name: "learn-mcp-step-16" } },
  });
  expect(await legacyCall(id + 1, "tools/call", listCall)).toMatchObject({ id: id + 1, result: listResult });
}

describe("a fresh McpServer per request", () => {
  it("serves an older client after a 2026-07-28 client", async () => {
    await expectModernList(1);
    await expectLegacyList(2);
  });

  it("serves a 2026-07-28 client after an older client", async () => {
    await expectLegacyList(1);
    await expectModernList(3);
  });
});
