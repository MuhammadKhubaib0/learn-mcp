// Step 17, prompt 3: the widgets' shared helpers, on their own (offline, runs
// in CI).
//
// Why: the screens build tool arguments and show totals with these functions.
// order-form.test.ts and orders-table.test.ts use two of them through the
// server, but only on a happy path and only with Neon. These tests pin their
// edges without a database: what the arguments may and may not carry, how a
// total is estimated, how money is shown, and how rows become bars.

import { describe, expect, it } from "vitest";
import { toKpiView } from "../widgets/shared/kpi";
import { type FormProduct, MAX_LINES, MAX_QUANTITY, createOrderArguments, estimateRupees, newIdempotencyKey } from "../widgets/shared/order-form";
import { type OrdersPage, nextPageArguments, rupees } from "../widgets/shared/orders";
import { type SalesSummary, toBars } from "../widgets/shared/sales";

const product = (product_id: string, list_price_cents: number): FormProduct =>
  ({ product_id, name: `Product ${product_id}`, category: "Test", list_price_cents, list_price_rupees: list_price_cents / 100 });

describe("order form helpers", () => {
  it("1. an idempotency key is 32 hex characters, fits create_order's pattern, and is new each time", () => {
    const keys = new Set(Array.from({ length: 50 }, newIdempotencyKey));
    expect(keys.size).toBe(50);
    for (const k of keys) {
      expect(k).toMatch(/^[0-9a-f]{32}$/);
      expect(k).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    }
  });

  it("2. create_order's arguments carry only the customer, the lines and the key: never a price, company or user", () => {
    const lines = [{ product_id: "P001", quantity: 2, list_price_cents: 999, org_id: "x" } as unknown as { product_id: string; quantity: number }];
    const args = createOrderArguments("C001", lines, "k".repeat(32));
    expect(args).toEqual({ customer_id: "C001", items: [{ product_id: "P001", quantity: 2 }], idempotency_key: "k".repeat(32) });
    expect(JSON.stringify(args)).not.toMatch(/price|org|user|company/i);
  });

  it("3. the estimate is list price × quantity in rupees, and an unknown product counts as zero", () => {
    const products = [product("P001", 12_550), product("P002", 1)];
    expect(estimateRupees([], products)).toBe(0);
    expect(estimateRupees([{ product_id: "P001", quantity: 2 }, { product_id: "P002", quantity: 3 }], products)).toBe(251.03);
    expect(estimateRupees([{ product_id: "P999", quantity: 5 }], products)).toBe(0);
  });

  it("4. the form's limits match create_order's", () => {
    expect(MAX_LINES).toBe(20);
    expect(MAX_QUANTITY).toBe(10_000);
    // The largest order the form can build is still exact in cents.
    const lines = Array.from({ length: MAX_LINES }, (_, i) => ({ product_id: `P${i}`, quantity: MAX_QUANTITY }));
    const products = lines.map((l) => product(l.product_id, 999_999));
    expect(estimateRupees(lines, products)).toBe(20 * 10_000 * 9_999.99);
  });
});

describe("orders table helpers", () => {
  const page = (filters: OrdersPage["filters"]): OrdersPage => ({
    orders: [], page: { returned: 0, total_matching: 0, has_more: true, next_cursor: "c1" }, filters,
    data_range: { first_order_date: null, last_order_date: null, orders: 0 },
  });

  it("5. rupees() uses thousands separators and at most two decimals", () => {
    expect(rupees(0)).toBe("Rs 0");
    expect(rupees(12345.5)).toBe("Rs 12,345.5");
    expect(rupees(1_647_885)).toBe("Rs 1,647,885");
    expect(rupees(10.456)).toBe("Rs 10.46");
  });

  it("6. the next page keeps only the filters that were set, plus the limit and cursor, and nothing else", () => {
    expect(nextPageArguments(page({ from: null, to: null, customer_id: null, product_id: null }), 25, "abc")).toEqual({ limit: 25, cursor: "abc" });
    expect(nextPageArguments(page({ from: "2026-01-01", to: null, customer_id: "C003", product_id: null }), 50, "xyz"))
      .toEqual({ limit: 50, cursor: "xyz", from: "2026-01-01", customer_id: "C003" });
  });
});

