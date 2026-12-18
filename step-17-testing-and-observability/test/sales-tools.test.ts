// The three sales tools through /mcp, with real tokens for two companies.
//
// Why these tests:
// - Tenant isolation: company A gets a copy of the demo data, company B gets
//   none. B must see nothing of A's, through every tool. A leak fails the step.
// - The model can't send SQL: unknown fields, unknown questions and bad dates
//   are refused before any query runs. These run even without a database.
// - The structured answers pass the tools' own output schemas (the SDK checks
//   them), with dates as text and money in cents and rupees.
//
// The live part writes to your DEV branch only: it copies the demo rows to a
// throwaway test company (as scripts/seed.ts does) and deletes them afterwards.

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { inTenantTransaction } from "../src/db";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { copyDemoInto, deleteCompany, ownerRows } from "./owner-db";

// Live only with both strings: the connector (through HYPERDRIVE) for the tools,
// the owner (MIGRATION_DATABASE_URL) to copy and delete the test company's rows.
const live = !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE && /^postgres(ql)?:\/\//.test(env.MIGRATION_DATABASE_URL ?? "");

describe("the model can't send SQL or bad input", { retry: LIVE_RETRY }, () => {
  it("create_order refuses bad orders before any query: prices, duplicate lines, quantities, dates", async () => {
    const me = await signUpAndConnect();
    await asUser(me.accessToken, async () => {
      const refused = async (args: Record<string, unknown>, message: string) => {
        const result = await callTool("create_order", args);
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(result.content[0]!.text).toContain(message);
      };
      const line = { product_id: "P001", quantity: 1 };
      await refused({ customer_id: "C001", items: [{ ...line, unit_price: 1 }] }, "not unit_price. The price is set from the product");
      await refused({ customer_id: "C001", items: [line, line] }, "only one line");
      await refused({ customer_id: "C001", items: [{ product_id: "P001", quantity: 0 }] }, "at least 1");
      await refused({ customer_id: "C001", items: [{ product_id: "P001", quantity: 2.5 }] }, "whole number");
      await refused({ customer_id: "C001", items: [] }, "at least one line");
      await refused({ customer_id: "C001", items: [line], order_date: "2999-01-01" }, "is in the future");
      await refused({ customer_id: "C001", items: [line], idempotency_key: "short" }, "8 to 64");
      await refused({ customer_id: "C001; drop table orders", items: [line] }, "customer_id looks like C001");
      await refused({ customer_id: "C001", items: [line], sql: "insert into orders" }, "Unknown field(s): sql");
    });
  }, 60_000); // a sign-up plus nine calls; 15 s was too close under load

  it("list_orders and get_sales_summary refuse SQL, bad IDs and a bad grouping before any query", async () => {
    const me = await signUpAndConnect();
    await asUser(me.accessToken, async () => {
      const sql = await callTool("list_orders", { sql: "select * from orders" });
      expect(sql.isError).toBe(true);
      expect(sql.content[0]!.text).toContain("Unknown field(s): sql");
      const badCustomer = await callTool("list_orders", { customer_id: "1 or 1=1" });
      expect(badCustomer.isError).toBe(true);
      expect(badCustomer.content[0]!.text).toContain("customer_id looks like C001");
      const tooMany = await callTool("list_orders", { limit: 5000 });
      expect(tooMany.isError).toBe(true);
      expect(tooMany.content[0]!.text).toContain("at most 50");
      const badGroup = await callTool("get_sales_summary", { group_by: "everything" });
      expect(badGroup.isError).toBe(true);
      expect(badGroup.content[0]!.text).toContain("group_by must be one of");
    });
  });

  it("refuses an extra sql field, naming the fields it does take", async () => {
    const me = await signUpAndConnect("Rida");
    const result = await asUser(me.accessToken, () =>
      callTool("answer_business_question", { question: "monthly_revenue", sql: "select * from customers" }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Unknown field(s): sql");
    expect(result.content[0]!.text).toContain("never SQL");
  });

  it("refuses a question that isn't on the list", async () => {
    const me = await signUpAndConnect();
    for (const question of ["drop_tables", "monthly_revenue; drop table orders", "select 1"]) {
      const result = await asUser(me.accessToken, () => callTool("answer_business_question", { question }));
      expect(result.isError, question).toBe(true);
      expect(result.content[0]!.text).toContain("question must be one of");
    }
    const compare = await asUser(me.accessToken, () => callTool("compare_designs", { question: "everything" }));
    expect(compare.isError).toBe(true);
  });

  it("refuses dates that aren't real dates, and a range that runs backwards", async () => {
    const me = await signUpAndConnect();
    const bad = await asUser(me.accessToken, () => callTool("answer_business_question", { question: "monthly_revenue", from: "2026-02-30" }));
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toContain("YYYY-MM-DD");
    const backwards = await asUser(me.accessToken, () =>
      callTool("answer_business_question", { question: "monthly_revenue", from: "2026-11-30", to: "2026-11-01" }));
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0]!.text).toContain("is after");
  });
});

