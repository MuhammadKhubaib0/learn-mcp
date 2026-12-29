// The four screens, drawn from sample results in the tools' exact shape (offline).
//
// Why: names, notes and suppliers are text that people typed, and may hold
// markup. This proves that it reaches each page as text (risk R10, architecture
// rule 7), that "not counted" never reads as zero, that a screen for staff has no
// value in it, and that the form can only send what the server accepts.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DASHBOARD, HOSTILE_NAME, NO_REVIEW, ORDER, REVIEW, STAFF_DASHBOARD, STOCK, STOCK_NEXT } from "../widgets/preview/fixtures";
import { ReorderForm } from "../widgets/reorder-form/screen";
import { money, orderArguments, orderTotal, packsProblem, startPacks } from "../widgets/shared/inventory";
import { OrderDetails } from "../widgets/shared/order";
import { StockDashboard } from "../widgets/stock-dashboard/screen";
import { StockTable } from "../widgets/stock-table/screen";

const draw = (screen: ReactElement) => renderToStaticMarkup(screen);
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const [CLIFTON, INDUS] = REVIEW.suppliers as [typeof REVIEW.suppliers[number], typeof REVIEW.suppliers[number]];

describe("the four screens", () => {
  it("1. a hostile name or note is shown as text on every screen", () => {
    const pages = {
      "stock table": draw(createElement(StockTable, { app: null, first: STOCK })),
      "reorder form": draw(createElement(ReorderForm, { app: null, review: REVIEW })),
      "purchase order": draw(createElement(OrderDetails, { order: ORDER })),
      dashboard: draw(createElement(StockDashboard, { data: DASHBOARD })),
    };
    expect(HOSTILE_NAME).toContain("<img");
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).not.toContain("<img");
      expect(html, name).toContain("&lt;img");
    }
  });

  it("2. 'not counted yet' never looks like zero, and none left does say 0", () => {
    const table = words(draw(createElement(StockTable, { app: null, first: { ...STOCK, products: [...STOCK.products, ...STOCK_NEXT.products] } })));
    expect(table).toContain("SALT-800 Not counted yet Count it first");
    expect(table).toContain("MATCH-10 0 pack None left");
    expect(words(draw(createElement(ReorderForm, { app: null, review: REVIEW })))).toContain("Not counted yet, so nothing is suggested Salt 800 g SALT-800 : count the shelf first");
    // Nothing counted at all: the value isn't "PKR 0".
    const empty = { ...DASHBOARD, low: 0, out: 0, not_counted: 7, lowest: [], stock_value: { currency: "PKR", total: 0, without_price: 0, top: [] } };
    const dashboard = words(draw(createElement(StockDashboard, { data: empty })));
    expect(dashboard).toContain("Not known yet");
    expect(dashboard).not.toContain("PKR 0");
    expect(words(draw(createElement(StockDashboard, { data: DASHBOARD })))).toContain("Not in it: 1 product(s) not counted yet, 1 product(s) with no price");
  });

  it("3. a manager's dashboard shows the value and says it isn't a valuation; staff's shows no money at all", () => {
    const manager = words(draw(createElement(StockDashboard, { data: DASHBOARD })));
    expect(manager).toContain("PKR 69,050");
    expect(manager).toContain("Not an accountant's valuation".replace("'", "&#x27;"));
    const staff = words(draw(createElement(StockDashboard, { data: STAFF_DASHBOARD })));
    expect(staff).toContain("Only managers see the total stock value.");
    expect(staff).not.toContain("PKR");
  });

  it("4. the form starts from the server's quantities, warns below the smallest order, and shows an empty review as a sentence", () => {
    const html = draw(createElement(ReorderForm, { app: null, review: REVIEW }));
    expect(html).toMatch(/aria-label="Packs of Basmati Rice 5 kg" value="3"/);
    expect(words(html)).toContain("36 bag PKR 54,000");
    expect(words(html).match(/Below this supplier/g)).toHaveLength(1);
    expect(words(draw(createElement(ReorderForm, { app: null, review: NO_REVIEW })))).toContain("Nothing needs ordering now.");
  });

  it("5. the form sends only the supplier, products, quantities in units and the server's key", () => {
    expect(orderArguments(INDUS, startPacks(INDUS))).toEqual({ supplier: "Indus Grains", lines: [{ product: "RICE-5", quantity: 36 }], idempotency_key: "preview-key-indus" });
    expect(orderArguments(CLIFTON, [0, 2]).lines).toEqual([{ product: "TEA-500", quantity: 20 }]); // 0 leaves a product out
    expect(orderTotal(CLIFTON, startPacks(CLIFTON))).toBe(CLIFTON.total);
  });

  it("6. refuses an empty box, part packs, nothing chosen and more than 30 products", () => {
    expect(packsProblem(CLIFTON, startPacks(CLIFTON))).toBeNull();
    for (const [packs, why] of [[[Number.NaN, 1], /whole packs/], [[1.5, 1], /whole packs/], [[-1, 1], /whole packs/], [[0, 0], /at least one/], [[1_000_000, 1], /too many/]] as const) expect(packsProblem(CLIFTON, [...packs])).toMatch(why);
    const long = { ...INDUS, lines: Array.from({ length: 32 }, (_, i) => ({ ...INDUS.lines[0]!, code: `P-${i}` })) };
    expect(orderArguments(long, startPacks(long)).lines).toHaveLength(30);
    expect(packsProblem(long, long.lines.map(() => 1))).toMatch(/at most 30/);
  });

  it("7. money() writes amounts as the tools do", () => {
    expect([0, 12345.5, 10.456].map((n) => money(n, "PKR"))).toEqual(["PKR 0", "PKR 12,345.50", "PKR 10.46"]);
  });

  it("an order made at 00:43 in Karachi shows that day, not the UTC day before", () => {
    const card = words(draw(createElement(OrderDetails, { order: ORDER }))); // the fixture's time is 2026-12-29T19:43:00Z
    expect(Date.parse(ORDER.created_at)).toBe(Date.parse("2026-12-29T19:43:00Z"));
    expect(card).toContain("Made by Sample Staff on 2026-12-30");
    expect(card).not.toContain("2026-12-29");
  });
});
