// The data matrix (book lesson 19.12): act as one company against EVERY table
// and EVERY tool, and find nothing of another company's. Live, on step-10-dev,
// as the connector role (through the HYPERDRIVE binding), the way the Worker runs.
//
// Two companies with data, so a leak has something to show:
//   A: a copy of the demo data (141 orders; "Madina Store", "Gulshan Traders").
//   B: "Bravo", a small company whose every name says Bravo, reusing the same
//      IDs (C001, P001, SO-0001) on purpose.
//
// Groups:
//   1. Every company table x {A, B, no company}, with queries that have NO
//      org_id filter, so only row-level security can be keeping them apart.
//   2. Writes for the other company are refused, on both tables the connector
//      may write (always rolled back, so a leak can't stay behind).
//   3. One connection, many transactions, alternating companies: nothing
//      carries over between transactions, and between them it sees nothing.
//   4. Every tool, through /mcp with real tokens, as A and as B: each sees all
//      of its own data and none of the other's.
//   5. "Not found" is the same for another company's ID and a missing one.
//
// What it can't catch (see NOTES.md): a tool query with no org_id filter.
// Row-level security still hides the other company's rows, so every answer
// here stays correct. test/query-check.test.ts catches that one.

import { env } from "cloudflare:workers";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { inTenantTransaction } from "../src/db";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { BRAVO, copyDemoInto, deleteCompany, ownerLive, ownerRows, seedBravo } from "./owner-db";

const url = env.HYPERDRIVE?.connectionString;
const live = ownerLive && /^postgres(ql)?:\/\//.test(url ?? "") && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

// Every table with company rows (migration 0008). The connector has SELECT on
// the first six only; on the 1NF/2NF teaching tables it is refused outright.
const READABLE = ["public.categories", "public.customers", "public.products", "public.orders", "public.order_items", "staging.flat_sales"];
const NOT_GRANTED = ["staging.sales_1nf", "staging.orders_2nf", "staging.products_2nf", "staging.order_lines_2nf"];
const A_MARKERS = ["Madina", "Gulshan"];
const B_MARKERS = ["Bravo"];

let a: Connected; // demo copy
let b: Connected; // Bravo
const counts: Record<string, { a: number; b: number }> = {};

// Rows per table for each company, read as the owner: the expected answers.
async function expectedCounts() {
  for (const t of READABLE) {
    const n = async (org: string) => (await ownerRows<{ n: number }>(org, `select count(*)::int as n from ${t} where org_id = $1`, [org]))[0]!.n;
    counts[t] = { a: await n(a.orgId), b: await n(b.orgId) };
  }
}

// A connection as the connector with NO company set: what a query outside
// forTenant would get.
async function rawConnector<T>(work: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  c.on("error", () => {});
  await c.connect();
  try { return await work(c); } finally { await c.end().catch(() => {}); }
}

