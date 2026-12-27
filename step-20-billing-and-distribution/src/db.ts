// The Worker's ONLY door to Neon Postgres, the business database (D1 stays for
// sign-in data only).
//
// Plan (why it looks like this):
// 1. Through Hyperdrive. The Worker gets its connection string from the router
//    (src/router.ts: the shared HYPERDRIVE binding, or a dedicated company's own) and holds no Neon
//    password itself. Deployed, Hyperdrive keeps a few connections to Neon
//    open near the database and lends one per transaction, so a call skips the
//    slow new-connection handshake. Locally, the binding points straight at
//    the dev branch (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
//    in .dev.vars), with no pool and no cache.
// 2. As the connector role, stockroom_app (migration 0006): it can read the
//    business tables and add orders, nothing else, and it can't skip row-level
//    security. Never as the owner, which can.
// 3. One transaction per tool call, with the company set INSIDE it:
//      set_config('app.tenant_id', $1, true)
//    `true` means "for this transaction only". Hyperdrive (and Neon's pooler)
//    hand the same connection to the next request, which may be another
//    company's; a session-wide setting would follow the connection there.
//    The company comes only from the verified token, as a $1 parameter.
// 4. "read" transactions are READ ONLY, so even a bug in our own SQL can't
//    change data in a read tool: Postgres refuses the write.
// 5. statement_timeout, also per transaction: one slow query can't hold the
//    call open.
// 6. One client per call, closed in `finally`. A Worker keeps nothing between
//    requests (book lesson 17.4); the pooling is Hyperdrive's job.
// 7. Errors never include the connection string. Callers get a short message
//    they can show the model; the full error stays in the Worker logs.

import { env } from "cloudflare:workers";
import { Client } from "pg";
import { databaseUrlFor } from "./router";
import type { HasTenant, TenantContext } from "./tenant";
import { span } from "./observe";

// Run one fixed, parameterized query. Parameters go in `params` ($1, $2, ...),
// never pasted into the SQL text, so a value can never become SQL.
export type Query = <Row extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;

export type Mode = "read" | "write";

export class DatabaseError extends Error {}
// Step 17: no connection after the retries (Neon asleep, or the network), told
// apart from other database failures so the logs and traces can say which.
export class DatabaseUnreachableError extends DatabaseError {}

// Through Hyperdrive (deployed), the Worker connects to Hyperdrive's pool next
// to it, which answers fast: 5 s is plenty. Locally (wrangler dev and the
// tests) there is no Hyperdrive, so each request opens its own connection
// straight to Neon over the internet, and a branch waking from scale-to-zero
// can take several seconds or drop the first try (steps 08 to 10 measured
// this). So a local connection gets 12 s.
// How we tell: CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE is set
// only when running locally (from .dev.vars, or vitest.config.ts) and is never
// a deployed secret. The connection's host can't tell: locally the binding
// also has a <id>.hyperdrive.local host (a local proxy to Neon), as a test
// printed in step 10. Deployed, the variable is absent, so 5 s, as before.
const HYPERDRIVE_CONNECT_TIMEOUT_MS = 5_000;
const LOCAL_CONNECT_TIMEOUT_MS = 12_000;
const runningLocally = () => Boolean((env as { CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE?: string }).CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE);
const STATEMENT_TIMEOUT = "5s";
// Three connect attempts: now, after 0.25 s, after 1 s more. Through Hyperdrive
// they should rarely be needed; locally (straight to Neon) a sleeping branch can
// drop the first connection while it wakes up.
const CONNECT_RETRY_PAUSES_MS = [0, 250, 1_000];

