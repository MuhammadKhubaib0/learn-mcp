// The Worker's connection to Neon Postgres, the business database (D1 stays for
// sign-in data only).
//
// Plan (why it looks like this):
// 1. Driver: node-postgres ("pg"), the driver Cloudflare recommends for Postgres
//    from Workers. In step 06, Hyperdrive only swaps the connection string, so
//    this code stays the same.
// 2. One client per call, closed in `finally`. A Worker keeps nothing between
//    requests (book lesson 17.4), so there is no pool to share; Neon's pooled
//    connection string (the "-pooler" host) does the pooling on Neon's side.
// 3. Every call runs inside BEGIN READ ONLY. Step 05's tools only read, so even
//    a bug in our own SQL can't change data: Postgres refuses the write.
// 4. SET LOCAL statement_timeout: one slow query can't hold the call open. It is
//    LOCAL (this transaction only), which Neon's pooler supports; a plain SET
//    would leak into whoever gets the pooled connection next.
// 5. Errors never include the connection string. Callers get a short message
//    they can show the model; the full error stays in the Worker logs.

import { Client } from "pg";

// Run one fixed, parameterized query. Parameters go in `params` ($1, $2, ...),
// never pasted into the SQL text, so a value can never become SQL.
export type ReadQuery = <Row extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>;

export class DatabaseError extends Error {}

const CONNECT_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT = "5s";
// Three connect attempts: now, after 0.25 s, after 1 s more.
const CONNECT_RETRY_PAUSES_MS = [0, 250, 1_000];

export async function withReadOnlyDb<T>(
  databaseUrl: string | undefined,
  work: (query: ReadQuery) => Promise<T>,
): Promise<T> {
  if (!databaseUrl || !/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new DatabaseError("The business database is not configured (DATABASE_URL is missing).");
  }

  // pg's docs: always handle the client's "error" event, or a socket problem
  // becomes an unhandled rejection. On Workers, closing the socket ourselves
  // also reports "This socket has been closed" here; that one is expected.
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
  // Retries, for connecting only: Neon suspends an idle branch, and while it
  // wakes up a new connection can be dropped ("Connection terminated
  // unexpectedly"; measured: 0 of 40 when warm, but repeated drops right after
  // idle). Nothing has run yet, so trying again is safe; the pauses give the
  // compute time to wake. A failed QUERY is never retried here.
  let client: Client | null = null;
  for (const pauseMs of CONNECT_RETRY_PAUSES_MS) {
    if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    client = await open();
    if (client) break;
  }
  if (!client) throw new DatabaseError("Could not reach the business database. Try again in a moment.");

  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
    const query: ReadQuery = async (sql, params = []) => (await client.query(sql, params)).rows;
    const result = await work(query);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}
