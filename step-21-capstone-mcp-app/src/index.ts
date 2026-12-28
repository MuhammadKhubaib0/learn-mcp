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
//    /upgrade, /billing/* and /stripe/webhook (step 20, src/billing.ts) are how a
//    company pays, outside the chat. The webhook takes no token: Stripe's
//    signature is its proof.
// 7. CORS preflights (OPTIONS) carry no token by design and run no tools, so
//    they go straight to the MCP handler, which answers them.

import { env } from "cloudflare:workers";
import { queueName } from "./queue-names";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { MCP_RESOURCE, auth } from "./auth";
import { resolveTenant, toAuthInfo } from "./tenant";
import { checkScopes, scopeMode } from "./scopes";
import { ORG_CLAIM } from "./auth-options";
import { acceptInvitationPage, billingResultPage, consentPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { consumeImports } from "./imports-consumer";
import { handleStripeWebhook, handleUpgradePage, handleUpgradeStart } from "./billing";
// The Durable Object class must be exported from the Worker's main module (step 11).
export { UserState } from "./user-state";
// So is the Workflow class (step 13): the SALES_REPORT binding runs it.
export { SalesReportWorkflow } from "./report-workflow";
// And step 15's per-company events object (subscriptions and deliveries).
export { CompanyEvents } from "./company-events";
// And step 20's per-company count of tool calls.
export { CompanyUsage } from "./company-usage";

// Step 15: the events queues. Their code is loaded on first use, not at start-up.
const EVENT_QUEUES = new Set([queueName("events"), queueName("events-dlq")]);

// Module scope: constants and the handler only. Never request data. The factory
// runs per request.
const handler = createMcpHandler(() => createServer());

// Also module scope: the token check is configuration, built once. The callback
// runs per request, only after the token has been verified.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // Step 16: the scope gate (src/scopes.ts), after the token is verified and
    // before any database work. Report mode logs a missing scope and lets the
    // call run; enforce mode refuses it (403 insufficient_scope, built by
    // Better Auth from the error checkScopes throws). An oversized body is
    // refused here too, before anything parses it.
    const granted = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
    const refused = await checkScopes(request, granted, scopeMode(env.SCOPE_ENFORCEMENT), {
      orgId: typeof claims[ORG_CLAIM] === "string" ? claims[ORG_CLAIM] : undefined,
      userId: typeof claims.sub === "string" ? claims.sub : undefined,
      clientId: typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : undefined,
    });
    if (refused) return refused;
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

// Step 16 (risk R11): which sign-in endpoints are limited per IP, and by which binding.
const AUTH_LIMITED: Readonly<Record<string, "AUTH_LIMIT" | "REGISTER_LIMIT">> = {
  "/api/auth/sign-up/email": "AUTH_LIMIT",
  "/api/auth/sign-in/email": "AUTH_LIMIT",
  "/api/auth/oauth2/register": "REGISTER_LIMIT",
};

/**
 * A 429 when this IP has used up its limit for a sign-in endpoint. The IP comes
 * from Cloudflare's cf-connecting-ip, which Cloudflare always sets in front of
 * a deployed Worker; with no such header (local development and tests) the
 * request isn't limited here.
 */
async function authRateLimit(request: Request, url: URL, env: Env): Promise<Response | undefined> {
  const binding = request.method === "POST" ? AUTH_LIMITED[url.pathname] : undefined;
  const ip = request.headers.get("cf-connecting-ip");
  if (!binding || !ip) return undefined;
  const { success } = await env[binding].limit({ key: `${url.pathname}:${ip}` });
  if (success) return undefined;
  console.log(JSON.stringify({ event: "auth_rate_limited", path: url.pathname }));
  return new Response(JSON.stringify({ code: "TOO_MANY_REQUESTS", message: "Too many attempts from this network. Wait a minute and try again." }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": "60" },
  });
}

// Annotated, not `satisfies`: cloudflare.config.ts imports this module to type
// Env, so Env can't also be inferred from this object (a circular type).
const worker: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-20: the MCP endpoint is at /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
      const limited = await authRateLimit(request, url, env);
      if (limited) return limited;
      return auth.handler(request);
    }
    if (request.method === "GET" && url.pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && url.pathname === "/consent") return consentPage();
    if (request.method === "GET" && url.pathname === "/select-company") return selectCompanyPage();
    if (request.method === "GET" && url.pathname === "/accept-invitation") return acceptInvitationPage();

    if (url.pathname === "/upgrade" && request.method === "GET") return handleUpgradePage(request);
    if (url.pathname === "/upgrade" && request.method === "POST") return handleUpgradeStart(request);
    if (request.method === "GET" && url.pathname === "/billing/done") return billingResultPage(true);
    if (request.method === "GET" && url.pathname === "/billing/cancelled") return billingResultPage(false);
    if (request.method === "POST" && url.pathname === "/stripe/webhook") return handleStripeWebhook(request);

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
