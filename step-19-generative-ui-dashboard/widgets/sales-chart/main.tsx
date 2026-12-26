// SalesChart: get_sales_summary's result as the period's totals and a bar chart
// of revenue by month, product or customer.
//
// Display only: it calls no tool back, so it can't change anything. All data is
// the tool's own result, already scoped to the signed-in company.
//
// Horizontal bars because product and customer names are long. "Everything else"
// (the rest) is grey, so it isn't read as one more group. "Show as table" gives
// the same numbers as a table, which screen readers and copy-paste prefer.
//
// Untrusted text: product and customer names are rendered as React text.
import { useState } from "react";
import { BarChart, type Column, DataTable, Heading, KpiCards, Screen, mount } from "../shared/library";
import { rupees } from "../shared/orders";
import { type Bar, type SalesSummary, toBars } from "../shared/sales";

function Chart({ s }: { s: SalesSummary }) {
  const [asTable, setAsTable] = useState(false);
  if (s.data_range.orders === 0) return <p className="muted">This company has no sales yet.</p>;

  const period = `${s.period.from ?? s.data_range.first_order_date} to ${s.period.to ?? s.data_range.last_order_date}`;
  const bars = toBars(s);

  return (
    <section aria-label={s.title}>
      <Heading title={s.title} note={period} />
      <KpiCards
        items={[
          { label: "Revenue", value: rupees(s.totals.revenue_rupees) },
          { label: "Orders", value: s.totals.orders.toLocaleString("en-US") },
          { label: "Average order", value: rupees(s.totals.average_order_rupees) },
        ]}
      />

      {bars.length === 0 ? (
        <p className="muted">
          No sales in this period. The company's orders run from {s.data_range.first_order_date} to {s.data_range.last_order_date}.
        </p>
      ) : asTable ? (
        <DataTable columns={columns(s.group_by)} rows={bars} rowKey={(b) => b.key} />
      ) : (
        <BarChart label={`Revenue by ${s.group_by}`} bars={bars} />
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

function columns(groupBy: SalesSummary["group_by"]): Column<Bar>[] {
  return [
    { key: "group", header: { month: "Month", product: "Product", customer: "Customer" }[groupBy], cell: (b) => <>{b.label} {b.sub && <span className="muted">{b.sub}</span>}</> },
    { key: "details", header: "Details", cell: (b) => b.detail },
    { key: "revenue", header: "Revenue", cell: (b) => rupees(b.rupees), num: true, className: "nowrap" },
  ];
}

mount(
  <Screen<SalesSummary> name="StockroomSalesChart" loading="Loading sales…">
    {(s) => <Chart key={JSON.stringify([s.group_by, s.period])} s={s} />}
  </Screen>,
);
