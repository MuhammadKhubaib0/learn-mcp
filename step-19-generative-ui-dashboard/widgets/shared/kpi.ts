// What the KPI card screen shows for each result it can be given:
// answer_business_question's, view_draft's and get_import_status's
// structuredContent (their outputSchemas in src/server.ts). The tools aren't
// linked to the screen yet; that is step 19's prompt 4.
//
// Every number comes from the server. The only thing counted here is how many
// rows arrived, and when the server cut the list that says "10+", not a total.
// Kept here, not imported from src/, so widget code never pulls in Worker code.
import { rupees } from "./orders";
import type { Cell } from "./sales";

export interface Kpi {
  label: string;
  value: string; // already formatted; may hold UNTRUSTED text: render as text only
}

export interface KpiView {
  title: string;
  note?: string;
  kpis: Kpi[];
  /** The rows behind the numbers, already formatted. Cells are UNTRUSTED text. */
  table?: { columns: Array<{ label: string; num: boolean }>; rows: string[][] };
  footnote?: string;
}

interface QuestionAnswer {
  question: string;
  title: string;
  period: { from: string | null; to: string | null };
  data_range: { first_order_date: string | null; last_order_date: string | null; orders: number };
  rows: Array<Record<string, Cell>>;
  row_count: number;
  truncated: boolean;
}
interface Draft {
  customer_id: string | null;
  customer: string | null;
  city: string | null;
  lines: Array<{ product_id: string; product: string | null; quantity: number; unit_price_rupees: number | null; line_total_rupees: number | null }>;
  estimated_total_rupees: number;
}
interface ImportStatus {
  import_id: string;
  status: "queued" | "running" | "done" | "refused";
  total_rows: number;
  done: number;
  failed: number;
  pending: number;
  refused_reason: string | null;
  failed_rows: Array<{ row: number; reason: string }>;
  more_failed_rows: number;
}

/** The view for a result, or null when it isn't one this screen knows. */
export function toKpiView(data: unknown): KpiView | null {
  if (typeof data !== "object" || data === null) return null;
  if ("question" in data && "rows" in data) return questionView(data as QuestionAnswer);
  if ("draft" in data) return draftView((data as { draft: Draft | null }).draft);
  if ("import_id" in data && "failed_rows" in data) return importView(data as ImportStatus);
  return null;
}

const count = (n: number) => n.toLocaleString("en-US");
const money = (n: number | null) => (n === null ? "–" : rupees(n));

// What one row of each answer is, for the count's label.
const ROWS_ARE: Record<string, string> = {
  monthly_revenue: "Months",
  top_products: "Products",
  best_customers: "Customers",
  revenue_by_category: "Categories",
  revenue_by_city: "Cities",
  repeat_customers: "Customers",
  inactive_customers: "Customers",
  products_not_sold: "Products",
  price_changes: "Products",
};

function questionView(a: QuestionAnswer): KpiView {
  if (a.data_range.orders === 0) return { title: a.title, note: "This company has no sales yet.", kpis: [] };
  const view: KpiView = {
    title: a.title,
    note: `${a.period.from ?? a.data_range.first_order_date} to ${a.period.to ?? a.data_range.last_order_date}`,
    kpis: [],
  };
  if (a.question === "average_order_value") {
    const r = a.rows[0] ?? {};
    view.kpis = [
      { label: "Average order", value: rupees(Number(r.average_order_rupees ?? 0)) },
      { label: "Orders", value: count(Number(r.orders ?? 0)) },
      { label: "Revenue", value: rupees(Number(r.revenue_rupees ?? 0)) },
    ];
    return view;
  }
  view.kpis = [{ label: ROWS_ARE[a.question] ?? "Rows", value: `${count(a.row_count)}${a.truncated ? "+" : ""}` }];
  if (a.truncated) view.footnote = "More match than are listed here. Ask in the chat for a longer list.";
  const first = a.rows[0];
  if (first) {
    // Each *_cents value has a *_rupees twin: show the rupees only.
    const keys = Object.keys(first).filter((k) => !(k.endsWith("_cents") && k.replace(/_cents$/, "_rupees") in first));
    view.table = {
      columns: keys.map((k) => ({ label: heading(k), num: typeof first[k] === "number" })),
      rows: a.rows.map((r) => keys.map((k) => cellText(k, r[k]))),
    };
  }
  return view;
}

/** "last_order_date" -> "Last order date", "customer_id" -> "Customer ID". */
function heading(key: string): string {
  const words = key.replace(/_rupees$/, "").replace(/_id$/, " ID").replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function cellText(key: string, value: Cell | undefined): string {
  if (value === null || value === undefined) return "–";
  if (typeof value !== "number") return value;
  return key.endsWith("_rupees") ? rupees(value) : count(value);
}

function draftView(d: Draft | null): KpiView {
  if (!d) return { title: "Draft order", note: "You have no draft order.", kpis: [] };
  return {
    title: "Draft order",
    note: d.customer_id
      ? `${d.customer ?? "No longer in your company"} (${d.customer_id})${d.city ? `, ${d.city}` : ""}`
      : "No customer chosen yet",
    kpis: [
      { label: "Estimated total", value: rupees(d.estimated_total_rupees) },
      { label: "Products", value: count(d.lines.length) },
    ],
    table: d.lines.length === 0 ? undefined : {
      columns: [{ label: "Product", num: false }, { label: "Quantity", num: true }, { label: "List price", num: true }, { label: "Line", num: true }],
      rows: d.lines.map((l) => [`${l.product ?? "No longer in your company"} (${l.product_id})`, count(l.quantity), money(l.unit_price_rupees), money(l.line_total_rupees)]),
    },
    footnote: "Not an order yet. Each line is charged the list price at the moment the draft is submitted.",
  };
}

const IMPORT_STATUS: Record<ImportStatus["status"], string> = { queued: "Waiting to start", running: "Still running", done: "Finished", refused: "Stopped" };

function importView(s: ImportStatus): KpiView {
  return {
    title: "Order import",
    note: s.refused_reason ? `${IMPORT_STATUS[s.status]}: ${s.refused_reason}` : IMPORT_STATUS[s.status],
    kpis: [
      { label: "Imported", value: `${count(s.done)} of ${count(s.total_rows)}` },
      { label: "Failed", value: count(s.failed) },
      { label: "Waiting", value: count(s.pending) },
    ],
    table: s.failed_rows.length === 0 ? undefined : {
      columns: [{ label: "Row", num: true }, { label: "Why it failed", num: false }],
      rows: s.failed_rows.map((f) => [count(f.row), f.reason]),
    },
    footnote: s.more_failed_rows > 0 ? `${count(s.more_failed_rows)} more failed rows aren't listed.` : undefined,
  };
}
