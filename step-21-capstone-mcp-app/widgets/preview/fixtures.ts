// Sample tool results for the local preview (npm run dev:widgets) and the screen
// tests, in the exact shape of the real tools' results. Invented data.
import type { Dashboard, MadeOrder, Order, Review, StockPage, StockRow } from "../shared/inventory";

export type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
export interface Fixture {
  label: string;
  widget: string; // the folder under widgets/
  result: ToolResult;
}

// A product whose NAME is an HTML attack. A screen must show these characters as
// text; if one ever rendered it as HTML, an <img> element would appear and its
// onerror would set window.__xss (the preview flags both).
export const HOSTILE_NAME = `<img src=x onerror="window.__xss=1">`;

const row = (code: string, name: string, unit: string, stock: number | null, on_order: number, reorder_level: number, target_level: number): StockRow =>
  ({ code, name, unit, stock, on_order, reorder_level, target_level, status: stock === null ? "not_counted" : stock === 0 ? "out" : stock <= reorder_level ? "low" : "ok" });
const RICE = row("RICE-5", "Basmati Rice 5 kg", "bag", 12, 10, 20, 50);
const ROWS = [
  row("BISCUIT-1", HOSTILE_NAME, "box", 34, 0, 10, 40), row("MATCH-10", "Matches", "pack", 0, 0, 5, 20), row("OIL-1", "Cooking Oil 1 L", "bottle", 60, 0, 24, 96),
  RICE, row("SALT-800", "Salt 800 g", "packet", null, 0, 15, 60), row("SUGAR-1", "Sugar 1 kg", "bag", 75, 0, 30, 100), row("TEA-500", "Black Tea 500 g", "box", 8, 30, 10, 40),
];
export const STOCK: StockPage = { status_filter: null, products: ROWS.slice(0, 4), total: ROWS.length, next_cursor: "RICE-5" };
export const STOCK_NEXT: StockPage = { status_filter: null, products: ROWS.slice(4), total: ROWS.length, next_cursor: null };

export const REVIEW: Review = {
  currency: "PKR",
  suppliers: [
    { supplier: "Clifton Wholesale", delivery_days: 1, min_order: 15000, total: 10900, below_min_order: true, order_key: "preview-key-clifton", lines: [
      { code: "MATCH-10", name: HOSTILE_NAME, unit: "pack", stock: 0, on_order: 0, reorder_level: 5, target_level: 20, order_quantity: 24, packs: 2, pack_size: 12, pack_price: 1200, line_total: 2400 },
      { code: "TEA-500", name: "Black Tea 500 g", unit: "box", stock: 8, on_order: 30, reorder_level: 10, target_level: 40, order_quantity: 10, packs: 1, pack_size: 10, pack_price: 8500, line_total: 8500 },
    ] },
    { supplier: "Indus Grains", delivery_days: 3, min_order: 15000, total: 54000, below_min_order: false, order_key: "preview-key-indus", lines: [
      { code: "RICE-5", name: "Basmati Rice 5 kg", unit: "bag", stock: 12, on_order: 10, reorder_level: 20, target_level: 50, order_quantity: 36, packs: 3, pack_size: 12, pack_price: 18000, line_total: 54000 },
    ] },
  ],
  no_supplier: [{ code: "CANDLE-1", name: "Candles", unit: "box", stock: 2, needed: 18 }],
  already_ordered: [{ code: "SOAP-3", name: "Bath Soap", unit: "pack", stock: 4, on_order: 48 }],
  not_counted: [{ code: "SALT-800", name: "Salt 800 g", unit: "packet" }],
  truncated: false,
};
export const NO_REVIEW: Review = { currency: "PKR", suppliers: [], no_supplier: [], already_ordered: [], not_counted: [], truncated: false };

export const ORDER: Order = {
  number: "PO-0007", supplier: "Indus Grains", status: "approved", note: HOSTILE_NAME, currency: "PKR", total: 36000, min_order: 40000, below_min_order: true,
  created_by: "Sample Staff", created_at: "2026-12-30T00:43:00+05:00", decided_by: "Sample Manager", decided_at: "2026-12-30T09:00:00+05:00",
  lines: [{ code: "RICE-5", name: "Basmati Rice 5 kg", unit: "bag", quantity: 24, packs: 2, pack_size: 12, pack_price: 18000, line_total: 36000, received: 14 }],
};

