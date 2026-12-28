// Sample tool results for the local preview (npm run dev:widgets). They have
// the exact shape of the real tools' results (text + structuredContent), so a
// widget behaves here as it will in Claude or ChatGPT. No real data.
import type { OrderRow, OrdersPage } from "../shared/orders";
import type { SalesSummary } from "../shared/sales";
import type { CreatedOrder, OrderFormData } from "../shared/order-form";

// A customer whose NAME is an HTML attack. The table must show these characters
// as text; if any widget ever rendered it as HTML, an <img> element would appear
// and its onerror would set window.__xss (the preview flags both).
export const HOSTILE_NAME = `<img src=x onerror="window.__xss=1">`;

type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

function order(n: number, customer: string, city: string): OrderRow {
  const cents = 1_250_000 + n * 37_500;
  return {
    order_id: `SO-${String(200 - n).padStart(4, "0")}`,
    order_date: `2026-11-${String(28 - (n % 27)).padStart(2, "0")}`,
    customer_id: `C${String((n % 9) + 1).padStart(3, "0")}`,
    customer,
    city,
    lines: (n % 4) + 1,
    units: 3 + n * 2,
    total_cents: cents,
    total_rupees: cents / 100,
  };
}

const RANGE = { first_order_date: "2026-01-04", last_order_date: "2026-11-28", orders: 45 };
const NO_FILTERS = { from: null, to: null, customer_id: null, product_id: null };

function page(orders: OrderRow[], total: number, nextCursor: string | null): OrdersPage {
  return { orders, page: { returned: orders.length, total_matching: total, has_more: nextCursor !== null, next_cursor: nextCursor }, filters: NO_FILTERS, data_range: RANGE };
}

function asResult(p: OrdersPage, text: string): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: p as unknown as Record<string, unknown> };
}

const names: Array<[string, string]> = [
  ["Al-Noor Traders", "Karachi"],
  [HOSTILE_NAME, "Lahore"],
  ["Green Valley Superstore", "Rawalpindi"],
  ["Madina Store", "Lahore"],
  ["Khyber Cash & Carry", "Peshawar"],
];

// Three pages of 5 (15 of 15 orders), so Next and Previous can be tried.
export const ORDER_PAGES: OrdersPage[] = [0, 1, 2].map((p) =>
  page(
    Array.from({ length: 5 }, (_, i) => order(p * 5 + i, names[i]![0], names[i]![1])),
    15,
    p < 2 ? `preview-cursor-${p + 1}` : null,
  ),
);

export const FIXTURES: Record<string, { widget: string; label: string; result: ToolResult }> = {
  "orders-page-1": { widget: "orders-table", label: "Orders: first page (with a hostile customer name)", result: asResult(ORDER_PAGES[0]!, "5 of 15 orders…") },
  "orders-no-match": { widget: "orders-table", label: "Orders: nothing matches the filters", result: asResult(page([], 0, null), "No orders match these filters.") },
  "orders-no-data": { widget: "orders-table", label: "Orders: company has no orders", result: asResult({ ...page([], 0, null), data_range: { first_order_date: null, last_order_date: null, orders: 0 } }, "This company has no orders yet.") },
  "orders-error": { widget: "orders-table", label: "Orders: the tool failed", result: { isError: true, content: [{ type: "text", text: "The sales database can't be reached just now, so nothing was run. Try again in a minute." }] } },
  "hello": {
    widget: "hello",
    label: "Hello (whoami)",
    result: {
      content: [{ type: "text", text: "Signed in as Sample User (sample@example.com), admin of Sample Co (shared tier)." }],
      structuredContent: { userId: "u1", name: HOSTILE_NAME, email: "sample@example.com", orgId: "o1", company: "Sample Co", role: "admin", tier: "shared" },
    },
  },
};

/** What the preview's pretend server answers when a widget calls list_orders again. */
export function previewListOrders(args: Record<string, unknown>): ToolResult {
  const at = { "preview-cursor-1": 1, "preview-cursor-2": 2 }[String(args.cursor)];
  if (at === undefined) return { isError: true, content: [{ type: "text", text: "That cursor isn't one list_orders gave out." }] };
  return asResult(ORDER_PAGES[at]!, `Page ${at + 1}`);
}

