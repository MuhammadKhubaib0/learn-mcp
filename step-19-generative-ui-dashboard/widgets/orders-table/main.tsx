// OrdersTable: list_orders' result as a table in the chat, with Next and
// Previous page buttons.
//
// Tenant isolation: the first page is list_orders' own result; every other page
// comes from calling list_orders again THROUGH THE HOST (app.callServerTool),
// which sends it with the signed-in user's token, so the server re-checks the
// company and its membership on every page. The widget sends only filters and
// a cursor (never a company or user), and list_orders refuses anything else.
//
// Untrusted text: customer names and cities are rendered as React text, so a
// name like "<img src=x onerror=...>" shows up as those characters, never as HTML.
import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { type Column, DataTable, Screen, mount } from "../shared/library";
import { type OrderRow, type OrdersPage, nextPageArguments, rupees } from "../shared/orders";
import "./orders-table.css";

const COLUMNS: Column<OrderRow>[] = [
  { key: "order", header: "Order", cell: (o) => o.order_id, className: "mono" },
  { key: "date", header: "Date", cell: (o) => o.order_date, className: "nowrap" },
  { key: "customer", header: "Customer", cell: (o) => <>{o.customer} <span className="muted mono">{o.customer_id}</span></> },
  { key: "city", header: "City", cell: (o) => o.city },
  { key: "lines", header: "Lines", cell: (o) => o.lines, num: true },
  { key: "units", header: "Units", cell: (o) => o.units, num: true },
  { key: "total", header: "Total", cell: (o) => rupees(o.total_rupees), num: true, className: "nowrap" },
];

function Pages({ app, first }: { app: App | null; first: OrdersPage }) {
  // Pages seen so far: Previous goes back without asking the server again.
  const [pages, setPages] = useState<OrdersPage[]>([first]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const page = pages[pages.length - 1]!;
  // Every page asks for as many rows as the first one had (list_orders' limit).
  const limit = Math.max(1, first.page.returned);
  const shownBefore = pages.slice(0, -1).reduce((n, p) => n + p.page.returned, 0);

  async function next() {
    if (!app || !page.page.next_cursor) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: nextPageArguments(page, limit, page.page.next_cursor) });
      const text = result.content?.find((c) => c.type === "text")?.text;
      if (result.isError || !result.structuredContent) setProblem(text ?? "The next page couldn't be loaded.");
      else setPages([...pages, result.structuredContent as unknown as OrdersPage]);
    } catch (error) {
      setProblem(`The next page couldn't be loaded: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  if (first.data_range.orders === 0) return <p className="muted">This company has no orders yet.</p>;
  if (page.orders.length === 0) {
    return (
      <p className="muted">
        No orders match these filters. The company's orders run from {first.data_range.first_order_date} to {first.data_range.last_order_date}.
      </p>
    );
  }

  return (
    <section aria-label="Orders">
      <p className="summary">
        Orders {shownBefore + 1}–{shownBefore + page.page.returned} of {page.page.total_matching}
        <FilterNote filters={page.filters} />
      </p>
      <DataTable columns={COLUMNS} rows={page.orders} rowKey={(o) => o.order_id} />
      <nav className="pager" aria-label="Pages">
        <button type="button" onClick={() => setPages(pages.slice(0, -1))} disabled={pages.length === 1 || busy}>
          ← Previous
        </button>
        <button type="button" onClick={next} disabled={!page.page.has_more || busy || !app}>
          {busy ? "Loading…" : "Next page →"}
        </button>
      </nav>
      {problem && <p className="error" role="alert">{problem}</p>}
    </section>
  );
}

function FilterNote({ filters }: { filters: OrdersPage["filters"] }) {
  const parts: string[] = [];
  if (filters.from || filters.to) parts.push(`${filters.from ?? "start"} to ${filters.to ?? "today"}`);
  if (filters.customer_id) parts.push(`customer ${filters.customer_id}`);
  if (filters.product_id) parts.push(`with product ${filters.product_id}`);
  return parts.length ? <span className="muted"> · {parts.join(" · ")}</span> : null;
}

mount(
  <Screen<OrdersPage> name="StockroomOrdersTable" loading="Loading orders…">
    {/* A new list_orders result (the model called it again) starts a fresh table. */}
    {(page, app) => <Pages key={JSON.stringify(page.filters) + page.page.next_cursor} app={app} first={page} />}
  </Screen>,
);
