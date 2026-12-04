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
// 5. Route auth traffic to Better Auth (src/auth.ts), the OAuth server:
//    - /api/auth/* : sign-up, sign-in, client registration, authorize, token, JWKS.
//    - /.well-known/* : the discovery documents a client reads after a 401
//      (protected-resource metadata and authorization-server metadata). They
//      live outside /api/auth because the RFCs fix their paths, and Better
//      Auth's plugins answer them itself.
//    - /sign-in and /consent : the two pages a person sees while connecting.
// 6. /mcp needs a valid access token. requireMcpAuth (from Better Auth's MCP
//    plugin) checks its signature, issuer, expiry and audience (minted for THIS
//    /mcp). With no token or a bad one it answers 401 with a WWW-Authenticate
//    header pointing at our protected-resource metadata, which is how Claude and
//    ChatGPT discover where to sign in. With a good token, src/identity.ts adds
//    the user's current role from D1, and the identity rides into the tools as
//    this request's authInfo (handler.fetch), never through shared state.
// 7. CORS preflights (OPTIONS) carry no token by design and run no tools, so
//    they go straight to the MCP handler, which answers them.

import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { MCP_RESOURCE, auth } from "./auth";
import { identityFromClaims, toAuthInfo } from "./identity";
import { consentPage, signInPage } from "./pages";
import { createServer } from "./server";

// Module scope: constants and the handler only. Never request data. The factory
// runs per request, after `handler` exists, so the callback can use it safely.
const handler = createMcpHandler(() =>
  createServer({ onNotesChanged: () => handler.notify.resourcesChanged() }),
);

// Also module scope: the token check is configuration, built once. The callback
// runs per request, only after the token has been verified.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const identity = await identityFromClaims(claims);
    if (identity instanceof Response) return identity; // a 403: no longer a member
    // requireMcpAuth accepted the token, so the header is "<scheme> <token>".
    const token = request.headers.get("authorization")?.split(" ")[1] ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(identity, token, claims, MCP_RESOURCE) });
  },
  { resource: MCP_RESOURCE },
);

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-04: the MCP endpoint is at /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && url.pathname === "/consent") return consentPage();

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return protectedMcp(request);
    }

    return new Response("Not found. The MCP endpoint is at /mcp\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
