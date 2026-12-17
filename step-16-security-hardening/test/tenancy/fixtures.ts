// The two companies the cross-tenant suite plays with (README prompt 7):
//
//   Company A ("Alpha"): SHARED tier. No catalog row, so the router sends it to
//     the shared dev branch (HYPERDRIVE). Its data is a copy of the demo company.
//   Company B ("Bravo"): DEDICATED tier. Its catalog row names
//     HYPERDRIVE_ENTERPRISE, so its data lives ONLY in the enterprise project's
//     dev branch. Every name in it says "Bravo Only", and its IDs (C9001,
//     P9001, SO-9001) don't exist in A, so a leak can't hide behind a shared ID.
//
// A test "acts as A" with A's token and tries to reach B. If "Bravo Only", B's
// IDs or B's people ever appear in A's answer, that is a leak.
//
// Set-up and clean-up use the OWNER strings (never the Worker), setting the
// company per transaction exactly as the Worker does.

import { env } from "cloudflare:workers";
import pg from "pg";
import { COMPANY_TABLES, copyDemoInto, deleteCompany } from "../owner-db";
import { type Connected, signUpAndConnect } from "../oauth";

const isPg = (s: string | undefined) => /^postgres(ql)?:\/\//.test(s ?? "");
/** Both databases are set up locally (.dev.vars). Without them the suite skips. */
export const bothLive =
  isPg(env.MIGRATION_DATABASE_URL) &&
  isPg(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) &&
  isPg(env.ENTERPRISE_MIGRATION_DATABASE_URL) &&
  isPg(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE);

/** Words, IDs and keys that exist ONLY in company B. None may reach A. */
export const BRAVO = {
  marker: "Bravo Only",
  customer: "Bravo Only Traders",
  customerId: "C9001",
  product: "Bravo Only Saffron",
  productId: "P9001",
  orderIds: ["SO-9001", "SO-9002"],
  idempotencyKey: "bravo-secret-key-0001",
};

/** One owner transaction on a chosen database, acting for one company. */
export async function asOwnerOn<T>(url: string, orgId: string, work: (c: pg.Client) => Promise<T>): Promise<T> {
  // A 15 s connect limit: long enough for a slow connect to Neon from here,
  // short enough that a stalled one fails with its message, not a bare test timeout.
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  // Log real socket errors. Closing the client ourselves also reports "This socket
  // has been closed"; that one is expected, so it is skipped (as in src/db.ts).
  let closing = false;
  c.on("error", (error) => !closing && console.error(JSON.stringify({ event: "owner_client_error", helper: "asOwnerOn", orgId, message: error.message.slice(0, 300) })));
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

const shared = () => env.MIGRATION_DATABASE_URL;
const enterprise = () => env.ENTERPRISE_MIGRATION_DATABASE_URL;

async function seedBravoDedicated(orgId: string): Promise<void> {
  await asOwnerOn(enterprise(), orgId, async (c) => {
    await c.query("insert into categories (org_id, category_id, name) values ($1, 'CAT90', 'Bravo Only Spices')", [orgId]);
    await c.query("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, 'buyer@bravo.example', 'Quetta')", [orgId, BRAVO.customerId, BRAVO.customer]);
    await c.query("insert into products (org_id, product_id, name, category_id, list_price_cents) values ($1, $2, $3, 'CAT90', 900000)", [orgId, BRAVO.productId, BRAVO.product]);
    await c.query("insert into orders (org_id, order_id, customer_id, order_date, idempotency_key) values ($1, 'SO-9001', $2, '2026-06-01', $3)", [orgId, BRAVO.customerId, BRAVO.idempotencyKey]);
    await c.query("insert into orders (org_id, order_id, customer_id, order_date) values ($1, 'SO-9002', $2, '2026-06-02')", [orgId, BRAVO.customerId]);
    for (const order of BRAVO.orderIds) {
      await c.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents) values ($1, $2, $3, 2, 900000)", [orgId, order, BRAVO.productId]);
    }
    await c.query(
      `insert into staging.flat_sales (org_id, row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       values ($1, 1, 'SO-9001', '2026-06-01', $2, 'buyer@bravo.example', 'Quetta', $3, 'Bravo Only Spices', 9000, 2)`,
      [orgId, BRAVO.customer, BRAVO.product],
    );
  });
}

export const setCatalog = (orgId: string, binding: string | null) =>
  asOwnerOn(shared(), orgId, (c) => binding
    ? c.query(
      `insert into tenants (org_id, tier, database_binding, reason) values ($1, 'dedicated', $2, 'cross-tenant suite')
       on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding`,
      [orgId, binding])
    : c.query("delete from tenants where org_id = $1", [orgId]));

export interface Companies {
  a: Connected; // shared-tier admin
  b: Connected; // dedicated-tier admin
}

/** Makes both companies, with their data in the right databases. */
export async function makeCompanies(): Promise<Companies> {
  const a = await signUpAndConnect("Alpha Admin");
  const b = await signUpAndConnect("Bravo Admin");
  await copyDemoInto(a.orgId); // A: shared database
  await seedBravoDedicated(b.orgId); // B: the enterprise database only
  await setCatalog(b.orgId, "HYPERDRIVE_ENTERPRISE");
  return { a, b };
}

/** Removes everything both companies left, in both databases. */
export async function cleanUp({ a, b }: Companies): Promise<void> {
  await setCatalog(b.orgId, null);
  await deleteCompany(a.orgId);
  for (const [url, org] of [[shared(), a.orgId], [enterprise(), b.orgId], [shared(), b.orgId], [enterprise(), a.orgId]] as const) {
    await asOwnerOn(url, org, async (c) => {
      await c.query("delete from event_outbox where org_id = $1", [org]); // step 15
      // Step 16. The owner role (neondb_owner) has BYPASSRLS on Neon, so this removes recent rows too.
      await c.query("delete from audit_log where org_id = $1", [org]);
      await c.query("delete from sales_reports where org_id = $1", [org]); // step 13
      // Step 12: an import's row results first, then the import.
      await c.query("delete from import_rows where org_id = $1", [org]);
      await c.query("delete from imports where org_id = $1", [org]);
      await c.query("delete from company_settings where org_id = $1", [org]);
      await c.query("delete from company_playbooks where org_id = $1", [org]);
      await c.query("delete from policy_documents where org_id = $1", [org]); // passages go with them
      for (const [table] of [...COMPANY_TABLES].reverse()) await c.query(`delete from ${table} where org_id = $1`, [org]);
    });
  }
}