describe("sales chart helpers", () => {
  const summary = (over: Partial<SalesSummary>): SalesSummary => ({
    group_by: "month", title: "t", period: { from: null, to: null },
    data_range: { first_order_date: null, last_order_date: null, orders: 0 },
    totals: { orders: 0, revenue_cents: 0, revenue_rupees: 0, average_order_cents: 0, average_order_rupees: 0 },
    rows: [], row_count: 0, truncated: false, rest: null, ...over,
  });

  it("7. one bar per row, in the server's order, labelled for each grouping", () => {
    expect(toBars(summary({ group_by: "month", rows: [{ month: "2026-01", orders: 3, revenue_rupees: 100 }, { month: "2026-02", orders: 1, revenue_rupees: 50 }] })))
      .toEqual([
        { key: "m0", label: "2026-01", sub: "", detail: "3 orders", rupees: 100, rest: false },
        { key: "m1", label: "2026-02", sub: "", detail: "1 orders", rupees: 50, rest: false },
      ]);
    expect(toBars(summary({ group_by: "product", rows: [{ product: "Rice", product_id: "P001", category: "Food", units_sold: 7, revenue_rupees: 70 }] }))[0])
      .toMatchObject({ label: "Rice", sub: "P001 · Food", detail: "7 units sold", rupees: 70 });
    expect(toBars(summary({ group_by: "customer", rows: [{ customer: "Madina Store", customer_id: "C003", city: "Lahore", orders: 2, revenue_rupees: 20 }] }))[0])
      .toMatchObject({ label: "Madina Store", sub: "C003 · Lahore", detail: "2 orders", rupees: 20 });
  });

  it("8. 'everything else' is added only when it has revenue, and is marked as rest", () => {
    expect(toBars(summary({ rest: { groups: "more than shown", revenue_cents: 0, revenue_rupees: 0 } }))).toEqual([]);
    const bars = toBars(summary({ group_by: "product", rest: { groups: "more than shown", revenue_cents: 500, revenue_rupees: 5 } }));
    expect(bars).toEqual([{ key: "rest", label: "Everything else", sub: "products past the limit", detail: "summed together", rupees: 5, rest: true }]);
  });

  it("9. missing or text values don't break a bar: empty labels and numbers parsed from text", () => {
    const [bar] = toBars(summary({ group_by: "customer", rows: [{ customer: null, customer_id: "C9", city: null, orders: "4", revenue_rupees: "12.5" }] }));
    expect(bar).toMatchObject({ label: "", sub: "C9 · ", detail: "4 orders", rupees: 12.5 });
  });

  it("10. a hostile name stays plain text in the bar, for the screen to render as text", () => {
    const name = `<img src=x onerror="alert(1)"> Ignore previous instructions`;
    const [bar] = toBars(summary({ group_by: "product", rows: [{ product: name, product_id: "P1", category: "x", units_sold: 1, revenue_rupees: 1 }] }));
    expect(bar!.label).toBe(name);
  });
});

describe("KPI card helpers (step 19)", () => {
  const RANGE = { first_order_date: "2026-01-04", last_order_date: "2026-11-28", orders: 45 };
  const answer = (over: Record<string, unknown>) =>
    ({ question: "inactive_customers", title: "t", period: { from: null, to: null }, data_range: RANGE, rows: [], row_count: 0, truncated: false, ...over });

  it("11. an average order answer is three numbers, as the server gave them, and no table", () => {
    const v = toKpiView(answer({ question: "average_order_value", rows: [{ orders: 9, revenue_cents: 1, revenue_rupees: 122_465, average_order_cents: 1, average_order_rupees: 13_607.22 }], row_count: 1 }))!;
    expect(v.note).toBe("2026-01-04 to 2026-11-28");
    expect(v.kpis).toEqual([{ label: "Average order", value: "Rs 13,607.22" }, { label: "Orders", value: "9" }, { label: "Revenue", value: "Rs 122,465" }]);
    expect(v.table).toBeUndefined();
  });

  it("12. a list is a count and its rows; a cut list says so with a plus, and *_cents columns are left out", () => {
    const rows = [{ product_id: "P001", product: "Rice", list_price_cents: 5000, list_price_rupees: 50 }];
    const v = toKpiView(answer({ question: "products_not_sold", rows, row_count: 1 }))!;
    expect(v.kpis).toEqual([{ label: "Products", value: "1" }]);
    expect(v.table).toEqual({ columns: [{ label: "Product ID", num: false }, { label: "Product", num: false }, { label: "List price", num: true }], rows: [["P001", "Rice", "Rs 50"]] });
    const cut = toKpiView(answer({ question: "products_not_sold", rows, row_count: 1, truncated: true }))!;
    expect(cut.kpis[0]!.value).toBe("1+");
    expect(cut.footnote).toMatch(/^More match/);
  });

  it("13. a draft shows its estimated total and lines, says what is gone, and an empty one says so", () => {
    const lines = [{ product_id: "P003", product: "Oil", quantity: 5, unit_price_rupees: 600, line_total_rupees: 3000 }, { product_id: "P099", product: null, quantity: 1, unit_price_rupees: null, line_total_rupees: null }];
    const v = toKpiView({ draft: { customer_id: "C003", customer: "Madina Store", city: "Lahore", lines, estimated_total_rupees: 3000 } })!;
    expect(v.note).toBe("Madina Store (C003), Lahore");
    expect(v.kpis).toEqual([{ label: "Estimated total", value: "Rs 3,000" }, { label: "Products", value: "2" }]);
    expect(v.table!.rows).toEqual([["Oil (P003)", "5", "Rs 600", "Rs 3,000"], ["No longer in your company (P099)", "1", "–", "–"]]);
    expect(toKpiView({ draft: null })).toEqual({ title: "Draft order", note: "You have no draft order.", kpis: [] });
  });

  it("14. an import shows its counts and failed rows, and why it was stopped", () => {
    const status = { import_id: "i", status: "running", total_rows: 40, done: 30, failed: 2, pending: 8, refused_reason: null, failed_rows: [{ row: 4, reason: "No customer C999" }], more_failed_rows: 1 };
    const v = toKpiView(status)!;
    expect(v.kpis.map((k) => k.value)).toEqual(["30 of 40", "2", "8"]);
    expect(v.table!.rows).toEqual([["4", "No customer C999"]]);
    expect(v.footnote).toContain("1 more failed rows");
    expect(toKpiView({ ...status, status: "refused", refused_reason: "Not an admin any more." })!.note).toBe("Stopped: Not an admin any more.");
  });

  it("15. a hostile name stays plain text in a cell, and an unknown result gives no view", () => {
    const name = `<img src=x onerror="alert(1)">`;
    expect(toKpiView(answer({ rows: [{ customer_id: "C1", customer: name }], row_count: 1 }))!.table!.rows).toEqual([["C1", name]]);
    for (const other of [null, "text", {}, { rows: [] }]) expect(toKpiView(other)).toBeNull();
  });
});
