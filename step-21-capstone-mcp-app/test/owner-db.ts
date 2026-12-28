// The tests' OWNER connection to the dev branch (MIGRATION_DATABASE_URL), for
// setting up and cleaning up test companies, and for checking from outside the
// server what it really stored. Never used by the Worker.
//
// Every helper sets the company per transaction, exactly as forTenant and the
// seed script do (book lesson 19.9). Our owner has BYPASSRLS and would see
// everything anyway; the helpers don't lean on that, so they'd still work
// under a role that row-level security applies to.

import { env } from "cloudflare:workers";
import pg from "pg";

// Parents first when copying, children first when deleting.
export const COMPANY_TABLES: Array<[table: string, columns: string]> = [
  ["staging.flat_sales", "row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity"],
  ["categories", "category_id, name"],
  ["customers", "customer_id, name, email, city"],
  ["products", "product_id, name, category_id, list_price_cents, description"],
  ["orders", "order_id, customer_id, order_date, created_by, idempotency_key"],
  ["order_items", "order_id, product_id, quantity, unit_price_cents"],
];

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

// Copies the demo company's rows into `orgId`, as scripts/seed.ts does: read as
// the demo company, write as the target, in one transaction.
export async function copyDemoInto(orgId: string): Promise<void> {
  await asOwner(orgId, async (c) => {
    for (const [table, cols] of COMPANY_TABLES) {
      await c.query("select set_config('app.tenant_id', 'demo-company', true)");
      const { rows: [src] } = await c.query<{ rows: unknown }>(`select coalesce(json_agg(t), '[]') as rows from ${table} t where org_id = 'demo-company'`);
      await c.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      await c.query(
        `insert into ${table} (org_id, ${cols}) select $1, ${cols} from json_populate_recordset(null::${table}, $2::json)`,
        [orgId, JSON.stringify(src?.rows ?? [])],
      );
    }
  });
}

// Removes everything a test company has, children first.
export async function deleteCompany(orgId: string): Promise<void> {
  await asOwner(orgId, async (c) => {
    // Step 15: the test company's events and settings (no foreign keys, so any order).
    await c.query("delete from event_outbox where org_id = $1", [orgId]);
    await c.query("delete from company_settings where org_id = $1", [orgId]);
    for (const [table] of [...COMPANY_TABLES].reverse()) await c.query(`delete from ${table} where org_id = $1`, [orgId]);
  });
}

// A small company whose every name says "Bravo", so it can't be mistaken for
// the demo data: if "Bravo" shows up in another company's answer, that is a
// leak, and if "Madina" shows up in Bravo's, that is one too. It reuses the
// demo's IDs on purpose (C001, P001, SO-0001): the same ID in two companies
// is exactly the case the company-first keys and the policies must keep apart.
export const BRAVO = { customer: "Bravo Only Traders", product: "Bravo Only Saffron", category: "Bravo Only Spices", city: "Quetta" };

export async function seedBravo(orgId: string): Promise<void> {
  await asOwner(orgId, async (c) => {
    await c.query("insert into categories (org_id, category_id, name) values ($1, 'CAT01', $2)", [orgId, BRAVO.category]);
    await c.query("insert into customers (org_id, customer_id, name, email, city) values ($1, 'C001', $2, 'buyer@bravo.example', $3)", [orgId, BRAVO.customer, BRAVO.city]);
    await c.query("insert into products (org_id, product_id, name, category_id, list_price_cents) values ($1, 'P001', $2, 'CAT01', 500000)", [orgId, BRAVO.product]);
    await c.query("insert into orders (org_id, order_id, customer_id, order_date) values ($1, 'SO-0001', 'C001', '2026-06-01')", [orgId]);
    await c.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents) values ($1, 'SO-0001', 'P001', 3, 500000)", [orgId]);
    await c.query(
      `insert into staging.flat_sales (org_id, row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       values ($1, 1, 'SO-0001', '2026-06-01', $2, 'buyer@bravo.example', $3, $4, $5, 5000, 3)`,
      [orgId, BRAVO.customer, BRAVO.city, BRAVO.product, BRAVO.category],
    );
  });
}
