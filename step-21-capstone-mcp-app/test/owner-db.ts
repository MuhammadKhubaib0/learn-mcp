// The tests' OWNER connection to the dev branch (MIGRATION_DATABASE_URL), for
// setting up old rows, and for checking from outside the server what it really
// stored. Never used by the Worker.
//
// Every helper sets the company per transaction, exactly as forTenant does (book lesson 19.9). Our owner has BYPASSRLS and would see
// everything anyway; the helpers don't lean on that, so they'd still work
// under a role that row-level security applies to.

import { env } from "cloudflare:workers";
import pg from "pg";

export const ownerLive = /^postgres(ql)?:\/\//.test(env.MIGRATION_DATABASE_URL ?? "");

// One owner transaction acting for one company.
export async function asOwner<T>(orgId: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  // A 15 s connect limit: long enough for a slow connect to Neon from here,
  // short enough that a stalled one fails with its message, not a bare test timeout.
  const c = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL, connectionTimeoutMillis: 15_000 });
  // Log real socket errors. Closing the client ourselves also reports "This socket
  // has been closed"; that one is expected, so it is skipped (as in src/db.ts).
  let closing = false;
  c.on("error", (error) => !closing && console.error(JSON.stringify({ event: "owner_client_error", helper: "asOwner", orgId, message: error.message.slice(0, 300) })));
  await c.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(c);
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await c.end().catch(() => {});
  }
}

export async function ownerRows<T extends Record<string, unknown>>(orgId: string, sql: string, params: unknown[] = []): Promise<T[]> {
  return asOwner(orgId, async (c) => (await c.query<T>(sql, params)).rows);
}
