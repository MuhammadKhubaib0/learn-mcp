// OrderForm: the user builds a new order and creates it from inside the chat.
//
// How the widget calls a tool back through the host:
//   1. open_order_form's result (the company's customers and products) arrives
//      in ontoolresult, as for every screen.
//   2. "Create order" calls app.callServerTool({ name: "create_order", ... }).
//      The widget has no token and no network access of its own: the HOST
//      sends the call to our server on the signed-in user's connection, the
//      server checks the token, the company and the role again, runs
//      create_order exactly as if the model had called it, and the host hands
//      the result back to the widget.
//   3. After a success, app.updateModelContext tells the model quietly which
//      order was created, so the next answer knows, without starting a turn.
//
// Tenant isolation: the arguments are only customer_id, items (product_id and
// quantity) and an idempotency_key. No company, no user and no price: the
// server takes the company and user from the token and copies each price from
// the database, and refuses any other field.
//
// Double submits: one idempotency key per order. The button is disabled while
// a call is running, and a retry after an error sends the SAME key, so a
// timeout followed by a retry can't create the order twice. A new key is made
// only for the next order.
//
// Untrusted text: customer and product names are rendered as React text.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useToolResult } from "../shared/useToolResult";
import { rupees } from "../shared/orders";
import {
  type CreatedOrder,
  type DraftLine,
  MAX_LINES,
  MAX_QUANTITY,
  type OrderFormData,
  createOrderArguments,
  estimateRupees,
  newIdempotencyKey,
} from "../shared/order-form";
import "../shared/base.css";
import "./order-form.css";

function OrderForm() {
  const { app, state } = useToolResult<OrderFormData>("StockroomOrderForm");
  if (state.status === "connecting" || state.status === "waiting") return <p className="muted">Opening the order form…</p>;
  if (state.status === "error") return <p className="error" role="alert">{state.message}</p>;
  if (state.data.customers.length === 0 || state.data.products.length === 0) {
    return <p className="muted">This company has no customers or no products yet, so there is nothing to order.</p>;
  }
  return <Form app={app} data={state.data} />;
}

type Submit =
  | { status: "editing" }
  | { status: "sending" }
  | { status: "failed"; message: string }
  | { status: "created"; result: CreatedOrder };

