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
// 4. (Steps 03 and 04 published "resources list changed" here when a note
//    changed. Step 05 replaced the notes with read-only sales tools, so there is
//    nothing to announce.)
// 5. Route auth traffic to Better Auth (src/auth.ts), the OAuth server:
//    - /api/auth/* : sign-up, sign-in, client registration, authorize, token, JWKS.
//    - /.well-known/* : the discovery documents a client reads after a 401
//      (protected-resource metadata and authorization-server metadata). They
//      live outside /api/auth because the RFCs fix their paths, and Better
//      Auth's plugins answer them itself.
//    - /sign-in, /select-company and /consent : the pages a person sees while
//      connecting (the picker only if they belong to two or more companies).
//    - /accept-invitation : where an invited person joins a company.
// 6. /mcp needs a valid access token. requireMcpAuth (from Better Auth's MCP
//    plugin) checks its signature, issuer, expiry and audience (minted for THIS
//    /mcp). With no token or a bad one it answers 401 with a WWW-Authenticate
//    header pointing at our protected-resource metadata, which is how Claude and
//    ChatGPT discover where to sign in. With a good token, src/tenant.ts builds
//    the request's tenant context (company and user from the token, current
//    role from D1, tier), and it rides into the tools as this request's
//    authInfo (handler.fetch), never through shared state.
// 7. CORS preflights (OPTIONS) carry no token by design and run no tools, so
//    they go straight to the MCP handler, which answers them.

import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { MCP_RESOURCE, auth } from "./auth";
import { resolveTenant, toAuthInfo } from "./tenant";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { consumeImports } from "./imports";
// The Durable Object class must be exported from the Worker's main module (step 11).
export { UserState } from "./user-state";
// So is the Workflow class (step 13): the SALES_REPORT binding runs it.
export { SalesReportWorkflow } from "./reports";
// And step 15's per-company events object (subscriptions and deliveries).
export { CompanyEvents } from "./company-events";

// Step 15: the events queues. Their code is loaded on first use, not at start-up.
const EVENT_QUEUES = new Set(["learn-mcp-step-15-events", "learn-mcp-step-15-events-dlq"]);

// Module scope: constants and the handler only. Never request data. The factory
// runs per request.
const handler = createMcpHandler(() => createServer());

// Also module scope: the token check is configuration, built once. The callback
// runs per request, only after the token has been verified.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // ONE tenant context per request: company and user from the token, role
    // and tier read now. A fresh random requestId ties this request's log lines
    // (and later, its background work) together.
    const tenant = await resolveTenant(claims, crypto.randomUUID(), MCP_RESOURCE);
    if (tenant instanceof Response) return tenant; // 401 (no company in the token) or 403 (not a member)
    // requireMcpAuth accepted the token, so the header is "<scheme> <token>".
    const token = request.headers.get("authorization")?.split(" ")[1] ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(tenant, token, claims, MCP_RESOURCE) });
  },
  { resource: MCP_RESOURCE },
);

// Annotated, not `satisfies`: cloudflare.config.ts imports this module to type
// Env, so Env can't also be inferred from this object (a circular type).
const worker: ExportedHandler<Env> = {
  fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-15: the MCP endpoint is at /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && url.pathname === "/consent") return consentPage();
    if (request.method === "GET" && url.pathname === "/select-company") return selectCompanyPage();
    if (request.method === "GET" && url.pathname === "/accept-invitation") return acceptInvitationPage();

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return protectedMcp(request);
    }

    return new Response("Not found. The MCP endpoint is at /mcp\n", { status: 404 });
  },

  // The queue consumer (step 12): the order-imports queue and its dead-letter
  // queue both arrive here; batch.queue says which. Each message is acked or
  // retried on its own (src/imports.ts), so this never throws for the batch.
  // Step 15: the events queue and its dead letters are routed by name.
  async queue(batch) {
    if (EVENT_QUEUES.has(batch.queue)) {
      const { consumeEvents } = await import("./event-delivery");
      await consumeEvents(batch);
      return;
    }
    await consumeImports(batch);
  },

  // Step 15: no cron. Events whose publish failed after the commit are found
  // by the company's CompanyEvents alarm, set only after a write (see NOTES.md).
};
export default worker;
