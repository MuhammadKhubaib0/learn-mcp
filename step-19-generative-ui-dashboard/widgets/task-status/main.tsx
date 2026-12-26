// TaskStatus (step 14): where a sales report stands, then the finished report.
//
// Opened by get_report_status and by generate_sales_report (both its plain
// result and, in a client with Tasks, the completed task's result). All three
// carry the same fields, so one screen reads them all.
//
// Display only, and data only from the tool result: it calls no tool back,
// fetches nothing, and keeps no state between results. To see newer progress,
// the user asks again ("how is the report going?") and the new result redraws it.
//
// Untrusted text: product and customer names and reasons are React text.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useToolResult } from "../shared/useToolResult";
import { rupees } from "../shared/orders";
import "../shared/base.css";
import "./task-status.css";

interface Report {
  orders: number;
  total_cents: number;
  by_month: Array<{ month: string; orders: number; total_cents: number }>;
  top_products: Array<{ product_id: string; name: string; quantity: number; total_cents: number }>;
  top_customers: Array<{ customer_id: string; name: string; orders: number; total_cents: number }>;
}
interface ReportState {
  report_id: string;
  status: string;
  from_month?: string;
  to_month?: string;
  year?: number;
  current_step?: string;
  reason?: string | null;
  report?: Report | null;
}

// The path a report takes. A period over a year adds the size question first.
const STEPS = [
  { key: "confirm", label: "Size confirmed", statuses: ["awaiting_confirmation"] },
  { key: "build", label: "Built", statuses: ["running"] },
  { key: "approve", label: "Approved", statuses: ["awaiting_approval"] },
  { key: "publish", label: "Published", statuses: ["published"] },
] as const;

const HEADLINES: Record<string, string> = {
  running: "Being built…",
  awaiting_confirmation: "Waiting for the person who started it to confirm its size",
  awaiting_approval: "Built; waiting for a company admin to approve it",
  published: "Published",
  refused: "Not published",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};

const cents = (c: number) => rupees(c / 100);
/** Months from "YYYY-MM" to "YYYY-MM", both included. */
const monthsBetween = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;

function TaskStatus() {
  const { state } = useToolResult<ReportState>("StockroomTaskStatus");
  if (state.status === "connecting" || state.status === "waiting") return <p className="muted">Loading the report…</p>;
  if (state.status === "error") return <p className="error" role="alert">{state.message}</p>;
  return <ReportView r={state.data} />;
}

function ReportView({ r }: { r: ReportState }) {
  const period = r.from_month && r.to_month ? (r.from_month === r.to_month ? r.from_month : `${r.from_month} to ${r.to_month}`) : String(r.year ?? "");
  const ended = ["refused", "expired", "failed", "cancelled"].includes(r.status);
  // The size question only exists for a period over 12 months.
  const months = r.from_month && r.to_month ? monthsBetween(r.from_month, r.to_month) : 12;
  const steps = STEPS.filter((s) => s.key !== "confirm" || months > 12);
  const nowIndex = steps.findIndex((s) => (s.statuses as readonly string[]).includes(r.status));
  const doneUpTo = r.status === "published" ? steps.length : nowIndex;
  return (
    <section aria-label={`Sales report ${period}`}>
      <h1 className="title">Sales report {period}</h1>
      <p className="muted sub" role="status">
        {HEADLINES[r.status] ?? r.status}
        {ended && r.reason ? `: ${r.reason}` : ""}
      </p>
      {!ended && (
        <ol className="steps" aria-label="Progress">
          {steps.map((s, i) => (
            <li key={s.key} className={i < doneUpTo ? "done" : i === nowIndex ? "now" : ""} aria-current={i === nowIndex ? "step" : undefined}>
              {s.label}
            </li>
          ))}
        </ol>
      )}
      {r.report && <Totals report={r.report} />}
      <p className="muted">Report {r.report_id}</p>
    </section>
  );
}

function Totals({ report }: { report: Report }) {
  const max = Math.max(...report.by_month.map((m) => m.total_cents), 1);
  return (
    <>
      <dl className="tiles">
        <div>
          <dt>Revenue</dt>
          <dd>{cents(report.total_cents)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>{report.orders.toLocaleString("en-US")}</dd>
        </div>
      </dl>
      <ul className="months" aria-label="Revenue by month">
        {report.by_month.map((m) => (
          <li key={m.month} aria-label={`${m.month}: ${cents(m.total_cents)}, ${m.orders} orders`}>
            <span>{m.month}</span>
            <span className="track">
              <span className="fill" style={{ width: `${(m.total_cents / max) * 100}%` }} />
            </span>
            <span>{cents(m.total_cents)}</span>
          </li>
        ))}
      </ul>
      <div className="tops">
        <div>
          <h2>Top products</h2>
          <ol>{report.top_products.map((p) => <li key={p.product_id}>{p.name}: {cents(p.total_cents)}</li>)}</ol>
        </div>
        <div>
          <h2>Top customers</h2>
          <ol>{report.top_customers.map((c) => <li key={c.customer_id}>{c.name}: {cents(c.total_cents)}</li>)}</ol>
        </div>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
