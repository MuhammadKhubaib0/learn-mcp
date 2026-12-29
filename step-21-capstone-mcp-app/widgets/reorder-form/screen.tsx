// ReorderForm: review_reorders' suggestions, one part per supplier. The person
// checks the packs and presses the button, which calls create_purchase_order
// through the host. The screen has no token and no network of its own, so the
// server checks the person, the company and every quantity again.
//
// One order, however often it is pressed: the server puts one order_key on each
// supplier's part, and the form always sends that key. A double click, a retry
// after a timeout, or the same chat opened again tomorrow can't make a second
// order. The button is also off while a call is running.
import { useRef, useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { type Brief, type MadeOrder, type ReorderGroup, type ReorderLine, type Review, money, orderArguments, orderTotal, packsProblem, startPacks } from "../shared/inventory";
import { type Column, DataTable, Heading } from "../shared/library";
import { OrderDetails } from "../shared/order";

export function ReorderForm({ app, review: r }: { app: App | null; review: Review }) {
  const nothing = r.suppliers.length + r.no_supplier.length + r.already_ordered.length + r.not_counted.length === 0;
  return (
    <section aria-label="What to reorder">
      <Heading title="What to reorder" note={nothing ? "Nothing needs ordering now." : r.suppliers.length ? "Check the packs, then make one order for each supplier." : "There is nothing to order from here now."} />
      {r.suppliers.map((g) => <SupplierOrder key={g.order_key} app={app} group={g} currency={r.currency} />)}
      <Others title="Low, but no supplier is set" items={r.no_supplier} detail={(p) => `${p.stock} ${p.unit} left`} />
      <Others title="Low, but enough is already on order" items={r.already_ordered} detail={(p) => `${p.on_order} ${p.unit} coming`} />
      <Others title="Not counted yet, so nothing is suggested" items={r.not_counted} detail={() => "count the shelf first"} />
      {r.truncated && <p className="muted small">Only the first products are shown. Ask again after ordering these.</p>}
    </section>
  );
}

function Others<P extends Brief>({ title, items, detail }: { title: string; items: P[]; detail: (p: P) => string }) {
  if (items.length === 0) return null;
  return (
    <>
      <h2 className="part">{title}</h2>
      <ul className="plain">{items.map((p) => <li key={p.code}>{p.name} <span className="muted mono">{p.code}</span>: {detail(p)}</li>)}</ul>
    </>
  );
}

type Sending = { status: "editing" | "sending" } | { status: "failed"; message: string } | { status: "made"; made: MadeOrder };

function SupplierOrder({ app, group: g, currency }: { app: App | null; group: ReorderGroup; currency: string }) {
  const [packs, setPacks] = useState(() => startPacks(g));
  const [state, setState] = useState<Sending>({ status: "editing" });
  const running = useRef(false); // stops a second click before the button is drawn as off
  const sending = state.status === "sending";

  if (state.status === "made") {
    const { result, order } = state.made;
    return <OrderDetails order={order} message={result === "saved" ? "Order saved" : "This order was already saved, so no second one was made"} />;
  }

  const problem = packsProblem(g, packs);
  const total = orderTotal(g, packs);

  async function send() {
    if (!app || problem || running.current) return;
    running.current = true;
    setState({ status: "sending" });
    try {
      const result = await app.callServerTool({ name: "create_purchase_order", arguments: orderArguments(g, packs) });
      const text = result.content?.find((c) => c.type === "text")?.text ?? "The order couldn't be saved.";
      if (result.isError || !result.structuredContent) {
        setState({
          status: "failed",
          // The key belongs to an order with other quantities, made earlier from this form.
          message: text.includes("idempotency_key") ? "An order was already made from this form, with other quantities. Nothing new was saved. Ask in the chat what to reorder now." : text,
        });
        return;
      }
      const made = result.structuredContent as unknown as MadeOrder;
      setState({ status: "made", made });
      // Tells the model, without a new turn. Best effort, and no typed text in it.
      app.updateModelContext({ content: [{ type: "text", text: `The user made purchase order ${made.order.number} with the reorder form. Don't make it again. Its status: ${made.order.status}.` }] }).catch(() => undefined);
    } catch {
      setState({ status: "failed", message: "No answer from the server, so the order may or may not be saved. Press Try again: it can't make a second order." });
    } finally {
      running.current = false;
    }
  }

  const columns: Column<ReorderLine>[] = [
    { key: "product", header: "Product", cell: (l) => <>{l.name} <span className="muted mono">{l.code}</span></> },
    // The packs come right after the name, so a phone shows them without scrolling.
    {
      key: "packs", header: "Packs", num: true, className: "nowrap",
      cell: (l, i) => (
        <input
          type="number" min={0} step={1} disabled={sending} aria-label={`Packs of ${l.name}`}
          value={Number.isNaN(packs[i]) ? "" : packs[i]}
          onChange={(e) => { const n = e.target.valueAsNumber; setPacks(packs.map((old, j) => (j === i ? n : old))); }}
        />
      ),
    },
    { key: "units", header: "Order", num: true, className: "nowrap", cell: (l, i) => (packs[i]! > 0 ? `${packs[i]! * l.pack_size} ${l.unit}` : "–") },
    { key: "total", header: "Total", num: true, className: "nowrap", cell: (l, i) => (packs[i]! > 0 ? money(packs[i]! * l.pack_price, currency) : "–") },
    { key: "stock", header: "Stock", num: true, cell: (l) => l.stock },
    { key: "coming", header: "On order", num: true, cell: (l) => l.on_order },
    { key: "target", header: "Target", num: true, cell: (l) => l.target_level },
  ];

  return (
    // Not a <form>: hosts may sandbox the screen without allow-forms, and then a
    // submit event never fires.
    <section aria-label={`Order from ${g.supplier}`} className="card">
      <Heading title={g.supplier} note={`Delivers in ${g.delivery_days} day${g.delivery_days === 1 ? "" : "s"}. Smallest order: ${money(g.min_order, currency)}.`} />
      <DataTable columns={columns} rows={g.lines} rowKey={(l) => l.code} />
      <p>Total: <strong>{money(total, currency)}</strong></p>
      {problem ? <p className="error" role="alert">{problem}</p> : total < g.min_order && <p className="warning">Below this supplier's smallest order. You can still save it.</p>}
      <p className="actions">
        <button type="button" className="primary" onClick={() => void send()} disabled={!app || problem !== null || sending}>
          {sending ? "Saving…" : state.status === "failed" ? "Try again" : "Make this order"}
        </button>
      </p>
      <p className="muted small">A manager approves it next. The server uses the saved prices.</p>
      {state.status === "failed" && <p className="error" role="alert">{state.message}</p>}
    </section>
  );
}
