// The Worker's ONLY door to Neon Postgres, the business database (D1 stays for
// sign-in data only).
//
// Plan (why it looks like this):
// 1. Through Hyperdrive. The Worker gets its connection string from the
//    HYPERDRIVE binding (env.HYPERDRIVE.connectionString) and holds no Neon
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
import type { ServerContext } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { identityOf } from "./identity";

// Run one fixed, parameterized query. Parameters go in `params` ($1, $2, ...),
// never pasted into the SQL text, so a value can never become SQL.
export type Query = <Row extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;

export type Mode = "read" | "write";

export class DatabaseError extends Error {}

const CONNECT_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT = "5s";
// Three connect attempts: now, after 0.25 s, after 1 s more. Through Hyperdrive
// they should rarely be needed; locally (straight to Neon) a sleeping branch can
// drop the first connection while it wakes up.
const CONNECT_RETRY_PAUSES_MS = [0, 250, 1_000];

async function connect(databaseUrl: string): Promise<{ client: Client; close: () => Promise<void> }> {
  // pg's docs: always handle the client's "error" event, or a socket problem
  // becomes an unhandled rejection. Closing the socket ourselves also reports
  // "This socket has been closed" here; that one is expected.
  let closing = false;
  const open = async () => {
    const c = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
    c.on("error", (error) => {
      if (!closing) console.error("neon client error", error.message);
    });
    try {
      await c.connect();
      return c;
    } catch (error) {
      console.error("neon connect failed", error instanceof Error ? error.message : error);
      await c.end().catch(() => {});
      return null;
    }
  };
  // Retries, for connecting only: nothing has run yet, so trying again is safe.
  // A failed QUERY is never retried here.
  for (const pauseMs of CONNECT_RETRY_PAUSES_MS) {
    if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const client = await open();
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
  throw new DatabaseError("Could not reach the business database. Try again in a moment.");
}

/** Who the transaction acts for: both from the verified token. */
export interface Tenant {
  orgId: string;
  userId: string;
}

/**
 * THE door for tools: one transaction for the caller's company, taken from the
 * verified token on this request (identityOf(ctx)), never from tool input.
 * A tool can't pass a company, so it can't pass the wrong one. The work gets
 * the query function and the tenant, so its own `org_id = $1` filters use the
 * very same company the transaction was set to.
 */
export function forTenant<T>(
  ctx: ServerContext,
  mode: Mode,
  work: (query: Query, tenant: Tenant) => Promise<T>,
): Promise<T> {
  const me = identityOf(ctx);
  const tenant: Tenant = { orgId: me.orgId, userId: me.userId };
  return inTenantTransaction(env.HYPERDRIVE?.connectionString, tenant.orgId, mode, (query) => work(query, tenant));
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

  const { client, close } = await connect(databaseUrl);
  try {
    await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
    // Both settings end with this transaction (the third argument, true).
    await client.query(
      "SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)",
      [orgId, STATEMENT_TIMEOUT],
    );
    const query: Query = async (sql, params = []) => (await client.query(sql, params)).rows;
    const result = await work(query);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await close();
  }
}
