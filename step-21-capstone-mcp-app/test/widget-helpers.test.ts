// The shared screen parts, on their own (offline).
//
// Why: product, supplier and people's names will be shown by these parts, and a
// name can hold markup. This proves that it reaches the page as text (risk R10,
// architecture rule 7). Each screen adds its own test with README prompt 5.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataTable, KpiCards, rupees } from "../widgets/shared/library";

describe("shared screen parts", () => {
  it("1. a hostile name is shown as text, in a card and in a table", () => {
    const name = `<img src=x onerror="alert(1)">`;
    const html = [
      renderToStaticMarkup(createElement(KpiCards, { items: [{ label: "Product", value: name }] })),
      renderToStaticMarkup(createElement(DataTable<string>, { columns: [{ key: "n", header: "Name", cell: (r) => r }], rows: [name], rowKey: (_, i) => i })),
    ];
    for (const h of html) {
      expect(h).not.toContain("<img");
      expect(h).toContain("&lt;img");
    }
  });

  it("2. rupees() uses thousands separators and at most two decimals", () => {
    expect([0, 12345.5, 10.456].map(rupees)).toEqual(["Rs 0", "Rs 12,345.5", "Rs 10.46"]);
  });
});