// ---- SalesChart (get_sales_summary) ----

const TOTALS = { orders: 45, revenue_cents: 61_284_500, revenue_rupees: 612_845, average_order_cents: 1_361_878, average_order_rupees: 13_618.78 };
function summary(s: Partial<SalesSummary> & Pick<SalesSummary, "group_by" | "title" | "rows">): SalesSummary {
  return { period: { from: null, to: null }, data_range: RANGE, totals: TOTALS, row_count: s.rows.length, truncated: false, rest: null, ...s };
}
const MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month, i) => {
  const cents = [8_420_000, 9_115_500, 7_302_000, 11_940_000, 12_260_500, 12_246_500][i]!;
  return { month, orders: [6, 7, 6, 8, 9, 9][i]!, revenue_cents: cents, revenue_rupees: cents / 100 };
});
const PRODUCTS = [
  ["P007", "Basmati Rice 25 kg", "Grocery", 210, 17_850_000],
  ["P003", HOSTILE_NAME, "Grocery", 160, 9_600_000],
  ["P011", "Cooking Oil 5 L", "Grocery", 140, 8_960_000],
  ["P002", "Detergent Powder 4 kg", "Household", 95, 4_275_000],
  ["P015", "Steel Cooking Pot, extra large family size", "Kitchen", 22, 3_960_000],
].map(([product_id, product, category, units_sold, cents]) => ({ product_id, product, category, units_sold, revenue_cents: cents, revenue_rupees: (cents as number) / 100 }));
const CUSTOMERS = names.map(([customer, city], i) => {
  const cents = [21_400_000, 15_250_000, 11_020_000, 8_890_000, 4_724_500][i]!;
  return { customer_id: `C00${i + 1}`, customer, city, orders: [14, 11, 9, 7, 4][i]!, revenue_cents: cents, revenue_rupees: cents / 100 };
});

function salesResult(s: SalesSummary, text: string): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: s as unknown as Record<string, unknown> };
}

// ---- OrderForm (open_order_form, then create_order from the widget) ----

export const FORM: OrderFormData = {
  customers: names.map(([name, city], i) => ({ customer_id: `C00${i + 1}`, name, city })),
  products: [
    { product_id: "P002", name: "Detergent Powder 4 kg", category: "Household", list_price_cents: 45_000 },
    { product_id: "P003", name: HOSTILE_NAME, category: "Grocery", list_price_cents: 60_000 },
    { product_id: "P007", name: "Basmati Rice 25 kg", category: "Grocery", list_price_cents: 85_000 },
    { product_id: "P011", name: "Cooking Oil 5 L", category: "Grocery", list_price_cents: 64_000 },
  ].map((p) => ({ ...p, list_price_rupees: p.list_price_cents / 100 })),
  more: { customers: 0, products: 0 },
};

// ---- KpiCard (answer_business_question, view_draft, get_import_status) ----

function sample(structuredContent: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: "Sample result." }], structuredContent };
}
const ANSWER = { period: { from: "2026-09-01", to: null }, data_range: RANGE, truncated: false };

// ---- TaskStatus (get_report_status) ----

const REPORT = {
  report_id: "sample-report", from_month: "2026-01", to_month: "2026-12", status: "published", reason: null,
  report: {
    orders: 45,
    total_cents: 61_284_500,
    by_month: MONTHS.map((m) => ({ month: m.month, orders: m.orders, total_cents: m.revenue_cents })),
    top_products: PRODUCTS.map((p) => ({ product_id: String(p.product_id), name: String(p.product), quantity: Number(p.units_sold), total_cents: Number(p.revenue_cents) })),
    top_customers: CUSTOMERS.map((c) => ({ customer_id: c.customer_id, name: c.customer, orders: c.orders, total_cents: c.revenue_cents })),
  },
};

/** How the preview's pretend create_order answers, chosen by the fixture. */
export type CreateMode = "ok" | "not-found" | "error" | "timeout-then-ok";

