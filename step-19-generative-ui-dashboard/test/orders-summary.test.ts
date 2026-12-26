// list_orders' paging and get_sales_summary's totals, live against the demo
// company on the test database, through forTenant (the connector role), read-only.
//
// Why these tests:
// - Paging must be exact: walking every page with the cursor returns each of
//   the 141 orders once, in order, with no gaps or repeats.
// - The two new tools must agree with each other and with step 05's questions,
//   because they reuse the same SQL: the orders' totals add up to the summary.
// - A cursor can't be reused for a different question, and a made-up one is
//   refused with a clear message.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { inTenantTransaction } from "../src/db";
import { InputError } from "../src/errors";
import { listOrders, type OrderFilters, type OrderPage } from "../src/orders";
import { getSalesSummary } from "../src/summary";

const url = env.HYPERDRIVE?.connectionString;
const live = /^postgres(ql)?:\/\//.test(url ?? "") && !!env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
const DEMO = "demo-company";
const NONE: OrderFilters = { from: null, to: null, customerId: null, productId: null };

const page = (filters: OrderFilters, limit: number, cursor: string | null = null, orgId = DEMO, userId = "list-tester") =>
  inTenantTransaction(url, orgId, "read", (q) => listOrders(q, { orgId, userId }, filters, limit, cursor));

// Follows next_cursor until the last page; every page in its own transaction,
// exactly as the model would call the tool.
async function allPages(filters: OrderFilters, limit: number): Promise<OrderPage[]> {
  const pages: OrderPage[] = [];
  let cursor: string | null = null;
  do {
    const p: OrderPage = await page(filters, limit, cursor);
    pages.push(p);
    cursor = p.page.next_cursor;
  } while (cursor && pages.length < 20);
  return pages;
}

