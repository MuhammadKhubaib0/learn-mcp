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
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";

const live = /^postgres(ql)?:\/\//.test(env.DATABASE_URL ?? "") && /^postgres(ql)?:\/\//.test(env.MIGRATION_DATABASE_URL ?? "");

// Parents first when copying, children first when deleting.
const TABLES: Array<[string, string]> = [
  ["staging.flat_sales", "row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity"],
  ["categories", "category_id, name"],
  ["customers", "customer_id, name, email, city"],
  ["products", "product_id, name, category_id, list_price_cents"],
  ["orders", "order_id, customer_id, order_date"],
  ["order_items", "order_id, product_id, quantity, unit_price_cents"],
];

async function withWriter(work: (c: pg.Client) => Promise<void>) {
  const c = new pg.Client({ connectionString: env.MIGRATION_DATABASE_URL });
  c.on("error", () => {});
  await c.connect();
  try { await work(c); } finally { await c.end().catch(() => {}); }
}

describe("the model can't send SQL or bad input", () => {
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

describe.skipIf(!live)("tenant isolation through the tools (live, dev branch)", () => {
  let seeded: Connected; // company A: has a copy of the demo data
  let empty: Connected; // company B: has nothing

  beforeAll(async () => {
    seeded = await signUpAndConnect("Seeded Owner");
    empty = await signUpAndConnect("Empty Owner");
    await withWriter(async (c) => {
      await c.query("begin");
      for (const [table, cols] of TABLES) {
        await c.query(`insert into ${table} (org_id, ${cols}) select $1, ${cols} from ${table} where org_id = 'demo-company'`, [seeded.orgId]);
      }
      await c.query("commit");
    });
  }, 60_000);

  afterAll(async () => {
    if (!seeded) return;
    await withWriter(async (c) => {
      await c.query("begin");
      for (const [table] of [...TABLES].reverse()) await c.query(`delete from ${table} where org_id = $1`, [seeded.orgId]);
      await c.query("commit");
    });
  }, 60_000);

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
      expect(JSON.stringify([answer, compare, schema])).not.toContain("Madina");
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
});
