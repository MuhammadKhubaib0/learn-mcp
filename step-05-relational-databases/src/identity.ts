// WHO is calling: turn a verified access token into the identity tools use.
//
// Plan (why it works this way):
// 1. By the time this runs, requireMcpAuth (src/index.ts) has already checked
//    the token: its signature, issuer, expiry and audience (it was minted for
//    OUR /mcp). So its claims can be trusted; nothing from the request body can.
// 2. The user is the token's `sub`. The company is the ORG_CLAIM the auth server
//    wrote into the token when the person connected (auth-options.ts). Neither
//    ever comes from a tool argument, so the model can't ask for someone else.
// 3. The role is NOT in the token. A token lives for an hour, and an admin can
//    remove or demote someone at any moment, so the role is read from the
//    membership table on EVERY request. Removed from the company means a 403
//    right away, even with an unexpired token.
// 4. The result travels to tool handlers through the MCP SDK's standard
//    per-request `authInfo` (ctx.http.authInfo), never through module-level
//    variables, which would leak one user's identity into another's request.

import { env } from "cloudflare:workers";
import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { ORG_CLAIM } from "./auth-options";

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export interface Identity {
  userId: string;
  orgId: string; // the company chosen when the person connected
  role: Role; // looked up fresh for this request
  clientId: string; // the app calling on their behalf (Claude, ChatGPT, ...)
}

// A JSON-RPC error inside an HTTP 403: the token is fine, but this person may
// no longer act in this company. (A 401 would make the client sign in again,
// which wouldn't help.)
function forbidden(message: string): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status: 403 },
  );
}

// Returns the identity, or a ready-made 403 response to send back instead.
export async function identityFromClaims(claims: JWTPayload): Promise<Identity | Response> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  // Tokens may name the app as client_id or azp, depending on the server.
  const clientId = claims.client_id ?? claims.azp;
  if (typeof userId !== "string" || typeof orgId !== "string" || typeof clientId !== "string") {
    // Signed by us but missing a piece: never guess. Reconnecting gets a fresh token.
    return forbidden("This access token doesn't say which user and company it is for. Reconnect the app to sign in again.");
  }

  // The current role, from the source of truth. Better Auth's table and column
  // names are the ones in migrations/0001_better_auth.sql.
  const row = await env.DB
    .prepare("select role from member where userId = ? and organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return forbidden("You're no longer a member of this company, so this app can't act for you there. Ask a company admin, or reconnect with another company.");
  }
  // Only the two roles this server knows. Anything else gets no access, rather
  // than being treated as one of them by accident.
  const role = ROLES.find((known) => known === row.role);
  if (!role) return forbidden(`Your role "${row.role}" isn't one this server supports.`);

  return { userId, orgId, role, clientId };
}

// Packs the identity into the SDK's AuthInfo for this one request.
export function toAuthInfo(identity: Identity, token: string, claims: JWTPayload, resource: string): AuthInfo {
  return {
    token,
    clientId: identity.clientId,
    scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
    ...(typeof claims.exp === "number" && { expiresAt: claims.exp }),
    resource: new URL(resource),
    extra: { identity },
  };
}

// For tool, resource and prompt handlers: who is calling this request.
// It throws only if /mcp was reached without the auth wrapper, which is a bug
// in our code, never something a user or the model can cause.
export function identityOf(ctx: ServerContext): Identity {
  const identity = ctx.http?.authInfo?.extra?.identity as Identity | undefined;
  if (!identity) throw new Error("No verified identity on this request: /mcp must be served through requireMcpAuth.");
  return identity;
}

// The names behind the IDs, for whoami. Read from D1 for the verified IDs only.
export async function identityNames(identity: Identity): Promise<{ name: string; email: string; company: string }> {
  const row = await env.DB
    .prepare(
      `select u.name as name, u.email as email, o.name as company
         from user u, organization o
        where u.id = ? and o.id = ?`,
    )
    .bind(identity.userId, identity.orgId)
    .first<{ name: string; email: string; company: string }>();
  return row ?? { name: "(unknown)", email: "(unknown)", company: "(unknown)" };
}
