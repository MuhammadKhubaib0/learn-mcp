// Worker entry point.
//
// Why each piece is here:
// 1. Create the MCP handler ONCE, at module level, when the Worker starts. It is
//    only configuration and routing and holds no request data, so sharing it
//    across requests is safe.
// 2. Give it the createServer FACTORY, not a server instance, so it builds a
//    fresh McpServer for every request. A shared server gets locked to the
//    protocol version of the first request and then rejects clients on the
//    other version; test/server-per-request.test.ts guards against that.
// 3. Answer GET / with a one-line hint, so a browser check after deploying shows
//    where the MCP endpoint is. Every other request goes to the handler, which
//    serves /mcp.
// 4. When a tool creates or deletes a note, publish "resources list changed"
//    through the handler's notify controls. The notifier sits on an IN-MEMORY
//    bus inside this one copy of the Worker, so it reaches only clients that
//    hold an open subscriptions/listen stream on this same copy. A client on
//    another copy (another city) hears nothing.
//    Tested limit, stricter still: the Workers runtime ties a stream to the
//    request that opened it, so a create_note request cannot write into another
//    request's listen stream even on the same copy. The runtime blocks the write
//    and logs "Cannot perform I/O on behalf of a different request"; the tool
//    call itself still succeeds. That is fine for this step, because every
//    resources/list reads KV fresh. Real delivery needs the listen stream and
//    the publisher in one place every request can reach: a Durable Object
//    (step 11). The call stays, so nothing else changes when that bus arrives.

import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Module scope: constants and the handler only. Never request data. The factory
// runs per request, after `handler` exists, so the callback can use it safely.
const handler = createMcpHandler(() =>
  createServer({ onNotesChanged: () => handler.notify.resourcesChanged() }),
);

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-03: the MCP endpoint is at /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
