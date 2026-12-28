// The tenant router (src/router.ts) and the tenants catalog (migration 0009).
//
// Why these tests:
// - A shared company must reach the shared database, and a dedicated company
//   its OWN database, through its own binding. A row naming a binding the
//   Worker doesn't have must be refused, never sent to the shared database.
// - The catalog is under forced row-level security too: a company sees only
//   its own row, and the Worker's connector can't change it.
// - End to end (when the enterprise database is set up): a dedicated company's
//   tools answer from its own database, with exactly the same tool code, and
//   none of its rows exist in the shared one.

import { env } from "cloudflare:workers";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { DatabaseError, inTenantTransaction } from "../src/db";
import { SHARED_ROUTE, databaseUrlFor, routeFor } from "../src/router";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool } from "./mcp-client";
import { signUpAndConnect } from "./oauth";
import { COMPANY_TABLES, ownerLive } from "./owner-db";

const isPg = (s: string | undefined) => /^postgres(ql)?:\/\//.test(s ?? "");
const sharedLive = ownerLive && isPg(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE);
const enterpriseLive = sharedLive && isPg(env.ENTERPRISE_MIGRATION_DATABASE_URL) && isPg(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE);

// One owner transaction on a chosen database, acting for one company.
async function asOwnerOn<T>(url: string, orgId: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  c.on("error", () => {});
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
    await c.end().catch(() => {});
  }
}

const setCatalog = (orgId: string, tier: "shared" | "dedicated", binding: string | null) =>
  asOwnerOn(env.MIGRATION_DATABASE_URL, orgId, (c) => c.query(
    `insert into tenants (org_id, tier, database_binding, reason) values ($1, $2, $3, 'router test company')
     on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding`,
    [orgId, tier, binding]));
const clearCatalog = (orgId: string) =>
  asOwnerOn(env.MIGRATION_DATABASE_URL, orgId, (c) => c.query("delete from tenants where org_id = $1", [orgId]));