describe.skipIf(!live)("tenant isolation through the tools (live, dev branch)", { retry: LIVE_RETRY }, () => {
  let seeded: Connected; // company A: has a copy of the demo data
  let empty: Connected; // company B: has nothing

  beforeAll(async () => {
    seeded = await signUpAndConnect("Seeded Owner");
    empty = await signUpAndConnect("Empty Owner");
    await copyDemoInto(seeded.orgId);
  }, 60_000);

  afterAll(async () => {
    if (!seeded) return;
    await deleteCompany(seeded.orgId);
    if (empty) await deleteCompany(empty.orgId);
  }, 60_000);

  it("company A pages through its orders; a made-up cursor is a clear input error", { timeout: 60_000 }, async () => {
    await asUser(seeded.accessToken, async () => {
      const first = await callTool("list_orders", { limit: 5 });
      expect(first.isError, first.content[0]?.text).toBeFalsy();
      expect(first.structuredContent).toMatchObject({ page: { returned: 5, total_matching: 141, has_more: true } });
      expect(first.content[0]!.text).toContain("5 order(s) of 141 matching");
      const cursor = (first.structuredContent!.page as { next_cursor: string }).next_cursor;
      const second = await callTool("list_orders", { limit: 5, cursor });
      const ids = (r: typeof first) => (r.structuredContent!.orders as Array<{ order_id: string }>).map((o) => o.order_id);
      expect(ids(second)).toHaveLength(5);
      expect(ids(second).some((id) => ids(first).includes(id))).toBe(false);

      const forged = await callTool("list_orders", { cursor: "bm90LWEtY3Vyc29y" });
      expect(forged.isError).toBe(true);
      expect(forged.content[0]!.text).toContain("isn't one list_orders gave out");
      expect(forged.content[0]!.text).not.toContain("database");
    });
  });

  it("company A sees its own sales, with dates as text and money in rupees", { timeout: 30_000 }, async () => {
    const result = await asUser(seeded.accessToken, () =>
      callTool("answer_business_question", { question: "monthly_revenue", from: "2025-12-01", to: "2025-12-31" }));
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      data_range: { first_order_date: "2025-12-02", last_order_date: "2026-11-30", orders: 141 },
      rows: [{ month: "2025-12", revenue_cents: 27886000, revenue_rupees: 278860 }],
    });
    expect(result.content[0]!.text).toContain("Rs 278,860");
  });

  it("company B sees none of company A's sales, through every tool", { timeout: 60_000 }, async () => {
    await asUser(empty.accessToken, async () => {
      const answer = await callTool("answer_business_question", { question: "best_customers" });
      expect(answer.structuredContent).toMatchObject({ rows: [], data_range: { orders: 0 } });
      expect(answer.content[0]!.text).toContain("no sales data yet");

      const compare = await callTool("compare_designs", { question: "customer_cities" });
      expect(compare.structuredContent).toMatchObject({ flat: { row_count: 0 }, normalized: { row_count: 0 }, differences: [] });

      const schema = await callTool("describe_schema");
      const counts = (schema.structuredContent!.tables as Array<{ rows_for_your_company: number }>).map((t) => t.rows_for_your_company);
      expect(counts).toEqual([0, 0, 0, 0, 0, 0]);

      const orders = await callTool("list_orders", {});
      expect(orders.structuredContent).toMatchObject({ orders: [], page: { total_matching: 0, next_cursor: null } });
      // Even naming company A's customer finds nothing: same as an unknown ID.
      const theirCustomer = await callTool("list_orders", { customer_id: "C003" });
      expect(theirCustomer.structuredContent).toMatchObject({ orders: [], page: { total_matching: 0 } });

      const summary = await callTool("get_sales_summary", { group_by: "customer" });
      expect(summary.structuredContent).toMatchObject({ rows: [], totals: { orders: 0, revenue_cents: 0 } });
      expect(JSON.stringify([answer, compare, schema, orders, theirCustomer, summary])).not.toContain("Madina");
    });
  });

  it("compare_designs explains Madina Store's two cities for company A", { timeout: 30_000 }, async () => {
    const result = await asUser(seeded.accessToken, () => callTool("compare_designs", { question: "customer_cities" }));
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.content[0]!.text).toContain("spreadsheet Lahore, Rawalpindi, normalized Rawalpindi");
    expect(result.content[0]!.text).toContain("SO-0106");
  });

  it("describe_schema shows company A's row counts and the company-first keys", { timeout: 30_000 }, async () => {
    const result = await asUser(seeded.accessToken, () => callTool("describe_schema", { table: "public.orders" }));
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      tables: [{ table: "public.orders", rows_for_your_company: 141, primary_key: ["org_id", "order_id"] }],
    });
  });

  // ---- create_order (these run last: they add orders to company A) ----
  const countOrders = async (orgId: string) =>
    (await ownerRows<{ n: number }>(orgId, "select count(*)::int as n from orders where org_id = $1", [orgId]))[0]!.n;
  const KEY = "test-order-key-0001";
  const ORDER = { customer_id: "C003", items: [{ product_id: "P001", quantity: 2 }, { product_id: "P002", quantity: 1 }], idempotency_key: KEY };

  it("create_order saves the order and its lines together, copying today's list price", { timeout: 30_000 }, async () => {
    const result = await asUser(seeded.accessToken, () => callTool("create_order", ORDER));
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const { order, replayed } = result.structuredContent as {
      replayed: boolean;
      order: { order_id: string; created_by: string; total_cents: number; lines: Array<{ product_id: string; quantity: number; unit_price_cents: number; line_total_cents: number }> };
    };
    expect(replayed).toBe(false);
    expect(order.order_id).toBe("SO-0142");
    expect(order.created_by).toBe(seeded.userId);
    expect(result.content[0]!.text).toContain("Created order SO-0142");

    // What was really stored, read as the owner: the price on each line is the
    // product's list price right now (the copy on purpose).
    const stored = await ownerRows<{ product_id: string; quantity: number; unit_price_cents: string; list_price_cents: string }>(seeded.orgId,
      `select i.product_id, i.quantity, i.unit_price_cents::text, p.list_price_cents::text
       from order_items i join products p on p.org_id = i.org_id and p.product_id = i.product_id
       where i.org_id = $1 and i.order_id = 'SO-0142' order by i.product_id`, [seeded.orgId]);
    expect(stored.map((r) => [r.product_id, r.quantity])).toEqual([["P001", 2], ["P002", 1]]);
    for (const r of stored) expect(r.unit_price_cents).toBe(r.list_price_cents);
    expect(order.total_cents).toBe(stored.reduce((sum, r) => sum + Number(r.unit_price_cents) * r.quantity, 0));
    const [head] = await ownerRows<{ created_by: string; idempotency_key: string }>(seeded.orgId,
      "select created_by, idempotency_key from orders where org_id = $1 and order_id = 'SO-0142'", [seeded.orgId]);
    expect(head).toEqual({ created_by: seeded.userId, idempotency_key: KEY });
    expect(await countOrders(seeded.orgId)).toBe(142);
  });

  it("a retry with the same idempotency_key returns the same order and creates nothing", { timeout: 30_000 }, async () => {
    const retry = await asUser(seeded.accessToken, () => callTool("create_order", ORDER));
    expect(retry.isError, retry.content[0]?.text).toBeFalsy();
    expect(retry.structuredContent).toMatchObject({ replayed: true, order: { order_id: "SO-0142" } });
    expect(retry.content[0]!.text).toContain("already existed");
    expect(await countOrders(seeded.orgId)).toBe(142);
  });

  it("the same key for a different order is refused, and nothing is saved", { timeout: 30_000 }, async () => {
    const changed = { ...ORDER, items: [{ product_id: "P001", quantity: 5 }] };
    const result = await asUser(seeded.accessToken, () => callTool("create_order", changed));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("already used for order SO-0142");
    expect(await countOrders(seeded.orgId)).toBe(142);
  });

  it("an unknown product stops the whole order: no order, no lines", { timeout: 30_000 }, async () => {
    const result = await asUser(seeded.accessToken, () =>
      callTool("create_order", { customer_id: "C003", items: [{ product_id: "P001", quantity: 1 }, { product_id: "P999", quantity: 1 }] }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      "No product P999 in your company. Find product IDs with get_sales_summary (group_by product) or answer_business_question (top_products). Nothing was saved.");
    expect(await countOrders(seeded.orgId)).toBe(142);
  });

  it("a write that fails halfway is rolled back completely (forTenant's transaction)", { timeout: 30_000 }, async () => {
    const url = env.HYPERDRIVE.connectionString;
    await expect(inTenantTransaction(url, seeded.orgId, "write", async (q) => {
      await q("insert into orders (org_id, order_id, customer_id, order_date) values ($1, 'SO-9000', 'C003', '2026-12-01')", [seeded.orgId]);
      throw new Error("failure after the order header, before its lines");
    })).rejects.toThrow("failure after the order header");
    expect(await ownerRows(seeded.orgId, "select 1 from orders where org_id = $1 and order_id = 'SO-9000'", [seeded.orgId])).toEqual([]);
  });

  it("two orders at the same moment get different order IDs", { timeout: 60_000 }, async () => {
    const line = { customer_id: "C001", items: [{ product_id: "P003", quantity: 1 }] };
    const [a, b] = await Promise.all([
      asUser(seeded.accessToken, () => callTool("create_order", { ...line, idempotency_key: "test-parallel-a1" })),
      asUser(seeded.accessToken, () => callTool("create_order", { ...line, idempotency_key: "test-parallel-b1" })),
    ]);
    const ids = [a, b].map((r) => (r.structuredContent as { order: { order_id: string } }).order.order_id).sort();
    expect(ids).toEqual(["SO-0143", "SO-0144"]);
  });

  it("another company's customer gets the same 'not found' as one that doesn't exist", { timeout: 30_000 }, async () => {
    await asUser(empty.accessToken, async () => {
      const theirs = await callTool("create_order", { customer_id: "C003", items: [{ product_id: "P001", quantity: 1 }] });
      const nobody = await callTool("create_order", { customer_id: "C999", items: [{ product_id: "P001", quantity: 1 }] });
      expect(theirs.isError && nobody.isError).toBe(true);
      expect(theirs.content[0]!.text.replace("C003", "C___")).toBe(nobody.content[0]!.text.replace("C999", "C___"));
    });
    expect(await countOrders(empty.orgId)).toBe(0);
  });
});
