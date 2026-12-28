// THE tenant module: who a request acts for, worked out ONCE per request, and
// the helpers that make everything the server stores or sends carry it.
//
// Plan (why it works this way):
// 1. The company comes only from the verified token. requireMcpAuth
//    (src/index.ts) has already checked the token's signature, issuer, expiry
//    and audience, so its claims can be trusted. The user is `sub`. The company
//    is ORG_CLAIM, written into the token when the person connected and picked
//    a company (auth-options.ts). A token speaks for that one company for its
//    whole life: to work in another company, the person reconnects (book
//    lesson 18.10). Nothing in a tool call, header or URL can change it.
// 2. A token with no user or no company claim is refused with 401: it can't
//    say whom it is for, so the client must sign in again (field guide F9,
//    item 4). It is never guessed or defaulted.
// 3. Membership and role are read from the membership table on EVERY request,
//    never from the token. A token lives for an hour, and an admin can remove
//    or demote someone at any moment. A removed person gets 403 on their very
//    next call; a demoted admin is a member on their very next call.
//    Membership decides WHICH company's data a call may touch; the role
//    decides WHAT the call may do there.
// 4. The tier (shared or dedicated database) and the binding that reaches it
//    are part of the context, read from the tenants catalog by the router
//    (src/router.ts) once per request. Only the data layer (forTenant) uses
//    them; tool code never branches on them (TENANCY.md). If the catalog can't
//    be read, the request is refused (503), never routed by guess.
// 5. The context rides to handlers through the SDK's per-request `authInfo`
//    (ctx.http.authInfo), never through module-level variables, which would
//    leak one caller's company into another's request.
// 6. Every name the server builds for a company (KV keys, Durable Object
//    names) starts with org:<orgId>, built ONLY by the helpers below, and every
//    piece of background work carries a TenantEnvelope that its handler checks
//    again before acting (reloadTenant).

import { env } from "cloudflare:workers";
import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { ORG_CLAIM } from "./auth-options";
import type { PlanId } from "./billing-rules";
import { DatabaseError } from "./db";
import { routeFor } from "./router";

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export const TIERS = ["shared", "dedicated"] as const;
export type Tier = (typeof TIERS)[number];

/** Everything a handler may know about who is calling. Built once per request. */
export interface TenantContext {
  orgId: string; // the company in the verified token
  userId: string; // the token's subject
  role: Role; // read from the membership table for THIS request
  tier: Tier; // which kind of database the company's data lives in
  database: string; // the Worker binding that reaches it (HYPERDRIVE, or the company's own)
  plan: PlanId; // step 20: the plan in force for THIS request, read from our database
  monthlyCalls: number; // that plan's tool calls a month, for the whole company
  clientId: string; // the app calling for them (Claude, ChatGPT, ...)
  requestId: string; // ties this request's log lines and background work together
}

// --- Refusals -----------------------------------------------------------------

const jsonRpcError = (message: string) => ({ jsonrpc: "2.0", id: null, error: { code: -32001, message } });

// 401: the token can't say whom it is for, so signing in again is the fix. The
// WWW-Authenticate header points the client at our sign-in, exactly as
// requireMcpAuth's own 401 does.
function unauthorized(message: string, resource: string): Response {
  const metadata = `${new URL(resource).origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
  return Response.json(jsonRpcError(message), {
    status: 401,
    headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` },
  });
}

// 403: the token is fine, but this person may not act in this company (any
// more). Signing in again wouldn't help, so this is not a 401.
function forbidden(message: string): Response {
  return Response.json(jsonRpcError(message), { status: 403 });
}

// --- Resolving the context ----------------------------------------------------

// 503: we couldn't read where the company's data lives. Retrying later is the
// fix; guessing a database would be the bug.
function unavailable(message: string): Response {
  return Response.json(jsonRpcError(message), { status: 503, headers: { "Retry-After": "30" } });
}

// Membership and role from the source of truth (Better Auth's member table, as
// named in migrations/0001_better_auth.sql). null means "not a member".
async function currentRole(userId: string, orgId: string): Promise<{ role: Role } | { unknownRole: string } | null> {
  const row = await env.DB
    .prepare("select role from member where userId = ? and organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Only the two roles this server knows. Anything else gets no access, rather
  // than being treated as one of them by accident.
  const role = ROLES.find((known) => known === row.role);
  return role ? { role } : { unknownRole: row.role };
}

/**
 * Turns verified claims into this request's TenantContext, or a ready-made
 * 401/403 response to send back instead. Called once per request, in
 * src/index.ts, before any tool runs.
 */
export async function resolveTenant(claims: JWTPayload, requestId: string, resource: string): Promise<TenantContext | Response> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  // Tokens may name the app as client_id or azp, depending on the server.
  const clientId = claims.client_id ?? claims.azp;
  if (typeof userId !== "string" || !userId || typeof orgId !== "string" || !orgId || typeof clientId !== "string") {
    return unauthorized("This access token doesn't say which user and company it is for. Reconnect the app to sign in again.", resource);
  }

  const membership = await currentRole(userId, orgId);
  if (!membership) {
    return forbidden("You're no longer a member of this company, so this app can't act for you there. Ask a company admin, or reconnect with another company.");
  }
  if ("unknownRole" in membership) return forbidden(`Your role "${membership.unknownRole}" isn't one this server supports.`);

  let route;
  try {
    route = await routeFor(orgId);
  } catch (error) {
    console.error(JSON.stringify({ event: "route_error", orgId, userId, requestId, message: error instanceof DatabaseError ? error.message : "catalog lookup failed" }));
    return unavailable("The sales database can't be reached just now, so nothing was run. Try again in a minute.");
  }
  return { orgId, userId, role: membership.role, ...route, clientId, requestId };
}