describe.skipIf(!live)("data matrix (live, step-10-dev, as the connector)", { retry: LIVE_RETRY }, () => {
  beforeAll(async () => {
    a = await signUpAndConnect("Matrix A");
    b = await signUpAndConnect("Matrix B");
    await copyDemoInto(a.orgId);
    await seedBravo(b.orgId);
    await expectedCounts();
  }, 90_000);

  afterAll(async () => {
    if (a) await deleteCompany(a.orgId);
    if (b) await deleteCompany(b.orgId);
  }, 60_000);

  // ---- 1. every table x every company, with no org_id filter in the query ----
  it("each company sees exactly its own rows in every table, even with no WHERE clause", { timeout: 60_000 }, async () => {
    expect(counts["public.orders"]).toEqual({ a: 141, b: 1 });
    for (const [who, org] of [["a", a.orgId], ["b", b.orgId]] as const) {
      const seen = await inTenantTransaction(url, org, "read", async (q) => {
        const out: Record<string, { total: number; foreign: number }> = {};
        for (const t of READABLE) {
          const [row] = await q<{ total: number; foreign: number }>(
            `select count(*)::int as total, count(*) filter (where org_id <> $1)::int as foreign from ${t}`, [org]);
          out[t] = row!;
        }
        return out;
      });
      for (const t of READABLE) expect(seen[t], `${who} on ${t}`).toEqual({ total: counts[t]![who], foreign: 0 });
    }
  });

  it("with no company set, every table shows nothing (fails closed)", { timeout: 60_000 }, async () => {
    await rawConnector(async (c) => {
      for (const t of READABLE) {
        const { rows: [row] } = await c.query<{ n: number }>(`select count(*)::int as n from ${t}`);
        expect(row!.n, t).toBe(0);
      }
      // Inside a transaction too, but without set_config: still nothing.
      await c.query("begin read only");
      const { rows: [o] } = await c.query<{ n: number }>("select count(*)::int as n from orders");
      await c.query("rollback");
      expect(o!.n).toBe(0);
    });
  });

  it("the 1NF/2NF teaching tables are refused to the connector outright", { timeout: 30_000 }, async () => {
    for (const t of NOT_GRANTED) {
      await expect(inTenantTransaction(url, a.orgId, "read", (q) => q(`select 1 from ${t} limit 1`)), t)
        .rejects.toThrow(/permission denied/);
    }
  });

  // ---- 2. writes for the other company are refused ----
  // Runs `sql` as `org`, then always rolls back. Returns what happened.
  async function tryWrite(org: string, sql: string, params: unknown[]): Promise<"saved" | "refused"> {
    const ROLLBACK = new Error("roll back on purpose");
    try {
      await inTenantTransaction(url, org, "write", async (q) => { await q(sql, params); throw ROLLBACK; });
    } catch (error) {
      if (error === ROLLBACK) return "saved"; // the insert went through (then was undone)
      expect(String((error as Error).message)).toMatch(/row-level security/);
      return "refused";
    }
    return "saved";
  }

  it("A can't write an order or an order line for B, but can for itself (all rolled back)", { timeout: 60_000 }, async () => {
    const order = "insert into orders (org_id, order_id, customer_id, order_date) values ($1, 'SO-7777', 'C001', '2026-12-01')";
    expect(await tryWrite(a.orgId, order, [b.orgId])).toBe("refused");
    expect(await tryWrite(a.orgId, order, [a.orgId])).toBe("saved");
    // A line on B's order SO-0001. Postgres checks the policy as the row is
    // written, before the foreign key (B has no P002) is checked at the end of
    // the statement, so the refusal must name row-level security; any other
    // error means the policy let it through, and the test fails.
    const line = "insert into order_items (org_id, order_id, product_id, quantity, unit_price_cents) values ($1, 'SO-0001', 'P002', 1, 100)";
    expect(await tryWrite(a.orgId, line, [b.orgId])).toBe("refused");
    // Nothing of A's attempts stayed behind in B.
    expect(await ownerRows(b.orgId, "select order_id from orders where org_id = $1", [b.orgId])).toEqual([{ order_id: "SO-0001" }]);
  });

  // ---- 3. one connection, many transactions ----
  it("one connection, 20 transactions alternating A and B: nothing carries over", { timeout: 90_000 }, async () => {
    await rawConnector(async (c) => {
      for (let i = 0; i < 20; i++) {
        const org = i % 2 === 0 ? a.orgId : b.orgId;
        const want = i % 2 === 0 ? 141 : 1;
        await c.query("begin read only");
        await c.query("select set_config('app.tenant_id', $1, true)", [org]);
        const { rows: [inside] } = await c.query<{ total: number; foreign: number }>(
          "select count(*)::int as total, count(*) filter (where org_id <> $1)::int as foreign from orders", [org]);
        await c.query("commit");
        expect(inside).toEqual({ total: want, foreign: 0 });
        // Between transactions the company is gone: the setting was local.
        const { rows: [between] } = await c.query<{ n: number; tenant: string | null }>(
          "select count(*)::int as n, nullif(current_setting('app.tenant_id', true), '') as tenant from orders");
        expect(between).toEqual({ n: 0, tenant: null });
      }
    });
  });

  // ---- 4. every tool, as A and as B ----
  const READ_CALLS: Array<[tool: string, args: Record<string, unknown>]> = [
    ["describe_schema", {}],
    ...["monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city", "average_order_value",
        "repeat_customers", "inactive_customers", "products_not_sold", "price_changes"]
      .map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
    ...["monthly_revenue", "revenue_by_category", "customer_count", "customer_cities", "product_categories"]
      .map((question): [string, Record<string, unknown>] => ["compare_designs", { question }]),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer_id: "C001", limit: 50 }],
    ["list_orders", { product_id: "P001", limit: 50 }],
    ...["month", "product", "customer"].map((group_by): [string, Record<string, unknown>] => ["get_sales_summary", { group_by, limit: 50 }]),
    ["open_order_form", {}],
  ];

  async function callAll(who: Connected) {
    return asUser(who.accessToken, async () => {
      const results: Array<{ call: string; result: Awaited<ReturnType<typeof callTool>> }> = [];
      for (const [tool, args] of READ_CALLS) results.push({ call: `${tool} ${JSON.stringify(args)}`, result: await callTool(tool, args) });
      return results;
    });
  }

  it("A, through every read tool: all of its own data, none of B's", { timeout: 120_000 }, async () => {
    const results = await callAll(a);
    for (const { call, result } of results) {
      expect(result.isError, `${call}: ${result.content[0]?.text}`).toBeFalsy();
      for (const m of B_MARKERS) expect(JSON.stringify(result), call).not.toContain(m);
    }
    const by = (call: string) => results.find((r) => r.call.startsWith(call))!.result.structuredContent!;
    // Its own data, in full: a tool that reached the database without its
    // company (outside forTenant) would see nothing here and fail.
    expect(by("list_orders {\"limit\"")).toMatchObject({ page: { total_matching: 141 } });
    expect(by("get_sales_summary {\"group_by\":\"month\"")).toMatchObject({ totals: { orders: 141 } });
    expect(by("answer_business_question {\"question\":\"monthly_revenue\"")).toMatchObject({ data_range: { orders: 141 } });
    const schema = by("describe_schema") as { tables: Array<{ table: string; rows_for_your_company: number }> };
    for (const t of schema.tables) expect(t.rows_for_your_company, t.table).toBe(counts[t.table]!.a);
    expect(JSON.stringify(results)).toContain("Madina");
  });

  it("B, through every read tool: its one order, none of A's", { timeout: 120_000 }, async () => {
    const results = await callAll(b);
    for (const { call, result } of results) {
      expect(result.isError, `${call}: ${result.content[0]?.text}`).toBeFalsy();
      for (const m of A_MARKERS) expect(JSON.stringify(result), call).not.toContain(m);
    }
    const by = (call: string) => results.find((r) => r.call.startsWith(call))!.result.structuredContent!;
    expect(by("list_orders {\"limit\"")).toMatchObject({ page: { total_matching: 1 }, orders: [{ order_id: "SO-0001", customer: BRAVO.customer }] });
    expect(by("get_sales_summary {\"group_by\":\"product\"")).toMatchObject({ totals: { orders: 1, revenue_rupees: 15000 }, rows: [{ product: BRAVO.product }] });
    const schema = by("describe_schema") as { tables: Array<{ table: string; rows_for_your_company: number }> };
    for (const t of schema.tables) expect(t.rows_for_your_company, t.table).toBe(counts[t.table]!.b);
  });

  it("create_order: each company writes only its own order, priced from its own product", { timeout: 60_000 }, async () => {
    // Both companies have a P001 and a C001; each must get its own.
    const mine = await asUser(b.accessToken, () =>
      callTool("create_order", { customer_id: "C001", items: [{ product_id: "P001", quantity: 2 }], idempotency_key: "matrix-bravo-0001" }));
    expect(mine.isError, mine.content[0]?.text).toBeFalsy();
    expect(mine.structuredContent).toMatchObject({
      order: { order_id: "SO-0002", customer: BRAVO.customer, lines: [{ product: BRAVO.product, unit_price_cents: 500000 }] },
    });
    for (const m of A_MARKERS) expect(JSON.stringify(mine)).not.toContain(m);
    // A's order count is untouched by B's write.
    expect((await ownerRows<{ n: number }>(a.orgId, "select count(*)::int as n from orders where org_id = $1", [a.orgId]))[0]!.n).toBe(141);
  });

  // ---- 5. identical "not found" ----
  it("naming another company's customer or product gets the same answer as a missing one", { timeout: 60_000 }, async () => {
    await asUser(b.accessToken, async () => {
      // C005 and P007 exist only in A.
      const theirCustomer = await callTool("create_order", { customer_id: "C005", items: [{ product_id: "P001", quantity: 1 }] });
      const noCustomer = await callTool("create_order", { customer_id: "C999", items: [{ product_id: "P001", quantity: 1 }] });
      expect(theirCustomer.content[0]!.text.replace("C005", "X")).toBe(noCustomer.content[0]!.text.replace("C999", "X"));
      const theirProduct = await callTool("create_order", { customer_id: "C001", items: [{ product_id: "P007", quantity: 1 }] });
      const noProduct = await callTool("create_order", { customer_id: "C001", items: [{ product_id: "P999", quantity: 1 }] });
      expect(theirProduct.content[0]!.text.replace("P007", "X")).toBe(noProduct.content[0]!.text.replace("P999", "X"));
      const theirOrders = await callTool("list_orders", { customer_id: "C005" });
      const noOrders = await callTool("list_orders", { customer_id: "C999" });
      expect(theirOrders.structuredContent!.page).toEqual(noOrders.structuredContent!.page);
    });
  });
});
