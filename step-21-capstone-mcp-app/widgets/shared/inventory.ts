// The shapes of the four screens' tool results (their outputSchemas in
// src/server.ts), and the small rules the screens share. Kept here, not imported
// from src/, so screen code never pulls in Worker code.
//
// Every name, unit, supplier and note is UNTRUSTED text that someone typed:
// render it as text only.

export type StockStatus = "not_counted" | "out" | "low" | "ok";
export interface StockRow {
  code: string; name: string; unit: string;
  stock: number | null; // null: not counted yet, which is NOT zero
  on_order: number; reorder_level: number; target_level: number; status: StockStatus;
}
export interface StockPage {
  status_filter: Exclude<StockStatus, "ok"> | null;
  products: StockRow[]; total: number; next_cursor: string | null;
}

export interface Brief { code: string; name: string; unit: string }
export interface ReorderLine extends Brief {
  stock: number; on_order: number; reorder_level: number; target_level: number;
  order_quantity: number; packs: number; pack_size: number; pack_price: number; line_total: number;
}
export interface ReorderGroup {
  supplier: string; delivery_days: number; min_order: number; total: number; below_min_order: boolean;
  order_key: string; // the one idempotency key for the order made from this group
  lines: ReorderLine[];
}
export interface Review {
  currency: string; suppliers: ReorderGroup[];
  no_supplier: Array<Brief & { stock: number; needed: number }>;
  already_ordered: Array<Brief & { stock: number; on_order: number }>;
  not_counted: Brief[]; truncated: boolean;
}

export interface Order {
  number: string; supplier: string; status: "waiting" | "approved" | "cancelled"; note: string | null; currency: string;
  total: number; min_order: number; below_min_order: boolean;
  // The server sends times on the company's clock, so the first 10 characters are the company's date.
  created_by: string; created_at: string; decided_by: string | null; decided_at: string | null;
  lines: Array<Brief & { quantity: number; packs: number; pack_size: number; pack_price: number; line_total: number; received: number }>;
}
export interface MadeOrder { result: "saved" | "already_saved"; order: Order }

export interface Dashboard {
  products: number; low: number; out: number; not_counted: number; orders_waiting: number; orders_on_the_way: number;
  lowest: Array<Brief & { stock: number; reorder_level: number }>;
  stock_value: { currency: string; total: number; without_price: number; top: Array<Brief & { stock: number; value: number }> } | null; // null for staff
}

/** The same format as the tools' text answers: "PKR 12,345.50". */
export const money = (amount: number, currency: string) =>
  `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

export const NOT_COUNTED = "Not counted yet";
export const stockText = (p: { stock: number | null; unit: string }) => (p.stock === null ? NOT_COUNTED : `${p.stock} ${p.unit}`);
export const STATUS_TEXT: Record<StockStatus, string> = { not_counted: "Count it first", out: "None left", low: "Low", ok: "OK" };

export const MAX_ORDER_LINES = 30; // create_purchase_order's limits, so the form
const MAX_UNITS = 1_000_000; //      can't build an order the server will refuse

/** The form starts from the server's packs. Past 30 products the rest start at 0. */
export const startPacks = (g: ReorderGroup): number[] => g.lines.map((l, i) => (i < MAX_ORDER_LINES ? l.packs : 0));

/** What is wrong with the packs the person chose, or null. An empty box is NaN. */
export function packsProblem(g: ReorderGroup, packs: number[]): string | null {
  if (packs.some((n) => !Number.isInteger(n) || n < 0)) return "Use whole packs. 0 leaves a product out.";
  if (g.lines.some((l, i) => packs[i]! * l.pack_size > MAX_UNITS)) return "That is too many packs.";
  const chosen = packs.filter((n) => n > 0).length;
  if (chosen === 0) return "Choose at least one pack.";
  if (chosen > MAX_ORDER_LINES) return `One order holds at most ${MAX_ORDER_LINES} products. Set the others to 0 and order them next time.`;
  return null;
}

export const orderTotal = (g: ReorderGroup, packs: number[]) =>
  Math.round(g.lines.reduce((sum, l, i) => sum + (packs[i]! > 0 ? packs[i]! * l.pack_price : 0), 0) * 100) / 100;

/**
 * create_purchase_order's arguments. Only the supplier, the products with their
 * quantities and the group's key: never a price, a company or a person. The
 * server takes those from the database and the signed-in token.
 */
export function orderArguments(g: ReorderGroup, packs: number[]) {
  return {
    supplier: g.supplier,
    lines: g.lines.map((l, i) => ({ product: l.code, quantity: packs[i]! * l.pack_size })).filter((l) => l.quantity > 0),
    idempotency_key: g.order_key,
  };
}
