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
// 4. Route auth traffic to Better Auth (src/auth.ts), the OAuth server:
//    - /api/auth/* : sign-up, sign-in, client registration, authorize, token, JWKS.
//    - /.well-known/* : the discovery documents a client reads after a 401
//      (protected-resource metadata and authorization-server metadata). They
//      live outside /api/auth because the RFCs fix their paths, and Better
//      Auth's plugins answer them itself.
//    - /sign-in, /select-company and /consent : the pages a person sees while
//      connecting (the picker only if they belong to two or more companies).
//    - /accept-invitation : where an invited person joins a company. GET is the
//      page; POST uses the invitation, for the person signed in in that browser.
// 5. /mcp needs a valid access token. requireMcpAuth (from Better Auth's MCP
//    plugin) checks its signature, issuer, expiry and audience (minted for THIS
//    /mcp). With no token or a bad one it answers 401 with a WWW-Authenticate
//    header pointing at our protected-resource metadata, which is how Claude and
//    ChatGPT discover where to sign in. With a good token, src/tenant.ts builds
//    the request's tenant context (company and user from the token, current
//    role from D1), and it rides into the tools as this request's authInfo
//    (handler.fetch), never through shared state.
// 6. CORS preflights (OPTIONS) carry no token by design and run no tools, so
//    they go straight to the MCP handler, which answers them.

import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { MCP_RESOURCE, auth } from "./auth";
import { ROLE_NAMES, resolveTenant, toAuthInfo } from "./tenant";
import { checkScopes, scopeMode } from "./scopes";
import { ORG_CLAIM } from "./auth-options";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { acceptInvitation } from "./company-admin";
import { recordAudit } from "./audit";
import { safeErrorForLog } from "./errors";

// Module scope: constants and the handler only. Never request data. The factory
// runs per request.
const handler = createMcpHandler(() => createServer());

// Also module scope: the token check is configuration, built once. The callback
// runs per request, only after the token has been verified.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // The scope gate (src/scopes.ts), after the token is verified and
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
    // read now. A fresh random requestId ties this request's log lines together.
    const tenant = await resolveTenant(claims, crypto.randomUUID(), MCP_RESOURCE);
    if (tenant instanceof Response) return tenant; // 401 (no company in the token) or 403 (not a member)
    // requireMcpAuth accepted the token, so the header is "<scheme> <token>".
    const token = request.headers.get("authorization")?.split(" ")[1] ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(tenant, token, claims, MCP_RESOURCE) });
  },
  { resource: MCP_RESOURCE },
);

// Risk R11: which sign-in endpoints are limited per IP, and by which binding.
const AUTH_LIMITED: Readonly<Record<string, "AUTH_LIMIT" | "REGISTER_LIMIT">> = {
  "/api/auth/sign-up/email": "AUTH_LIMIT",
  "/api/auth/sign-in/email": "AUTH_LIMIT",
  "/api/auth/oauth2/register": "REGISTER_LIMIT",
  "/accept-invitation": "AUTH_LIMIT",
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

const answer = (status: number, body: Record<string, string>) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/**
 * POST /accept-invitation { secret }: the signed-in person joins the company.
 * Only our own page may send it (the Origin check), the secret travels only in
 * the body, and the log and audit row hold the invitation's ID and role only.
 */
async function handleAcceptInvitation(request: Request): Promise<Response> {
  if (request.headers.get("origin") !== new URL(env.BETTER_AUTH_URL).origin) return answer(403, { message: "Open the invitation link and try again." });
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return answer(401, { message: "Sign in first." });
  const body = (await request.json().catch(() => null)) as { secret?: unknown } | null;
  // The secret is 32 bytes in base64url: always 43 characters.
  const secret = typeof body?.secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(body.secret) ? body.secret : null;
  let joined;
  try {
    joined = secret && (await acceptInvitation(session.user, secret));
  } catch (error) {
    console.error(JSON.stringify({ event: "storage_error", tool: "accept_invitation", userId: session.user.id, ...safeErrorForLog(error) }));
    return answer(503, { message: "The invitation couldn't be used just now. Nothing was changed. Try again in a minute." });
  }
  if (!joined) {
    return answer(403, { message: "This invitation can't be used with this account. It may have expired, been used or been replaced, or be for another email. Ask your manager for a new link." });
  }
  const { invitationId, orgId, role, company } = joined;
  console.log(JSON.stringify({ event: "invitation_accepted", orgId, userId: session.user.id, invitationId, role: ROLE_NAMES[role] }));
  recordAudit({ orgId, userId: session.user.id, action: "accept_invitation", outcome: "ok", subject: `${invitationId}:${ROLE_NAMES[role]}` });
  return answer(200, { company, role: ROLE_NAMES[role] });
}

// Annotated, not `satisfies`: cloudflare.config.ts imports this module to type
// Env, so Env can't also be inferred from this object (a circular type).
const worker: ExportedHandler<Env> = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("learn-mcp-step-21: the MCP endpoint is at /mcp\n", {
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

    if (request.method === "POST" && url.pathname === "/accept-invitation") {
      return (await authRateLimit(request, url, env)) ?? handleAcceptInvitation(request);
    }

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") return handler(request, env, ctx);
      return protectedMcp(request);
    }

    return new Response("Not found. The MCP endpoint is at /mcp\n", { status: 404 });
  },

};
export default worker;
