// Step 17, prompt 3: the widgets' shared helpers, on their own (offline, runs
// in CI).
//
// Why: the screens build tool arguments and show totals with these functions.
// order-form.test.ts and orders-table.test.ts use two of them through the
// server, but only on a happy path and only with Neon. These tests pin their
// edges without a database: what the arguments may and may not carry, how a
// total is estimated, how money is shown, and how rows become bars.

import { describe, expect, it } from "vitest";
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
