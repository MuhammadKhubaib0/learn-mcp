// StockTable: list_stock's result as a table, with Next and Previous.
//
// Tenant isolation: every further page comes from calling list_stock again
// through the host, with the signed-in person's own connection, so the server
// checks the company each time. The screen sends only a filter and a cursor.
import { useState } from "react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { type StockPage, type StockRow, STATUS_TEXT, stockText } from "../shared/inventory";
import { type Column, DataTable, Heading, Meter, Product } from "../shared/library";

// No bar for a product that isn't counted: an empty one would look like zero.
const COLUMNS: Column<StockRow>[] = [
  { key: "product", header: "Product", cell: (p) => <Product {...p} /> },
  { key: "stock", header: "Stock", num: true, cell: (p) => p.stock === null ? <span className="uncounted">{stockText(p)}</span> : <>{stockText(p)}<Meter value={p.stock} max={p.target_level} /></> },
  { key: "status", header: "Status", className: "nowrap", cell: (p) => <span className={`badge ${p.status}`}>{STATUS_TEXT[p.status]}</span> },
  { key: "coming", header: "On order", num: true, cell: (p) => p.on_order },
  { key: "reorder", header: "Reorder at", num: true, cell: (p) => p.reorder_level },
  { key: "target", header: "Target", num: true, cell: (p) => p.target_level },
];
const TITLES = { all: "Stock", low: "Products that are low", out: "Products with none left", not_counted: "Products not counted yet" };

export function StockTable({ app, first }: { app: App | null; first: StockPage }) {
  // Pages seen so far: Previous goes back without asking the server again.
  const [pages, setPages] = useState<StockPage[]>([first]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const page = pages.at(-1)!;
  const before = pages.slice(0, -1).reduce((n, p) => n + p.products.length, 0);
  const title = TITLES[first.status_filter ?? "all"];

  async function next() {
    if (!app || !page.next_cursor || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await app.callServerTool({
        name: "list_stock",
        arguments: { cursor: page.next_cursor, ...(first.status_filter && { status: first.status_filter }) },
      });
      const text = result.content?.find((c) => c.type === "text")?.text;
      if (result.isError || !result.structuredContent) setProblem(text ?? "The next page couldn't be loaded.");
      else setPages([...pages, result.structuredContent as unknown as StockPage]);
    } catch (error) {
      setProblem(`The next page couldn't be loaded: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  }

  if (page.products.length === 0) {
    return <Heading title={title} note={first.status_filter || before ? "No products match." : "No products here yet. A manager can add one in the chat."} />;
  }
  return (
    <section aria-label={title}>
      <Heading title={title} note={`${before + 1}–${before + page.products.length} of ${page.total}`} />
      <DataTable columns={COLUMNS} rows={page.products} rowKey={(p) => p.code} />
      {(pages.length > 1 || page.next_cursor) && (
        <nav className="actions" aria-label="Pages">
          <button type="button" onClick={() => setPages(pages.slice(0, -1))} disabled={pages.length === 1 || busy}>← Previous</button>{" "}
          <button type="button" onClick={() => void next()} disabled={!page.next_cursor || busy || !app}>{busy ? "Loading…" : "Next page →"}</button>
        </nav>
      )}
      {problem && <p className="error" role="alert">{problem}</p>}
    </section>
  );
}