describe.skipIf(!live)("list_orders (live, demo company)", () => {
  it("first page: 20 newest orders, the total that match, and a cursor", { timeout: 30_000 }, async () => {
    const p = await page(NONE, 20);
    expect(p.page).toMatchObject({ returned: 20, total_matching: 141, has_more: true });
    expect(p.page.next_cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(p.orders[0]).toMatchObject({ order_date: "2026-11-30" });
    const keys = p.orders.map((o) => `${o.order_date} ${o.order_id}`);
    expect(keys).toEqual([...keys].sort().reverse()); // newest first
    expect(p.orders[0]!.total_rupees).toBe(p.orders[0]!.total_cents / 100);
  });

  it("walking every page returns each of the 141 orders once, in order", { timeout: 60_000 }, async () => {
    const pages = await allPages(NONE, 50);
    expect(pages.map((p) => p.page.returned)).toEqual([50, 50, 41]);
    expect(pages.at(-1)!.page).toMatchObject({ has_more: false, next_cursor: null });
    const ids = pages.flatMap((p) => p.orders.map((o) => o.order_id));
    expect(new Set(ids).size).toBe(141);
    const keys = pages.flatMap((p) => p.orders.map((o) => `${o.order_date} ${o.order_id}`));
    expect(keys).toEqual([...keys].sort().reverse());
  });

  it("the orders' totals add up to get_sales_summary's revenue", { timeout: 60_000 }, async () => {
    const pages = await allPages(NONE, 50);
    const sum = pages.flatMap((p) => p.orders).reduce((s, o) => s + o.total_cents, 0);
    const summary = await inTenantTransaction(url, DEMO, "read", (q) => getSalesSummary(q, DEMO, "month", { from: null, to: null }, 10));
    expect(summary.totals.orders).toBe(141);
    expect(sum).toBe(summary.totals.revenue_cents);
  });

  it("filters by customer, product and dates", { timeout: 30_000 }, async () => {
    const madina = await page({ ...NONE, customerId: "C003" }, 50);
    expect(madina.page.total_matching).toBeGreaterThan(0);
    expect(new Set(madina.orders.map((o) => o.customer_id))).toEqual(new Set(["C003"]));

    const november = await page({ ...NONE, from: "2026-11-01", to: "2026-11-30" }, 50);
    expect(november.orders.every((o) => o.order_date >= "2026-11-01" && o.order_date <= "2026-11-30")).toBe(true);
    expect(november.page.total_matching).toBe(november.orders.length);

    // Orders that contain Cooking Oil (P001 in the demo data): the count must
    // match a direct count of distinct orders with that product.
    const oil = await page({ ...NONE, productId: "P001" }, 50);
    const [direct] = await inTenantTransaction(url, DEMO, "read", (q) =>
      q<{ n: number }>("select count(distinct order_id)::int as n from order_items where org_id = $1 and product_id = 'P001'", [DEMO]));
    expect(oil.page.total_matching).toBe(direct!.n);
  });

  it("an ID that isn't the company's gives the same empty page as one that doesn't exist", { timeout: 30_000 }, async () => {
    const missing = await page({ ...NONE, customerId: "C999" }, 20);
    expect(missing.orders).toEqual([]);
    expect(missing.page).toMatchObject({ returned: 0, total_matching: 0, has_more: false, next_cursor: null });
    const otherCompany = await page(NONE, 20, null, "no-such-company");
    expect(otherCompany.orders).toEqual([]);
    expect(otherCompany.data_range.orders).toBe(0);
  });

  it("refuses a cursor from different filters, and a made-up one", { timeout: 30_000 }, async () => {
    const first = await page({ ...NONE, from: "2026-01-01" }, 5);
    await expect(page(NONE, 5, first.page.next_cursor)).rejects.toThrow(/different list/);
    await expect(page(NONE, 5, "bm90LWEtY3Vyc29y")).rejects.toThrow(InputError);
    await expect(page(NONE, 5, "%%%")).rejects.toThrow(/isn't one list_orders gave out/);
  });

  it("binds the cursor to its company and user: another person or company can't use it", { timeout: 30_000 }, async () => {
    const mine = await page(NONE, 5);
    const cursor = mine.page.next_cursor!;
    expect(cursor).toBeTruthy();
    // The same person continues fine.
    expect((await page(NONE, 5, cursor)).orders[0]!.order_id).not.toBe(mine.orders[0]!.order_id);
    // Another user in the same company: refused, start again at page one.
    await expect(page(NONE, 5, cursor, DEMO, "someone-else")).rejects.toThrow(/another person or company/);
    // The same user ID in another company: refused too.
    await expect(page(NONE, 5, cursor, "no-such-company")).rejects.toThrow(/another person or company/);
  });
});

describe.skipIf(!live)("get_sales_summary (live, demo company)", () => {
  const summary = (groupBy: "month" | "product" | "customer", limit = 10, from: string | null = null, to: string | null = null) =>
    inTenantTransaction(url, DEMO, "read", (q) => getSalesSummary(q, DEMO, groupBy, { from, to }, limit));

  it("by month: 12 months that add up to the year's totals", { timeout: 30_000 }, async () => {
    const s = await summary("month");
    expect(s.row_count).toBe(12);
    expect(s.rows[0]).toMatchObject({ month: "2025-12", revenue_rupees: 278860 });
    expect(s.rows.reduce((sum, r) => sum + Number(r.revenue_cents), 0)).toBe(s.totals.revenue_cents);
    expect(s.totals.average_order_cents).toBe(Math.round(s.totals.revenue_cents / 141));
    expect(s.rest).toBeNull();
  });

  it("by product, cut at the limit: the shown rows plus rest equal the total", { timeout: 30_000 }, async () => {
    const s = await summary("product", 3);
    expect(s.row_count).toBe(3);
    expect(s.truncated).toBe(true);
    const shown = s.rows.reduce((sum, r) => sum + Number(r.revenue_cents), 0);
    expect(shown + s.rest!.revenue_cents).toBe(s.totals.revenue_cents);
  });

  it("by customer for November matches step 05's best_customers answer", { timeout: 30_000 }, async () => {
    const s = await summary("customer", 3, "2026-11-01", "2026-11-30");
    expect(s.rows.map((r) => [r.customer, r.revenue_rupees])).toEqual([
      ["Gulshan Traders", 86760],
      ["Faisal Kiryana", 39155],
      ["Madina Store", 21235],
    ]);
  });
});