describe("databaseUrlFor: a route becomes a connection, with no fallback", { retry: LIVE_RETRY }, () => {
  it("sends the shared tier to the shared HYPERDRIVE binding", () => {
    expect(databaseUrlFor(SHARED_ROUTE)).toBe(env.HYPERDRIVE.connectionString);
  });

  it("sends a dedicated company to its own binding, not the shared one", () => {
    const url = databaseUrlFor({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE" });
    expect(url).toBe(env.HYPERDRIVE_ENTERPRISE.connectionString);
  });

  it("refuses a binding the Worker doesn't have, or the shared one named as dedicated", () => {
    expect(() => databaseUrlFor({ tier: "dedicated", database: "HYPERDRIVE_NOT_DEPLOYED" })).toThrow(DatabaseError);
    expect(() => databaseUrlFor({ tier: "dedicated", database: "HYPERDRIVE" })).toThrow(DatabaseError);
    expect(() => databaseUrlFor({ tier: "dedicated", database: "BETTER_AUTH_SECRET" })).toThrow(DatabaseError);
  });
});

// Step 20: a company with no plan row is on Free.
const FREE = { plan: "free", monthlyCalls: 100 };

describe.skipIf(!sharedLive)("the tenants catalog (live, shared dev branch)", { retry: LIVE_RETRY }, () => {
  const A = `rt-a-${crypto.randomUUID().slice(0, 8)}`;
  const B = `rt-b-${crypto.randomUUID().slice(0, 8)}`;
  // 60 s, as in the other live files: two clean-ups on Neon can take longer
  // than Vitest's 10 s default when a connect is slow.
  afterAll(async () => {
    await clearCatalog(A);
    await clearCatalog(B);
  }, 60_000);

  it("puts a company with no row on the shared tier", async () => {
    expect(await routeFor(A)).toEqual({ ...SHARED_ROUTE, ...FREE });
  });

  it("routes a company to the binding its row names", async () => {
    await setCatalog(B, "dedicated", "HYPERDRIVE_ENTERPRISE");
    expect(await routeFor(B)).toEqual({ tier: "dedicated", database: "HYPERDRIVE_ENTERPRISE", ...FREE });
    // Moving back is a row change too.
    await setCatalog(B, "shared", null);
    expect(await routeFor(B)).toEqual({ ...SHARED_ROUTE, ...FREE });
  });

  it("shows each company only its own catalog row, and the connector can't change any", async () => {
    await setCatalog(B, "dedicated", "HYPERDRIVE_ENTERPRISE");
    const url = env.HYPERDRIVE.connectionString;
    // A, as the connector, sees no rows at all: not B's, not anyone's.
    const seen = await inTenantTransaction(url, A, "read", (q) => q<{ n: number }>("select count(*)::int as n from tenants"));
    expect(seen[0]!.n).toBe(0);
    // And can't put itself (or anyone) on a tier: only the operator can.
    await expect(inTenantTransaction(url, A, "write", (q) =>
      q("insert into tenants (org_id, tier, database_binding, reason) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE', 'sneaky upgrade')", [A])))
      .rejects.toThrow(/permission denied/);
  });

  it("refuses rows that break the tier rules", async () => {
    await expect(setCatalog(A, "dedicated", null)).rejects.toThrow(/tenants_binding_matches_tier/);
    await expect(setCatalog(A, "shared", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow(/tenants_binding_matches_tier/);
    await expect(setCatalog(A, "dedicated", "postgres://user:pw@host/db")).rejects.toThrow(/check constraint/);
  });
});

describe.skipIf(!enterpriseLive)("a dedicated company end to end (live, both databases)", { retry: LIVE_RETRY }, () => {
  let org = "";
  afterAll(async () => {
    if (!org) return;
    await clearCatalog(org);
    // Children first, in the enterprise database only (the company has nothing in the shared one).
    await asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, org, async (c) => {
      for (const [table] of [...COMPANY_TABLES].reverse()) await c.query(`delete from ${table} where org_id = $1`, [org]);
    });
  }, 60_000);

  it("answers from its own database with the same tools, and leaves nothing in the shared one", async () => {
    const me = await signUpAndConnect("Enterprise Buyer");
    org = me.orgId;
    // Its data lives ONLY in the enterprise database: the demo copied in there.
    await asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, org, async (c) => {
      for (const [table, cols] of COMPANY_TABLES) {
        await c.query("select set_config('app.tenant_id', 'demo-company', true)");
        const { rows: [src] } = await c.query<{ rows: unknown }>(`select coalesce(json_agg(t), '[]') as rows from ${table} t where org_id = 'demo-company'`);
        await c.query("select set_config('app.tenant_id', $1, true)", [org]);
        await c.query(`insert into ${table} (org_id, ${cols}) select $1, ${cols} from json_populate_recordset(null::${table}, $2::json)`, [org, JSON.stringify(src?.rows ?? [])]);
      }
    });

    // Before the catalog says so, it is a shared company with no data.
    const before = await asUser(me.accessToken, () => callTool("list_orders", { limit: 5 }));
    expect(before.content[0]!.text).toMatch(/no sales data yet/);

    await setCatalog(org, "dedicated", "HYPERDRIVE_ENTERPRISE");
    const who = await asUser(me.accessToken, () => callTool("whoami"));
    expect(who.structuredContent).toMatchObject({ orgId: org, tier: "dedicated" });

    const page = await asUser(me.accessToken, () => callTool("list_orders", { limit: 5 }));
    expect(page.isError).toBeFalsy();
    expect(page.structuredContent).toMatchObject({ page: { returned: 5, total_matching: 141 } });

    // A write goes to its own database too.
    const made = await asUser(me.accessToken, () => callTool("create_order", { customer_id: "C001", items: [{ product_id: "P001", quantity: 1 }] }));
    expect(made.structuredContent).toMatchObject({ order: { order_id: "SO-0142" } });

    // And the shared database never saw any of it.
    const shared = await asOwnerOn(env.MIGRATION_DATABASE_URL, org, (c) =>
      c.query<{ n: number }>("select (select count(*) from orders where org_id = $1) + (select count(*) from customers where org_id = $1) as n", [org]));
    expect(Number(shared.rows[0]!.n)).toBe(0);
  }, 120_000);
});
