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
// 4. The context rides to handlers through the SDK's per-request `authInfo`
//    (ctx.http.authInfo), never through module-level variables, which would
//    leak one caller's company into another's request.
// 5. Every key the server builds for a company (the per-person rate limit) starts
//    with org:<orgId>, built ONLY by tenantKey below.

import { env } from "cloudflare:workers";
import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { ORG_CLAIM } from "./auth-options";

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

/** What people call the two roles, in every text and tool input (NOTES.md). */
export const ROLE_NAMES = { admin: "manager", member: "staff" } as const satisfies Record<Role, string>;
export type RoleName = (typeof ROLE_NAMES)[Role];
export const roleFromName = (name: RoleName): Role => (name === "manager" ? "admin" : "member");

/** Everything a handler may know about who is calling. Built once per request. */
export interface TenantContext {
  orgId: string; // the company in the verified token
  userId: string; // the token's subject
  role: Role; // read from the membership table for THIS request
  clientId: string; // the app calling for them (Claude, ChatGPT, ...)
  requestId: string; // ties this request's log lines together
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
    return forbidden("You're no longer a member of this company, so this app can't act for you there. Ask a manager, or reconnect with another company.");
  }
  if ("unknownRole" in membership) return forbidden(`Your role "${membership.unknownRole}" isn't one this server supports.`);

  return { orgId, userId, role: membership.role, clientId, requestId };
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

/** The names behind the IDs, for get_started. Read from D1 for the verified IDs only. */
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

/** The company and user, the part of the context that data access needs. */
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
 * A key inside the caller's company: org:<orgId>:<part>:<part>...
 * tenantKey(t, "user", t.userId) -> "org:abc:user:u1". The company always comes
 * from the context, never from a part, so two companies can never share a key.
 * Never write a key string by hand.
 */
export function tenantKey(tenant: HasTenant, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company, for example \"user\".");
  return ["org", checkPart(tenant.orgId, "orgId"), ...parts.map((p) => checkPart(p, "Each key part"))].join(":");
}