function Form({ app, data }: { app: App | null; data: OrderFormData }) {
  const [customerId, setCustomerId] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [key, setKey] = useState(newIdempotencyKey);
  const [submit, setSubmit] = useState<Submit>({ status: "editing" });
  const sending = submit.status === "sending";

  if (submit.status === "created") {
    return (
      <Created
        result={submit.result}
        onNew={() => {
          setCustomerId("");
          setLines([]);
          setKey(newIdempotencyKey()); // a new order gets a new key
          setSubmit({ status: "editing" });
        }}
      />
    );
  }

  const unused = data.products.filter((p) => !lines.some((l) => l.product_id === p.product_id));
  const valid =
    customerId !== "" &&
    lines.length > 0 &&
    lines.every((l) => Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= MAX_QUANTITY);

  function setLine(index: number, change: Partial<DraftLine>) {
    setLines(lines.map((l, i) => (i === index ? { ...l, ...change } : l)));
  }

  async function create() {
    if (!app || !valid || sending) return;
    setSubmit({ status: "sending" });
    try {
      const result = await app.callServerTool({ name: "create_order", arguments: createOrderArguments(customerId, lines, key) });
      const text = result.content?.find((c) => c.type === "text")?.text;
      if (result.isError || !result.structuredContent) {
        // Nothing was saved (create_order is all or nothing). Same key on retry.
        setSubmit({ status: "failed", message: text ?? "The order couldn't be created. Nothing was saved." });
        return;
      }
      const created = result.structuredContent as unknown as CreatedOrder;
      setSubmit({ status: "created", result: created });
      // Best effort: a host that doesn't take context updates still showed the order.
      app
        .updateModelContext({
          content: [{ type: "text", text: `The user created order ${created.order.order_id} with the order form: ${text ?? ""}` }],
        })
        .catch(() => undefined);
    } catch (error) {
      // A lost connection or a timeout: the order MAY exist. Retrying sends the
      // same key, so create_order returns that order instead of a second one.
      setSubmit({
        status: "failed",
        message: `No answer from the server (${error instanceof Error ? error.message : String(error)}). Press Create order again to retry safely: it won't create the order twice.`,
      });
    }
  }

  return (
    // A <section>, not a <form>: hosts sandbox the widget's iframe, and without
    // the sandbox's allow-forms flag a form's submit event never fires. The
    // button calls create() itself instead.
    <section aria-label="New order">
      <h1 className="title">New order</h1>

      <label className="field">
        <span>Customer</span>
        <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} disabled={sending} required>
          <option value="">Choose a customer…</option>
          {data.customers.map((c) => (
            <option key={c.customer_id} value={c.customer_id}>
              {c.name} · {c.city} ({c.customer_id})
            </option>
          ))}
        </select>
      </label>
      {data.more.customers > 0 && <p className="muted small">{data.more.customers} more customers aren't listed. Ask in the chat to order for one of them.</p>}

      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="num">Quantity</th>
              <th scope="col" className="num">List price</th>
              <th scope="col" className="num">Line</th>
              <th scope="col"><span className="visually-hidden">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const product = data.products.find((p) => p.product_id === l.product_id)!;
              return (
                <tr key={l.product_id}>
                  <td>
                    {product.name} <span className="muted mono">{product.product_id}</span>
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min={1}
                      max={MAX_QUANTITY}
                      step={1}
                      value={Number.isNaN(l.quantity) ? "" : l.quantity}
                      onChange={(e) => setLine(i, { quantity: e.target.valueAsNumber })}
                      disabled={sending}
                      aria-label={`Quantity of ${product.name}`}
                    />
                  </td>
                  <td className="num nowrap">{rupees(product.list_price_rupees)}</td>
                  <td className="num nowrap">{Number.isInteger(l.quantity) ? rupees(product.list_price_rupees * l.quantity) : "–"}</td>
                  <td>
                    <button type="button" onClick={() => setLines(lines.filter((_, j) => j !== i))} disabled={sending} aria-label={`Remove ${product.name}`}>
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {lines.length < MAX_LINES && unused.length > 0 && (
        <label className="field">
          <span>Add a product</span>
          <select
            value=""
            onChange={(e) => e.target.value && setLines([...lines, { product_id: e.target.value, quantity: 1 }])}
            disabled={sending}
          >
            <option value="">Choose a product…</option>
            {unused.map((p) => (
              <option key={p.product_id} value={p.product_id}>
                {p.name} · {rupees(p.list_price_rupees)} ({p.product_id})
              </option>
            ))}
          </select>
        </label>
      )}
      {data.more.products > 0 && <p className="muted small">{data.more.products} more products aren't listed.</p>}

      <p className="total">
        Estimated total: <strong>{rupees(estimateRupees(lines.filter((l) => Number.isInteger(l.quantity)), data.products))}</strong>
      </p>
      <p className="muted small">Each line is charged the product's list price at the moment the order is created.</p>

      <p className="actions">
        <button type="button" className="primary" onClick={() => void create()} disabled={!valid || sending || !app}>
          {sending ? "Creating…" : submit.status === "failed" ? "Try again" : "Create order"}
        </button>
      </p>
      {submit.status === "failed" && (
        <p className="error" role="alert">
          {submit.message}
        </p>
      )}
    </section>
  );
}

function Created({ result, onNew }: { result: CreatedOrder; onNew: () => void }) {
  const o = result.order;
  return (
    <section aria-label="Order created" className="card">
      <p className="title" role="status">
        {result.replayed ? `Order ${o.order_id} was already created` : `Created order ${o.order_id}`}
      </p>
      <p className="muted">
        {o.order_date} · {o.customer} ({o.customer_id}), {o.city}
      </p>
      <ul className="created-lines">
        {o.lines.map((l) => (
          <li key={l.product_id}>
            {l.product} <span className="muted mono">{l.product_id}</span>: {l.quantity} × {rupees(l.unit_price_rupees)} ={" "}
            <span className="nowrap">{rupees(l.line_total_rupees)}</span>
          </li>
        ))}
      </ul>
      <p className="total">
        Total: <strong>{rupees(o.total_rupees)}</strong>
      </p>
      <p className="actions">
        <button type="button" onClick={onNew}>
          New order
        </button>
      </p>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