export const FIXTURES_MORE: Record<string, { widget: string; label: string; result: ToolResult; createMode?: CreateMode }> = {
  "sales-month": { widget: "sales-chart", label: "Sales: by month", result: salesResult(summary({ group_by: "month", title: "Revenue and orders per month", rows: MONTHS }), "Revenue and orders per month…") },
  "sales-product": {
    widget: "sales-chart",
    label: "Sales: by product, with 'everything else' (hostile product name)",
    result: salesResult(summary({ group_by: "product", title: "Best-selling products by revenue", rows: PRODUCTS, truncated: true, rest: { groups: "more than shown", revenue_cents: 16_639_500, revenue_rupees: 166_395 } }), "Best-selling products…"),
  },
  "sales-customer": { widget: "sales-chart", label: "Sales: by customer (hostile customer name)", result: salesResult(summary({ group_by: "customer", title: "Customers who spent the most", rows: CUSTOMERS }), "Customers who spent the most…") },
  "sales-empty-period": {
    widget: "sales-chart",
    label: "Sales: no sales in the period",
    result: salesResult(summary({ group_by: "month", title: "Revenue and orders per month", rows: [], period: { from: "2025-01-01", to: "2025-03-31" }, totals: { orders: 0, revenue_cents: 0, revenue_rupees: 0, average_order_cents: 0, average_order_rupees: 0 } }), "No sales in this period."),
  },
  "sales-no-data": {
    widget: "sales-chart",
    label: "Sales: company has no sales",
    result: salesResult(summary({ group_by: "month", title: "Revenue and orders per month", rows: [], data_range: { first_order_date: null, last_order_date: null, orders: 0 } }), "Your company has no sales data yet."),
  },
  "sales-error": { widget: "sales-chart", label: "Sales: the tool failed", result: { isError: true, content: [{ type: "text", text: "The sales database can't be reached just now, so nothing was run. Try again in a minute." }] } },

  "kpi-average": { widget: "kpi-card", label: "KPI card: average order", result: sample({ ...ANSWER, question: "average_order_value", title: "Number of orders, revenue and average order value", rows: [{ orders: 9, revenue_cents: 12_246_500, revenue_rupees: 122_465, average_order_cents: 1_360_722, average_order_rupees: 13_607.22 }], row_count: 1 }) },
  "kpi-inactive": { widget: "kpi-card", label: "KPI card: inactive customers, list cut (hostile customer name)", result: sample({ ...ANSWER, question: "inactive_customers", title: "Customers with no orders in the period", truncated: true, rows: CUSTOMERS.slice(0, 3).map((c, i) => ({ customer_id: c.customer_id, customer: c.customer, city: c.city, last_order_date: i === 0 ? null : `2026-08-1${i}` })), row_count: 3 }) },
  "kpi-draft": { widget: "kpi-card", label: "KPI card: draft order (hostile product name)", result: sample({ draft: { draft_id: "d1", customer_id: "C003", customer: "Madina Store", city: "Lahore", lines: [{ product_id: "P003", product: HOSTILE_NAME, quantity: 5, unit_price_rupees: 600, line_total_rupees: 3000 }, { product_id: "P099", product: null, quantity: 1, unit_price_rupees: null, line_total_rupees: null }], estimated_total_rupees: 3000 } }) },
  "kpi-no-draft": { widget: "kpi-card", label: "KPI card: no draft order", result: sample({ draft: null }) },
  "kpi-import": { widget: "kpi-card", label: "KPI card: import with failed rows", result: sample({ import_id: "i1", status: "running", total_rows: 40, done: 30, failed: 2, pending: 8, refused_reason: null, failed_rows: [{ row: 4, reason: "No customer C999 in your company." }, { row: 9, reason: HOSTILE_NAME }], more_failed_rows: 0 }) },

  "plan-free": { widget: "plan-card", label: "Plan: Free, nearly used up", result: sample({ plan: "free", plan_name: "Free", month: "2026-12", used: 97, monthly_calls: 100, left: 3, resets_at: "2027-01-01T00:00:00.000Z" }) },
  "plan-limit": { widget: "plan-card", label: "Plan: Pro, limit reached", result: sample({ plan: "pro", plan_name: "Pro", month: "2026-12", used: 2000, monthly_calls: 2000, left: 0, resets_at: "2027-01-01T00:00:00.000Z" }) },

  "report-published": { widget: "task-status", label: "Report: published (hostile names)", result: sample(REPORT) },
  "report-approval": { widget: "task-status", label: "Report: waiting for approval", result: sample({ ...REPORT, status: "awaiting_approval" }) },
  "report-refused": { widget: "task-status", label: "Report: refused, with a reason", result: sample({ ...REPORT, status: "refused", reason: "The person who approved this report is no longer an admin of the company, so it was not published.", report: null }) },

  "form-create-ok": { widget: "order-form", label: "Order form: create succeeds (hostile names)", result: { content: [{ type: "text", text: "Order form opened." }], structuredContent: FORM as unknown as Record<string, unknown> }, createMode: "ok" },
  "form-create-not-found": { widget: "order-form", label: "Order form: create says customer not found", result: { content: [{ type: "text", text: "Order form opened." }], structuredContent: FORM as unknown as Record<string, unknown> }, createMode: "not-found" },
  "form-create-error": { widget: "order-form", label: "Order form: create fails (database)", result: { content: [{ type: "text", text: "Order form opened." }], structuredContent: FORM as unknown as Record<string, unknown> }, createMode: "error" },
  "form-create-timeout": { widget: "order-form", label: "Order form: first create times out, retry returns the same order", result: { content: [{ type: "text", text: "Order form opened." }], structuredContent: FORM as unknown as Record<string, unknown> }, createMode: "timeout-then-ok" },
  "form-no-data": { widget: "order-form", label: "Order form: company has no customers or products", result: { content: [{ type: "text", text: "Your company has no customers or no products yet." }], structuredContent: { customers: [], products: [], more: { customers: 0, products: 0 } } } },
  "form-error": { widget: "order-form", label: "Order form: the tool failed", result: { isError: true, content: [{ type: "text", text: "The sales database can't be reached just now, so nothing was run. Try again in a minute." }] } },
};