// orgId is only for the log lines, so a connection problem can be traced to the
// company whose call hit it.
async function connect(databaseUrl: string, orgId: string): Promise<{ client: Client; close: () => Promise<void> }> {
  // pg's docs: always handle the client's "error" event, or a socket problem
  // becomes an unhandled rejection. Closing the socket ourselves also reports
  // "This socket has been closed" here; that one is expected.
  let closing = false;
  const timeoutMs = runningLocally() ? LOCAL_CONNECT_TIMEOUT_MS : HYPERDRIVE_CONNECT_TIMEOUT_MS;
  // attempt (1-3) and ms (time spent on this attempt) go into the log line, so
  // repeated drops can be told apart: first connect after a quiet spell, or retries too.
  const open = async (attempt: number) => {
    const started = Date.now();
    const c = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: timeoutMs });
    c.on("error", (error) => {
      if (!closing) console.error(JSON.stringify({ event: "neon_client_error", orgId, message: error.message.slice(0, 300) }));
    });
    try {
      await c.connect();
      return c;
    } catch (error) {
      console.error(JSON.stringify({ event: "neon_connect_failed", orgId, attempt, ms: Date.now() - started, timeoutMs, message: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
      await c.end().catch(() => {});
      return null;
    }
  };
  // Retries, for connecting only: nothing has run yet, so trying again is safe.
  // A failed QUERY is never retried here.
  for (const [index, pauseMs] of CONNECT_RETRY_PAUSES_MS.entries()) {
    if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const client = await open(index + 1);
    if (client) {
      return {
        client,
        close: async () => {
          closing = true;
          await client.end().catch(() => {});
        },
      };
    }
  }
  throw new DatabaseUnreachableError("Could not reach the business database. Try again in a moment.");
}

/**
 * THE door for tools: one transaction for the request's tenant context (from
 * the verified token, resolved once per request by src/tenant.ts), never from
 * tool input. A tool can't pass a company, so it can't pass the wrong one. The
 * work gets the query function and the same company and user, so its own
 * `org_id = $1` filters use the very company the transaction was set to.
 * The ROUTER picks the database from the context's route (shared Hyperdrive,
 * or the company's own); the tool never sees which one it got.
 */
export function forTenant<T>(
  tenant: TenantContext,
  mode: Mode,
  work: (query: Query, tenant: HasTenant) => Promise<T>,
): Promise<T> {
  const who: HasTenant = { orgId: tenant.orgId, userId: tenant.userId };
  // databaseUrlFor throws (no fallback) if a dedicated company's binding is missing.
  // Step 17: one span per tenant transaction, with its tier (IDs and counts only).
  return span("db.transaction", { orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId, tier: tenant.tier, mode }, () =>
    Promise.resolve()
      .then(() => databaseUrlFor(tenant))
      .then((url) => inTenantTransaction(url, who.orgId, mode, (query) => work(query, who))));
}

/**
 * Step 20: which company started a Stripe Checkout session, or null. The one read
 * with no company set, because a webhook has no signed-in user to take it from.
 * It can only call company_for_checkout_session (migration 0020), which returns
 * that one company ID. The caller then uses inTenantTransaction with it.
 */
export async function companyForCheckoutSession(databaseUrl: string | undefined, sessionId: string): Promise<string | null> {
  if (!databaseUrl) throw new DatabaseError("The business database is not configured.");
  const { client, close } = await connect(databaseUrl, "stripe-webhook");
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SELECT set_config('statement_timeout', $1, true)", [STATEMENT_TIMEOUT]);
    await client.query("SET LOCAL ROLE stockroom_billing");
    const { rows } = await client.query<{ org_id: string | null }>("SELECT public.company_for_checkout_session($1) AS org_id", [sessionId]);
    await client.query("COMMIT");
    return rows[0]?.org_id ?? null;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await close();
  }
}

/**
 * The mechanism under forTenant: runs `work` in ONE transaction for ONE
 * company. Tools never call it directly (they have no company to pass); the
 * tests and the data matrix do, to act as a chosen company.
 */
export async function inTenantTransaction<T>(
  databaseUrl: string | undefined,
  orgId: string,
  mode: Mode,
  work: (query: Query) => Promise<T>,
): Promise<T> {
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new DatabaseError("The business database is not configured (the HYPERDRIVE binding has no connection string).");
  }
  // An empty company would match no rows anyway (fail closed), but it can only
  // mean a bug upstream, so stop before touching the database.
  if (!orgId) throw new DatabaseError("No company is set for this request.");

  // Step 17: connecting is its own span, so a trace shows a slow or asleep
  // Neon (time to connect) apart from slow queries (time inside).
  const { client, close } = await span("db.connect", { orgId }, () => connect(databaseUrl, orgId));
  try {
    await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
    // Both settings end with this transaction (the third argument, true).
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
      [orgId, STATEMENT_TIMEOUT],
    );
    let queries = 0;
    let rows = 0;
    const query: Query = async (sql, params = []) => {
      queries += 1;
      const found = (await client.query(sql, params)).rows;
      rows += found.length;
      return found;
    };
    const result = await span("db.work", { orgId, mode }, () => work(query), () => ({ queries, rows }));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await close();
  }
}
