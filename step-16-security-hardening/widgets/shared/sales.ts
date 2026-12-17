// The shape of get_sales_summary's structuredContent (its outputSchema in
// src/server.ts), and how the SalesChart screen turns its rows into bars.
// Kept here, not imported from src/, so widget code never pulls in Worker code.
export type Cell = string | number | null;

export interface SalesSummary {
  group_by: "month" | "product" | "customer";
  title: string;
  period: { from: string | null; to: string | null };
  data_range: { first_order_date: string | null; last_order_date: string | null; orders: number };
  totals: { orders: number; revenue_cents: number; revenue_rupees: number; average_order_cents: number; average_order_rupees: number };
  rows: Array<Record<string, Cell>>;
  row_count: number;
  truncated: boolean;
  rest: { groups: "more than shown"; revenue_cents: number; revenue_rupees: number } | null;
}

export interface Bar {
  key: string;
  label: string; // UNTRUSTED (product and customer names): render as text only
  sub: string; // an ID, a category or a city: untrusted too
  detail: string; // the extra numbers for the tooltip line and the table
  rupees: number;
  rest: boolean; // "everything else", drawn grey so it isn't read as one group
}

const text = (v: Cell | undefined) => (v === null || v === undefined ? "" : String(v));
const num = (v: Cell | undefined) => (typeof v === "number" ? v : Number(v ?? 0));

/** One bar per row, in the server's order (months by date, others by revenue), plus "rest". */
export function toBars(s: SalesSummary): Bar[] {
  const bars: Bar[] = s.rows.map((r, i) => {
    switch (s.group_by) {
      case "month":
        return { key: `m${i}`, label: text(r.month), sub: "", detail: `${num(r.orders)} orders`, rupees: num(r.revenue_rupees), rest: false };
      case "product":
        return { key: `p${i}`, label: text(r.product), sub: `${text(r.product_id)} · ${text(r.category)}`, detail: `${num(r.units_sold)} units sold`, rupees: num(r.revenue_rupees), rest: false };
      case "customer":
        return { key: `c${i}`, label: text(r.customer), sub: `${text(r.customer_id)} · ${text(r.city)}`, detail: `${num(r.orders)} orders`, rupees: num(r.revenue_rupees), rest: false };
    }
  });
  if (s.rest && s.rest.revenue_rupees > 0) {
    bars.push({ key: "rest", label: "Everything else", sub: `${s.group_by}s past the limit`, detail: "summed together", rupees: s.rest.revenue_rupees, rest: true });
  }
  return bars;
}
