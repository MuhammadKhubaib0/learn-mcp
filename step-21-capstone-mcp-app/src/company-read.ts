// Reads of company data that aren't tool calls: resources and the company's notes
// skill. What withTenant does for a tool, in the parts that a read needs: the
// caller from the verified token, the same limit per person, one read-only
// transaction for the caller's company, and one log line with IDs only.

import { env } from "cloudflare:workers";
import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { type Query, forTenant } from "./db";
import { safeErrorForLog } from "./errors";
import { currentTraceId, errorTypeOf } from "./observe";
import { type HasTenant, tenantKey, tenantOf } from "./tenant";

/** Only the asking client may keep an answer, and it asks again each time. */
export const PRIVATE = { ttlMs: 0, cacheScope: "private" } as const;

/** `what` is a fixed name of ours for the log, never the address the client sent. */
export async function companyRead<T>(ctx: ServerContext, what: string, work: (query: Query, tenant: HasTenant) => Promise<T>): Promise<T> {
  const tenant = tenantOf(ctx);
  const started = Date.now();
  const line = (outcome: string, errorType: string | null) => console.log(JSON.stringify({
    event: "company_read", what, orgId: tenant.orgId, userId: tenant.userId, clientId: tenant.clientId, requestId: tenant.requestId, outcome, errorType, traceId: currentTraceId() ?? null, ms: Date.now() - started,
  }));
  const { success } = await env.USER_LIMIT.limit({ key: tenantKey(tenant, "user", tenant.userId) });
  if (!success) {
    line("limited", "rate_limited");
    throw new ProtocolError(ProtocolErrorCode.InternalError, "Rate limit: you've made too many requests in the last minute. Try again in 60 seconds.");
  }
  try {
    const value = await forTenant(tenant, "read", work);
    line("ok", null);
    return value;
  } catch (error) {
    const errorType = errorTypeOf(error);
    console.error(JSON.stringify({ event: "database_error", what, orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId, errorType, ...safeErrorForLog(error) }));
    line("error", errorType);
    // Never the raw database error.
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The inventory database couldn't answer just now. Try again in a minute.");
  }
}
