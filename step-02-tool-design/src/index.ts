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

import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Module scope: constants and the handler only. Never request data.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-02: the MCP endpoint is at /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
