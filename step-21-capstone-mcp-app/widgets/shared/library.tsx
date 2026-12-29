// The widget library's shared parts. Every screen is built from these,
// so a KPI, a table or a bar looks and behaves the same wherever it appears:
//
//   Screen    waits for the tool's result, and shows loading and errors
//   Heading   a screen's title and the note under it
//   KpiCards  a row of headline numbers
//   DataTable a table from columns and rows
//   BarChart  horizontal bars, one series
//   Meter     a small bar in a cell, always beside its numbers
//   Product   a product's name with its code below
//
// Consistent props: `label` is always the name a screen reader gets, and the
// data comes in as `items`, `rows` or `bars`, already formatted or typed.
// Theming: colours come only from the variables in base.css and library.css,
// which follow the host's theme. A part never sets a colour itself.
//
// Untrusted text: names from the database reach the page only as React text
// ({value}), so "<img onerror=...>" shows as those characters. No part takes HTML.
import { StrictMode, useState, type Key, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { money } from "./inventory";
import { useToolResult } from "./useToolResult";
import "./base.css";
import "./library.css";

export interface Kpi {
  label: string;
  value: string; // already formatted; may hold UNTRUSTED text: render as text only
  detail?: string; // small words after the number
  attention?: boolean; // needs someone to act
}

export interface Bar {
  key: string;
  label: string; // UNTRUSTED (product and supplier names): render as text only
  sub: string; // an ID or a category: untrusted too
  detail: string; // the extra numbers for the line below
  amount: number; // money
}

/** Draws one screen into the page. */
export function mount(screen: ReactNode): void {
  createRoot(document.getElementById("root")!).render(<StrictMode>{screen}</StrictMode>);
}

/** Waits for the tool's result, then hands its structuredContent to `children`. */
export function Screen<T>({ name, loading, children }: { name: string; loading: string; children: (data: T, app: App | null) => ReactNode }) {
  const { app, state } = useToolResult<T>(name);
  if (state.status === "connecting" || state.status === "waiting") return <p className="muted">{loading}</p>;
  if (state.status === "error") return <p className="error" role="alert">{state.message}</p>;
  return children(state.data, app);
}

export function Heading({ title, note }: { title: string; note?: string }) {
  return (
    <>
      <h1 className="title">{title}</h1>
      {note && <p className="muted note">{note}</p>}
    </>
  );
}

export function KpiCards({ items }: { items: Kpi[] }) {
  return (
    <dl className="tiles">
      {items.map((k) => (
        <div key={k.label} className={k.attention ? "tile attention" : "tile"}>
          <dt>{k.label}</dt>
          <dd className="big">{k.value}{k.detail && <span className="detail"> {k.detail}</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

/** How far `value` is towards `max`. Decoration: the numbers stand beside it. */
export function Meter({ value, max }: { value: number; max: number }) {
  return <span className="meter" aria-hidden="true"><span className="fill" style={{ width: `${Math.min(100, (value / Math.max(max, 1)) * 100)}%` }} /></span>;
}

/** The name is UNTRUSTED text: rendered as text only. */
export function Product({ name, code }: { name: string; code: string }) {
  return <span className="product">{name} <span className="muted mono">{code}</span></span>;
}

export interface Column<Row> {
  key: string;
  header: string; // also shown above the value on a phone
  cell: (row: Row, index: number) => ReactNode;
  num?: boolean; // right-aligned
  className?: string; // extra classes for the body cells ("mono", "nowrap")
}

export function DataTable<Row>({ columns, rows, rowKey }: { columns: Column<Row>[]; rows: Row[]; rowKey: (row: Row, index: number) => Key }) {
  const cellClass = (c: Column<Row>) => [c.num && "num", c.className].filter(Boolean).join(" ") || undefined;
  // The roles repeat what the tags say, because the phone layout (base.css)
  // changes their display, and some browsers then stop calling it a table.
  return (
    <div className="scroll">
      <table role="table">
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((c) => (
              <th key={c.key} role="columnheader" scope="col" className={c.num ? "num" : undefined}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} role="row">
              {columns.map((c) => (
                <td key={c.key} role="cell" data-label={c.header} className={cellClass(c)}>{c.cell(row, i)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One series, one colour. Plain HTML bars, because a chart library would add
 * weight and nothing else. Pointing at a bar, or moving to it with the keyboard,
 * shows its numbers below.
 */
export function BarChart({ label, bars, currency }: { label: string; bars: Bar[]; currency: string }) {
  const [focus, setFocus] = useState<Bar | null>(null);
  const max = Math.max(...bars.map((b) => b.amount), 1);
  const describe = (b: Bar) => `${b.label} (${b.sub}): ${money(b.amount, currency)}, ${b.detail}`;
  return (
    <>
      <ul className="bars" aria-label={label}>
        {bars.map((b) => (
          <li
            key={b.key}
            className="bar"
            aria-label={describe(b)}
            tabIndex={0}
            onMouseEnter={() => setFocus(b)}
            onMouseLeave={() => setFocus(null)}
            onFocus={() => setFocus(b)}
            onBlur={() => setFocus(null)}
          >
            <span className="label" title={b.label}>{b.label}</span>
            <span className="track">
              <span className="fill" style={{ width: `${Math.max(0.5, (b.amount / max) * 100)}%` }} />
            </span>
            <span className="value num nowrap">{money(b.amount, currency)}</span>
          </li>
        ))}
      </ul>
      <p className="hover muted" aria-hidden="true">{focus ? describe(focus) : "Point at a bar for its numbers."}</p>
    </>
  );
}
