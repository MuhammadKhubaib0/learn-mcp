// The shape of list_orders' structuredContent (its outputSchema in
// src/server.ts), as the OrdersTable screen and the preview fixtures use it.
// Kept here, not imported from src/, so widget code never pulls in Worker code.
export interface OrderRow {
  order_id: string;
  order_date: string; // YYYY-MM-DD
  customer_id: string;
  customer: string; // UNTRUSTED text from the database: render as text only
  city: string; // untrusted too
  lines: number;
  units: number;
  total_cents: number;
  total_rupees: number;
}

export interface OrdersPage {
  orders: OrderRow[];
  page: { returned: number; total_matching: number; has_more: boolean; next_cursor: string | null };
  filters: { from: string | null; to: string | null; customer_id: string | null; product_id: string | null };
  data_range: { first_order_date: string | null; last_order_date: string | null; orders: number };
}

/** "Rs 12,345.50": the same format as list_orders' text answer. */
export function rupees(value: number): string {
  return `Rs ${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

/** list_orders' arguments for another page: the SAME filters, plus the cursor. */
export function nextPageArguments(page: OrdersPage, limit: number, cursor: string): Record<string, unknown> {
  const args: Record<string, unknown> = { limit, cursor };
  // Only filters that were set; list_orders refuses unknown fields and never
  // takes a company or user (those come from the token on the server).
  for (const [key, value] of Object.entries(page.filters)) if (value !== null) args[key] = value;
  return args;
}
