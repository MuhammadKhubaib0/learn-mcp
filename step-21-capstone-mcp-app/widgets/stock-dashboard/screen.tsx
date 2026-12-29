// StockDashboard: get_stock_dashboard's numbers. Display only.
//
// Who sees the stock value is decided by the SERVER: for staff the tool sends
// stock_value: null, so there is nothing here to hide.
import { type Dashboard, money } from "../shared/inventory";
import { BarChart, DataTable, Heading, KpiCards, Product } from "../shared/library";

export function StockDashboard({ data: d }: { data: Dashboard }) {
  const v = d.stock_value;
  if (d.products === 0) return <Heading title="Stock at a glance" note="No products here yet. A manager can add one in the chat." />;
  const missing = v && [
    ...(d.not_counted ? [`${d.not_counted} product(s) not counted yet`] : []),
    ...(v.without_price ? [`${v.without_price} product(s) with no price`] : []),
  ];
  return (
    <section aria-label="Stock at a glance">
      <Heading title="Stock at a glance" note={`${d.products} product${d.products === 1 ? "" : "s"}`} />
      <KpiCards items={[
        { label: "Low", value: String(d.low), detail: d.out ? `(${d.out} with none left)` : undefined, attention: d.low > 0 },
        { label: "Not counted yet", value: String(d.not_counted) },
        { label: "Orders waiting for approval", value: String(d.orders_waiting), attention: d.orders_waiting > 0 },
        { label: "Orders on the way", value: String(d.orders_on_the_way) },
        // Nothing counted: there is no value to show yet, and 0 would be wrong.
        ...(v ? [{ label: "Stock value", value: d.not_counted === d.products ? "Not known yet" : money(v.total, v.currency) }] : []),
      ]} />
      {d.lowest.length > 0 && (
        <>
          <h2 className="part">Lowest products</h2>
          <DataTable
            columns={[
              { key: "product", header: "Product", cell: (p) => <Product {...p} /> },
              { key: "stock", header: "Stock", num: true, cell: (p) => `${p.stock} ${p.unit}` },
              { key: "reorder", header: "Reorder at", num: true, cell: (p) => p.reorder_level },
            ]}
            rows={d.lowest} rowKey={(p) => p.code}
          />
        </>
      )}
      {v && v.top.length > 0 && (
        <>
          <h2 className="part">Where the value is</h2>
          <BarChart label="Products with the highest stock value" currency={v.currency}
            bars={v.top.map((p) => ({ key: p.code, label: p.name, sub: p.code, detail: `${p.stock} ${p.unit}`, amount: p.value }))} />
        </>
      )}
      {v ? (
        <p className="muted small">
          Today's price from each product's preferred supplier. Not an accountant's valuation.
          {missing!.length > 0 && ` Not in it: ${missing!.join(", ")}.`}
        </p>
      ) : <p className="muted small">Only managers see the total stock value.</p>}
    </section>
  );
}