export const DASHBOARD: Dashboard = {
  products: 7, low: 3, out: 1, not_counted: 1, orders_waiting: 1, orders_on_the_way: 1,
  lowest: [
    { code: "MATCH-10", name: "Matches", unit: "pack", stock: 0, reorder_level: 5 }, { code: "RICE-5", name: "Basmati Rice 5 kg", unit: "bag", stock: 12, reorder_level: 20 },
    { code: "TEA-500", name: "Black Tea 500 g", unit: "box", stock: 8, reorder_level: 10 },
  ],
  stock_value: {
    currency: "PKR", total: 69050, without_price: 1,
    top: [
      { code: "OIL-1", name: "Cooking Oil 1 L", unit: "bottle", stock: 60, value: 33000 }, { code: "RICE-5", name: "Basmati Rice 5 kg", unit: "bag", stock: 12, value: 18000 },
      { code: "SUGAR-1", name: HOSTILE_NAME, unit: "bag", stock: 75, value: 11250 }, { code: "TEA-500", name: "Black Tea 500 g", unit: "box", stock: 8, value: 6800 },
    ],
  },
};
export const STAFF_DASHBOARD: Dashboard = { ...DASHBOARD, stock_value: null };

const result = (data: object, text = "The tool's text answer."): ToolResult => ({ content: [{ type: "text", text }], structuredContent: data as Record<string, unknown> });
const failed = (text: string): ToolResult => ({ isError: true, content: [{ type: "text", text }] });

export const FIXTURES: Record<string, Fixture> = {
  stock: { widget: "stock-table", label: "Stock table: two pages, one product not counted", result: result(STOCK) },
  "stock-empty": { widget: "stock-table", label: "Stock table: nothing matches", result: result({ status_filter: "out", products: [], total: 0, next_cursor: null }) },
  "stock-error": { widget: "stock-table", label: "Stock table: the tool failed", result: failed("The inventory database couldn't answer just now. Nothing was changed. Try again in a minute.") },
  reorder: { widget: "reorder-form", label: "Reorder form: two suppliers", result: result(REVIEW) },
  "reorder-nothing": { widget: "reorder-form", label: "Reorder form: nothing to order", result: result(NO_REVIEW) },
  order: { widget: "purchase-order", label: "Purchase order: approved, part received", result: result(ORDER) },
  "order-waiting": { widget: "purchase-order", label: "Purchase order: waiting", result: result({ ...ORDER, status: "waiting", decided_by: null, decided_at: null, note: null, lines: ORDER.lines.map((l) => ({ ...l, received: 0 })) }) },
  "dashboard-manager": { widget: "stock-dashboard", label: "Dashboard: a manager", result: result(DASHBOARD) },
  "dashboard-staff": { widget: "stock-dashboard", label: "Dashboard: staff (no stock value)", result: result(STAFF_DASHBOARD) },
};

/**
 * The preview's pretend server. Like the real one, it saves one order per
 * idempotency_key. It answers slowly, so a double click can be tried.
 */
export function pretendServer() {
  const saved = new Map<string, Order>();
  return async (tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
    await new Promise((done) => setTimeout(done, 800));
    if (tool === "list_stock") return result(STOCK_NEXT);
    if (tool !== "create_purchase_order") return failed(`The preview has no ${tool}.`);
    const { supplier, lines, idempotency_key } = args as { supplier: string; lines: Array<{ product: string; quantity: number }>; idempotency_key: string };
    const before = saved.get(idempotency_key);
    const group = REVIEW.suppliers.find((g) => g.supplier === supplier)!;
    const made = lines.map(({ product, quantity }) => {
      const { code, name, unit, pack_size, pack_price } = group.lines.find((l) => l.code === product)!;
      return { code, name, unit, pack_size, pack_price, quantity, packs: quantity / pack_size, line_total: (quantity / pack_size) * pack_price, received: 0 };
    });
    const total = made.reduce((sum, l) => sum + l.line_total, 0);
    const order: Order = before ?? { ...ORDER, number: `PO-${String(8 + saved.size).padStart(4, "0")}`, supplier, status: "waiting", note: null, decided_by: null, decided_at: null, lines: made, total, min_order: group.min_order, below_min_order: total < group.min_order };
    saved.set(idempotency_key, order);
    return result({ result: before ? "already_saved" : "saved", order } satisfies MadeOrder);
  };
}
