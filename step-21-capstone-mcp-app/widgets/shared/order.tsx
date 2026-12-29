// One purchase order, as the purchase-order card shows it, and as the reorder
// form shows the order it has just made. Display only.
import { type Order, money } from "./inventory";
import { type Column, DataTable, Heading, KpiCards } from "./library";

type Line = Order["lines"][number];
const STATUS = { waiting: "Waiting for a manager's approval", approved: "Approved", cancelled: "Cancelled" };

export function OrderDetails({ order: o, message }: { order: Order; message?: string }) {
  const columns: Column<Line>[] = [
    { key: "product", header: "Product", cell: (l) => <>{l.name} <span className="muted mono">{l.code}</span></> },
    { key: "quantity", header: "Quantity", num: true, className: "nowrap", cell: (l) => `${l.quantity} ${l.unit}` },
    { key: "packs", header: "Packs", num: true, className: "nowrap", cell: (l) => `${l.packs} × ${l.pack_size}` },
    { key: "price", header: "Price of a pack", num: true, className: "nowrap", cell: (l) => money(l.pack_price, o.currency) },
    { key: "total", header: "Total", num: true, className: "nowrap", cell: (l) => money(l.line_total, o.currency) },
    // Goods can only be received on an approved order (or one cancelled later).
    ...(o.status === "waiting" ? [] : [{ key: "received", header: "Received", num: true, className: "nowrap", cell: (l: Line) => `${l.received} of ${l.quantity}` }]),
  ];
  return (
    <section aria-label={`Purchase order ${o.number}`} className="card">
      {message && <p className="summary" role="status">{message}</p>}
      <Heading title={`${o.number} to ${o.supplier}`} note={`Made by ${o.created_by} on ${o.created_at.slice(0, 10)}`} />
      <KpiCards items={[{ label: "Status", value: STATUS[o.status] }, { label: "Total", value: money(o.total, o.currency) }]} />
      {o.decided_by && <p className="muted small">{STATUS[o.status]} by {o.decided_by}{o.decided_at && ` on ${o.decided_at.slice(0, 10)}`}</p>}
      <DataTable columns={columns} rows={o.lines} rowKey={(l) => l.code} />
      {o.below_min_order && <p className="warning">Below the supplier's smallest order of {money(o.min_order, o.currency)}.</p>}
      {o.note && <p>Note from {o.created_by}: “{o.note}”</p>}
      {o.status !== "cancelled" && <p className="muted small">The app sends nothing to the supplier.</p>}
    </section>
  );
}
