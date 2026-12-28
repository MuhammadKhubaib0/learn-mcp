// The widget library's shared parts. Every screen is built from these,
// so a KPI, a table or a bar looks and behaves the same wherever it appears:
//
//   Screen    waits for the tool's result, and shows loading and errors
//   Heading   a screen's title and the note under it
//   KpiCards  a row of headline numbers
//   DataTable a table from columns and rows
//   BarChart  horizontal bars, one series
//   Field     a labelled form control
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
import { useToolResult } from "./useToolResult";
import "./base.css";
import "./library.css";

/** "Rs 12,345.50": the same format as the tools' text answers. */
export function rupees(value: number): string {
  return `Rs ${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export interface Kpi {
  label: string;
  value: string; // already formatted; may hold UNTRUSTED text: render as text only
}

export interface Bar {
  key: string;
  label: string; // UNTRUSTED (product and supplier names): render as text only
  sub: string; // an ID or a category: untrusted too
  detail: string; // the extra numbers for the line below
  rupees: number;
  rest: boolean; // "everything else", drawn grey so it isn't read as one group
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

/** `live` marks a note that reports progress, so screen readers announce it. */
export function Heading({ title, note, live = false }: { title: string; note?: string; live?: boolean }) {
  return (
    <>
      <h1 className="title">{title}</h1>
      {note && <p className="muted note" role={live ? "status" : undefined}>{note}</p>}
    </>
  );
}

export function KpiCards({ items }: { items: Kpi[] }) {
  return (
    <dl className="tiles">
      {items.map((k) => (
        <div key={k.label}>
          <dt>{k.label}</dt>
          <dd>{k.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface Column<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row, index: number) => ReactNode;
  num?: boolean; // right-aligned
  className?: string; // extra classes for the body cells ("mono", "nowrap")
}

export function DataTable<Row>({ columns, rows, rowKey }: { columns: Column<Row>[]; rows: Row[]; rowKey: (row: Row, index: number) => Key }) {
  const cellClass = (c: Column<Row>) => [c.num && "num", c.className].filter(Boolean).join(" ") || undefined;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={c.num ? "num" : undefined}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)}>
              {columns.map((c) => (
                <td key={c.key} className={cellClass(c)}>{c.cell(row, i)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * One series, one colour; "everything else" is grey. Plain HTML bars, because a
 * chart library would add weight and nothing else. Pointing at a bar, or moving
 * to it with the keyboard, shows its numbers below. `compact` is the small
 * version inside a report: thinner bars, and no line of numbers below.
 */
export function BarChart({ label, bars, compact = false }: { label: string; bars: Bar[]; compact?: boolean }) {
  const [focus, setFocus] = useState<Bar | null>(null);
  const max = Math.max(...bars.map((b) => b.rupees), 1);
  return (
    <>
      <ul className={compact ? "bars compact" : "bars"} aria-label={label}>
        {bars.map((b) => (
          <li
            key={b.key}
            className={b.rest ? "bar rest" : "bar"}
            aria-label={describe(b, ", ")}
            {...(!compact && {
              tabIndex: 0,
              onMouseEnter: () => setFocus(b),
              onMouseLeave: () => setFocus(null),
              onFocus: () => setFocus(b),
              onBlur: () => setFocus(null),
            })}
          >
            <span className="label" title={b.label}>{b.label}</span>
            <span className="track">
              <span className="fill" style={{ width: `${Math.max(0.5, (b.rupees / max) * 100)}%` }} />
            </span>
            <span className="value num nowrap">{rupees(b.rupees)}</span>
          </li>
        ))}
      </ul>
      {!compact && (
        <p className="hover muted" aria-hidden="true">
          {focus ? describe(focus, " (") : "Point at a bar for its numbers."}
        </p>
      )}
    </>
  );
}

/** "Rice, P007 · Grocery: Rs 100, 3 orders", or with the ID in brackets. */
function describe(b: Bar, open: ", " | " ("): string {
  const sub = b.sub ? `${open}${b.sub}${open === " (" ? ")" : ""}` : "";
  return `${b.label}${sub}: ${rupees(b.rupees)}, ${b.detail}`;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