/** Packs the context into the SDK's AuthInfo for this one request. */
export function toAuthInfo(tenant: TenantContext, token: string, claims: JWTPayload, resource: string): AuthInfo {
  return {
    token,
    clientId: tenant.clientId,
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    ...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
    resource: new URL(resource),
    extra: { tenant },
  };
}

/**
 * For tool, resource and prompt handlers: who this request acts for. It throws
 * only if /mcp was reached without the auth wrapper, which is a bug in our
 * code, never something a user or the model can cause.
 */
export function tenantOf(ctx: ServerContext): TenantContext {
  const tenant = ctx.http?.authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant) throw new Error("No tenant context on this request: /mcp must be served through requireMcpAuth.");
  return tenant;
}

/** The names behind the IDs, for whoami. Read from D1 for the verified IDs only. */
export async function tenantNames(tenant: Pick<TenantContext, "orgId" | "userId">): Promise<{ name: string; email: string; company: string }> {
  const row = await env.DB
    .prepare(
      `select u.name as name, u.email as email, o.name as company
         from user u, organization o
        where u.id = ? and o.id = ?`,
    )
    .bind(tenant.userId, tenant.orgId)
    .first<{ name: string; email: string; company: string }>();
  return row ?? { name: "(unknown)", email: "(unknown)", company: "(unknown)" };
}

// --- Tenant-scoped names ------------------------------------------------------

/** Anything that carries the company and user: a TenantContext or an envelope. */
export type HasTenant = Pick<TenantContext, "orgId" | "userId">;

// A part of a name may not contain ":" (the separator) or be empty. Otherwise
// a crafted part such as "x:org:other" could build a key that LOOKS like
// another company's. IDs from Better Auth are letters, digits, - and _.
const NAME_PART = /^[A-Za-z0-9_.-]{1,128}$/;

function checkPart(part: string, what: string): string {
  if (!NAME_PART.test(part)) {
    throw new Error(`${what} must be 1 to 128 letters, digits, ".", "_" or "-" (got ${JSON.stringify(part).slice(0, 40)}).`);
  }
  return part;
}

/**
 * A Workers KV key inside the caller's company: org:<orgId>:<part>:<part>...
 * tenantKey(t, "settings") -> "org:abc:settings". The company always comes
 * from the context, never from a part, so two companies can never share an
 * entry. Build EVERY KV key with this; never write a key string by hand.
 */
export function tenantKey(tenant: HasTenant, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company, for example \"settings\".");
  return ["org", checkPart(tenant.orgId, "orgId"), ...parts.map((p) => checkPart(p, "Each key part"))].join(":");
}

/**
 * A Durable Object name: per person in a company (the default), or one object
 * for the whole company. tenantObjectName(t) -> "org:abc:user:u1";
 * tenantObjectName(t, "company") -> "org:abc". Same company and user always
 * give the same object; anyone else always gets a different one.
 */
export function tenantObjectName(tenant: HasTenant, scope: "user" | "company" = "user"): string {
  const company = `org:${checkPart(tenant.orgId, "orgId")}`;
  return scope === "company" ? company : `${company}:user:${checkPart(tenant.userId, "userId")}`;
}

// --- Background work ----------------------------------------------------------

/**
 * What every queue message, Workflow run, task and event carries (steps 12 to
 * 15): who started it and in which company. It is NOT proof of anything when
 * it is handled later: the handler calls reloadTenant first.
 */
export const TenantEnvelopeSchema = z.strictObject({
  orgId: z.string().regex(NAME_PART),
  userId: z.string().regex(NAME_PART),
  requestId: z.string().regex(NAME_PART),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelopeSchema>;

/** The envelope for work started by this request. */
export function envelopeFor(tenant: TenantContext): TenantEnvelope {
  return { orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId };
}

/**
 * For a background handler, right before each consequential action: is the
 * person who started this still a member, and with which role NOW? Returns the
 * current context, or null when they were removed (or the envelope is
 * malformed). Then the handler stops and records why. Never trust the role
 * captured when the work began.
 */
export async function reloadTenant(envelope: unknown, clientId = "background"): Promise<TenantContext | null> {
  const parsed = TenantEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) return null;
  const { orgId, userId, requestId } = parsed.data;
  const membership = await currentRole(userId, orgId);
  if (!membership || "unknownRole" in membership) return null;
  // The route is read now too: the company may have moved tiers since. A
  // database problem throws, so the background job retries later.
  const route = await routeFor(orgId);
  return { orgId, userId, role: membership.role, ...route, clientId, requestId };
}