/**
 * The preview's pretend create_order. It behaves like the real one where the
 * widget can tell: unknown fields are refused, prices come from ITS product
 * list (never from the arguments), and the same idempotency_key returns the
 * same order (replayed) instead of a second one.
 */
export function previewCreateOrder(mode: CreateMode) {
  const byKey = new Map<string, CreatedOrder>();
  let calls = 0;
  return (args: Record<string, unknown>): ToolResult => {
    calls += 1;
    const extra = Object.keys(args).filter((k) => !["customer_id", "items", "order_date", "idempotency_key"].includes(k));
    if (extra.length) return { isError: true, content: [{ type: "text", text: `Unknown field(s): ${extra.join(", ")}.` }] };
    if (mode === "not-found") return { isError: true, content: [{ type: "text", text: `No customer ${String(args.customer_id)} in your company. Nothing was saved.` }] };
    if (mode === "error") return { isError: true, content: [{ type: "text", text: "The sales database can't be reached just now. Nothing was changed. Try again in a minute." }] };
    const key = String(args.idempotency_key);
    const seen = byKey.get(key);
    if (seen) return { content: [{ type: "text", text: `Order ${seen.order.order_id} already existed for this idempotency_key.` }], structuredContent: { ...seen, replayed: true } as unknown as Record<string, unknown> };
    const customer = FORM.customers.find((c) => c.customer_id === args.customer_id)!;
    const lines = (args.items as Array<{ product_id: string; quantity: number }>).map((i) => {
      const p = FORM.products.find((x) => x.product_id === i.product_id)!;
      return { product_id: p.product_id, product: p.name, quantity: i.quantity, unit_price_rupees: p.list_price_rupees, line_total_rupees: p.list_price_rupees * i.quantity };
    });
    const created: CreatedOrder = {
      order: { order_id: "SO-0201", order_date: "2026-12-09", customer_id: customer.customer_id, customer: customer.name, city: customer.city, lines, total_rupees: lines.reduce((s, l) => s + l.line_total_rupees, 0) },
      replayed: false,
    };
    byKey.set(key, created);
    // The first call of "timeout-then-ok" saves the order but the answer is lost.
    if (mode === "timeout-then-ok" && calls === 1) throw new Error("Request timed out");
    return { content: [{ type: "text", text: `Created order ${created.order.order_id}.` }], structuredContent: created as unknown as Record<string, unknown> };
  };
}
