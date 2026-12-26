// The fixed SQL behind the sales tools, run against the demo company on your
// dev branch (the test database), read-only, through the HYPERDRIVE binding as the
// connector role.
//
// Why live: the answers depend on Postgres (types, grouping, dates), so only a
// real database proves them. The expected numbers are the ones the checks in
// db/queries/normalized-checks.sql showed. Skipped without the connector string
// in .dev.vars (npm run db:connector).

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { COMPARISONS, compareDesigns } from "../src/compare";
import { inTenantTransaction } from "../src/db";
import { QUESTIONS, answerQuestion, type Question } from "../src/questions";
import { describeSchema } from "../src/schema-info";

const url = env.HYPERDRIVE?.connectionString;
const live = /^postgres(ql)?:\/\//.test(url ?? "") && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const DEMO = "demo-company";
const ask = (question: Question, from: string | null = null, to: string | null = null, limit = 10) =>
  inTenantTransaction(url, DEMO, "read", (q) => answerQuestion(q, question, { orgId: DEMO, from, to, limit }));

describe.skipIf(!live)("answer_business_question's SQL (live, demo company)", () => {
  // Ten questions, each on a new connection (about 1.5 s each from here).
  it("answers every one of the ten questions", { timeout: 60_000 }, async () => {
    for (const question of QUESTIONS) {
      const answer = await ask(question);
      expect(answer.data_range, question).toEqual({ first_order_date: "2025-12-02", last_order_date: "2026-11-30", orders: 141 });
    }
  });

  it("monthly_revenue: 12 months, dates as text, money in cents and rupees", async () => {
    const answer = await ask("monthly_revenue");
    expect(answer.row_count).toBe(12);
    expect(answer.rows[0]).toEqual({ month: "2025-12", orders: expect.any(Number), revenue_cents: 27886000, revenue_rupees: 278860 });
  });

  it("respects the date range (both ends included)", async () => {
    const answer = await ask("monthly_revenue", "2026-11-01", "2026-11-30");
    expect(answer.rows).toEqual([expect.objectContaining({ month: "2026-11", revenue_rupees: 183080 })]);
  });

  it("limits ranked lists and says when more exist", async () => {
    const answer = await ask("best_customers", null, null, 3);
    expect(answer.row_count).toBe(3);
    expect(answer.truncated).toBe(true);
    const revenues = answer.rows.map((r) => r.revenue_cents as number);
    expect(revenues).toEqual([...revenues].sort((a, b) => b - a));
  });

  it("price_changes finds the two real price rises (the copy on purpose)", async () => {
    const answer = await ask("price_changes");
    expect(answer.rows.map((r) => r.product)).toEqual(["Cooking Oil 5L", "Sugar 1kg"]);
    expect(answer.rows[0]).toMatchObject({ lowest_price_paid_rupees: 2650, highest_price_paid_rupees: 2890, list_price_today_rupees: 2890 });
  });

  it("average_order_value adds up to the whole year", async () => {
    const [aov] = (await ask("average_order_value")).rows;
    expect(aov).toMatchObject({ orders: 141 });
    expect(aov!.average_order_cents).toBe(Math.round((aov!.revenue_cents as number) / 141));
  });

  it("inactive_customers and products_not_sold use the period", async () => {
    // Bismillah ordered once, in March; saffron sold only then.
    const inactive = await ask("inactive_customers", "2026-04-01", "2026-11-30", 50);
    expect(inactive.rows.map((r) => r.customer)).toContain("Bismillah General Store");
    const unsold = await ask("products_not_sold", "2026-04-01", "2026-11-30");
    expect(unsold.rows.map((r) => r.product)).toEqual(["Saffron 1g"]);
  });

  it("another company's ID sees none of the demo data", async () => {
    const answer = await inTenantTransaction(url, "no-such-company", "read", (q) =>
      answerQuestion(q, "monthly_revenue", { orgId: "no-such-company", from: null, to: null, limit: 10 }));
    expect(answer.rows).toEqual([]);
    expect(answer.data_range.orders).toBe(0);
  });
});

describe.skipIf(!live)("compare_designs' SQL (live, demo company)", () => {
  const compare = (question: (typeof COMPARISONS)[number]) =>
    inTenantTransaction(url, DEMO, "read", (q) => compareDesigns(q, question, DEMO));

  it("monthly_revenue: the spreadsheet misses the 5 multi-product rows", async () => {
    const c = await compare("monthly_revenue");
    expect(c.anomalies_total).toBe(5);
    expect(c.differences.length).toBeGreaterThan(0);
    for (const d of c.differences) expect(d.difference_rupees!).toBeGreaterThan(0); // normalized counts more
  });

  it("customer_count: 14 names in the spreadsheet, 13 real customers", async () => {
    const c = await compare("customer_count");
    expect(c.differences).toEqual([{ key: "customers", flat: "14", normalized: "13" }]);
    expect(c.anomalies[0]).toContain("Al Noor Traders");
  });

  it("customer_cities: Madina Store has two cities, one order disagrees with itself", async () => {
    const c = await compare("customer_cities");
    expect(c.differences).toEqual([{ key: "orders@madina-store.example", flat: "Lahore, Rawalpindi", normalized: "Rawalpindi" }]);
    expect(c.anomalies_total).toBe(2);
    expect(c.anomalies[1]).toContain("SO-0106");
  });

  it("product_categories: Black Tea is in two categories only in the spreadsheet", async () => {
    const c = await compare("product_categories");
    expect(c.differences).toEqual([{ key: "Black Tea 950g", flat: "Beverages, Drinks", normalized: "Beverages" }]);
  });

  it("revenue_by_category: 'Drinks' exists only in the spreadsheet", async () => {
    const c = await compare("revenue_by_category");
    expect(c.differences).toContainEqual(expect.objectContaining({ key: "Drinks", normalized: null }));
  });
});

describe.skipIf(!live)("describe_schema's SQL (live)", () => {
  it("shows the company-first keys and the demo company's row counts", async () => {
    const tables = await inTenantTransaction(url, DEMO, "read", (q) => describeSchema(q, DEMO));
    const orders = tables.find((t) => t.table === "public.orders")!;
    expect(orders.primary_key).toEqual(["org_id", "order_id"]);
    expect(orders.foreign_keys).toEqual(["FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)"]);
    expect(orders.rows_for_your_company).toBe(141);
    expect(tables.map((t) => t.table)).toEqual([
      "public.categories", "public.customers", "public.products", "public.orders", "public.order_items", "staging.flat_sales",
    ]);
    expect(tables.find((t) => t.table === "public.order_items")!.primary_key).toEqual(["org_id", "order_id", "product_id"]);
  });
});
