// SalesChart: get_sales_summary's result as the period's totals and a bar chart
// of revenue by month, product or customer.
//
// Display only: it calls no tool back, so it can't change anything. All data is
// the tool's own result, already scoped to the signed-in company.
//
// Plain HTML bars, no chart library: one series, one colour, so a library would
// add weight and nothing else. Horizontal bars because product and customer
// names are long. "Everything else" (the rest) is grey, so it isn't read as one
// more group. Hover or focus a bar for its numbers; "Show as table" gives the
// same numbers as a table, which screen readers and copy-paste prefer.
//
// Untrusted text: product and customer names are rendered as React text.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { useToolResult } from "../shared/useToolResult";
import { rupees } from "../shared/orders";
import { type Bar, type SalesSummary, toBars } from "../shared/sales";
import "../shared/base.css";
import "./sales-chart.css";

function SalesChart() {
  const { state } = useToolResult<SalesSummary>("StockroomSalesChart");
  if (state.status === "connecting" || state.status === "waiting") return <p className="muted">Loading sales…</p>;
  if (state.status === "error") return <p className="error" role="alert">{state.message}</p>;
  return <Chart key={JSON.stringify([state.data.group_by, state.data.period])} s={state.data} />;
}

function Chart({ s }: { s: SalesSummary }) {
  const [asTable, setAsTable] = useState(false);
  const [focus, setFocus] = useState<Bar | null>(null);
  if (s.data_range.orders === 0) return <p className="muted">This company has no sales yet.</p>;

  const period = `${s.period.from ?? s.data_range.first_order_date} to ${s.period.to ?? s.data_range.last_order_date}`;
  const bars = toBars(s);
  const max = Math.max(...bars.map((b) => b.rupees), 1);

  return (
    <section aria-label={s.title}>
      <h1 className="title">{s.title}</h1>
      <p className="muted period">{period}</p>
      <dl className="tiles">
        <div>
          <dt>Revenue</dt>
          <dd>{rupees(s.totals.revenue_rupees)}</dd>
        </div>
        <div>
          <dt>Orders</dt>
          <dd>{s.totals.orders.toLocaleString("en-US")}</dd>
        </div>
        <div>
          <dt>Average order</dt>
          <dd>{rupees(s.totals.average_order_rupees)}</dd>
        </div>
      </dl>

      {bars.length === 0 ? (
        <p className="muted">
          No sales in this period. The company's orders run from {s.data_range.first_order_date} to {s.data_range.last_order_date}.
        </p>
      ) : asTable ? (
        <BarTable bars={bars} groupBy={s.group_by} />
      ) : (
        <>
          <ul className="bars" aria-label={`Revenue by ${s.group_by}`}>
            {bars.map((b) => (
              <li
                key={b.key}
                className={b.rest ? "bar rest" : "bar"}
                tabIndex={0}
                aria-label={`${b.label}${b.sub ? `, ${b.sub}` : ""}: ${rupees(b.rupees)}, ${b.detail}`}
                onMouseEnter={() => setFocus(b)}
                onMouseLeave={() => setFocus(null)}
                onFocus={() => setFocus(b)}
                onBlur={() => setFocus(null)}
              >
                <span className="label" title={b.label}>
                  {b.label}
                </span>
                <span className="track">
                  <span className="fill" style={{ width: `${Math.max(0.5, (b.rupees / max) * 100)}%` }} />
                </span>
                <span className="value num nowrap">{rupees(b.rupees)}</span>
              </li>
            ))}
          </ul>
          {/* The tooltip line: what the pointer or keyboard is on. */}
          <p className="hover muted" aria-hidden="true">
            {focus ? `${focus.label}${focus.sub ? ` (${focus.sub})` : ""}: ${rupees(focus.rupees)}, ${focus.detail}` : "Point at a bar for its numbers."}
          </p>
        </>
      )}
      {bars.length > 0 && (
        <p className="actions">
          <button type="button" onClick={() => setAsTable(!asTable)}>
            {asTable ? "Show as chart" : "Show as table"}
          </button>
        </p>
      )}
    </section>
  );
}

function BarTable({ bars, groupBy }: { bars: Bar[]; groupBy: SalesSummary["group_by"] }) {
  const heading = { month: "Month", product: "Product", customer: "Customer" }[groupBy];
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col">Details</th>
            <th scope="col" className="num">Revenue</th>
          </tr>
        </thead>
        <tbody>
          {bars.map((b) => (
            <tr key={b.key}>
              <td>
                {b.label} {b.sub && <span className="muted">{b.sub}</span>}
              </td>
              <td>{b.detail}</td>
              <td className="num nowrap">{rupees(b.rupees)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
