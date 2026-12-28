// Stock: repeated requests, the first count, the last box, corrections, what to
// reorder, and who sees the value (NOTES.md rules 1, 2 and 5).
import { beforeAll, describe, expect, it } from "vitest";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { orderQuantity } from "../src/stock";
import { addProduct, as, key, live, movements, newCompany, ok, refused, textOf, tokenOf, yes } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { ownerRows } from "./owner-db";

describe("how much to order (offline)", () => {
  it("1. matches the example worked out by hand: target 50, stock 12, 10 on order, packs of 12 -> 28 needed -> 3 packs -> 36", () => {
    expect(orderQuantity({ target: 50, stock: 12, onOrder: 10, packSize: 12 })).toBe(36);
  });
  it("2. an exact number of packs isn't rounded further, and enough on order means nothing to order", () => {
    expect(orderQuantity({ target: 50, stock: 14, onOrder: 0, packSize: 12 })).toBe(36);
    expect(orderQuantity({ target: 50, stock: 13, onOrder: 0, packSize: 12 })).toBe(48);
    expect(orderQuantity({ target: 50, stock: 10, onOrder: 40, packSize: 12 })).toBe(0);
    expect(orderQuantity({ target: 50, stock: 10, onOrder: 60, packSize: 12 })).toBe(0);
  });
});

describe.skipIf(!live)("stock (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  beforeAll(async () => { c = await newCompany("Stock"); }, 120_000);
  const record = (who: "manager" | "staff", args: Record<string, unknown>) => as(c[who], "record_movement", { idempotency_key: key(), ...args });

  it("3. the first count comes first and only once; until then it is 'not counted', never zero; a count of 0 is allowed", async () => {
    const p = await addProduct(c.orgId);
    refused(await record("staff", { product: p.code, type: "in", quantity: 5 }), /hasn't been counted yet/);
    refused(await yes(c.manager, "correct_stock", { product: p.code, counted: 5 }), /hasn't been counted yet/);
    const listed = await as(c.staff, "list_stock", { status: "not_counted" });
    expect(textOf(listed)).toContain(`${p.code} ${p.name}: not counted yet`);
    expect(ok(await record("staff", { product: p.code, type: "opening", quantity: 0 }))).toMatchObject({ result: "saved", stock: 0 });
    refused(await record("staff", { product: p.code, type: "opening", quantity: 7 }), /was already counted/);
    refused(await record("staff", { product: p.code, type: "in", quantity: 0 }), /at least 1/);
  });

  it("4. the same request twice saves once; the same key with other details is refused", async () => {
    const p = await addProduct(c.orgId, 10);
    const request = { product: p.name, type: "in", quantity: 24, idempotency_key: key() };
    expect(ok(await record("staff", request))).toMatchObject({ result: "saved", code: p.code, name: p.name, stock: 34 });
    expect(ok(await record("staff", request))).toMatchObject({ result: "already_saved", stock: 34 });
    refused(await record("staff", { ...request, quantity: 25 }), /already used for a different movement/);
    expect(await movements(c.orgId, p.code)).toHaveLength(2);
  });

  it("5. a look-alike with a new key saves nothing and asks; a confirmed second delivery is its own row; after 10 minutes it is saved with a mention", async () => {
    const p = await addProduct(c.orgId, 10);
    const delivery = { product: p.code, type: "in", quantity: 24 };
    ok(await record("staff", delivery));
    const alike = await record("manager", delivery);
    refused(alike, /Nothing was saved: Stock Staff already recorded the same thing/);
    expect(await movements(c.orgId, p.code)).toHaveLength(2);
    expect(ok<{ stock: number; warnings: string[] }>(await record("manager", { ...delivery, separate: true }))).toMatchObject({ result: "saved", stock: 58, warnings: [expect.stringContaining("already recorded earlier today")] });
    expect(await movements(c.orgId, p.code)).toHaveLength(3);

    // Another product, with the same delivery recorded 11 minutes ago.
    const q = await addProduct(c.orgId, 10);
    await ownerRows(c.orgId, "insert into stock_movements (org_id, product_code, type, change, idempotency_key, recorded_by, recorded_at) values ($1, $2, 'in', 24, $3, $4, now() - interval '11 minutes')", [c.orgId, q.code, key(), c.staff.userId]);
    expect(ok(await record("staff", { ...delivery, product: q.code }))).toMatchObject({ result: "saved", stock: 58 });
  });

  it("6. two calls at the same moment: one key saves one row, and two keys for the same thing save one row and ask", async () => {
    const p = await addProduct(c.orgId, 10);
    const same = { product: p.code, type: "in", quantity: 5, idempotency_key: key() };
    const both = await Promise.all([record("staff", same), record("staff", same)]);
    expect(both.map((r) => ok(r).result).sort()).toEqual(["already_saved", "saved"]);
    const alike = await Promise.all([record("staff", { product: p.code, type: "out", quantity: 2 }), record("manager", { product: p.code, type: "out", quantity: 2 })]);
    expect(alike.filter((r) => !r.isError)).toHaveLength(1);
    refused(alike.find((r) => r.isError)!, /already recorded the same thing/);
    expect((await movements(c.orgId, p.code)).map((m) => m.change)).toEqual([10, 5, -2]);
  });

  it("7. two people taking the last box at the same moment: only one succeeds, and stock never goes below zero", async () => {
    for (let round = 0; round < 3; round++) {
      const p = await addProduct(c.orgId, 1);
      // separate: true, so it is the stock that stops the second, not the look-alike check.
      const take = { product: p.code, type: "out", quantity: 1, separate: true };
      const results = await Promise.all([record("staff", take), record("manager", take)]);
      expect(results.filter((r) => !r.isError), JSON.stringify(results)).toHaveLength(1);
      refused(results.find((r) => r.isError)!, /There are no .* left in stock, so nothing was saved/);
      expect((await movements(c.orgId, p.code)).map((m) => m.change)).toEqual([1, -1]);
    }
  });

  it("8. staff can't correct stock, not with a manager's token either; a manager's yes is for the numbers shown", async () => {
    const p = await addProduct(c.orgId, 10);
    const fix = { product: p.code, counted: 12 };
    refused(await as(c.staff, "correct_stock", fix), /^Not allowed \(403\)/);
    const asked = await as(c.manager, "correct_stock", fix);
    refused(asked, /from 10 to 12 box \(\+2\)/);
    const confirmation_token = tokenOf(asked);
    refused(await as(c.staff, "correct_stock", { ...fix, confirmation_token }), /^Not allowed \(403\)/);
    ok(await record("staff", { product: p.code, type: "out", quantity: 3 })); // the stock moves on
    refused(await as(c.manager, "correct_stock", { ...fix, confirmation_token }), /nothing was changed/);
    expect(ok(await yes(c.manager, "correct_stock", fix))).toMatchObject({ result: "corrected", before: 7, stock: 12 });
    expect((await movements(c.orgId, p.code)).map((m) => [m.type, m.change])).toEqual([["opening", 10], ["out", -3], ["correction", 5]]);
  });
});

describe.skipIf(!live)("the review and the dashboard, on the sample company (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  beforeAll(async () => { c = await newCompany("Sample", KARACHI_TRADERS); }, 120_000);

  it("9. the review suggests the quantities worked out by hand, and lists uncounted products without a suggestion", async () => {
    type Line = { code: string; stock: number; on_order: number; order_quantity: number; packs: number; line_total: number };
    const r = ok<{ suppliers: Array<{ supplier: string; total: number; lines: Line[] }>; not_counted: Array<{ code: string }> }>(await as(c.staff, "review_reorders"));
    expect(r.suppliers).toMatchObject([
      // Tea: 40 - 8 - 30 on a waiting order = 2, so one pack of 10.
      { supplier: "Clifton Wholesale", total: 8500, lines: [{ code: "TEA-500", stock: 8, on_order: 30, order_quantity: 10, packs: 1 }] },
      // Rice: 50 - 12 - 10 = 28, so three packs of 12.
      { supplier: "Indus Grains", total: 54000, lines: [{ code: "RICE-5", stock: 12, on_order: 10, order_quantity: 36, packs: 3 }] },
    ]);
    expect(r.suppliers.flatMap((s) => s.lines)).toHaveLength(2);
    expect(r.not_counted.map((p) => p.code)).toEqual(["SALT-800"]);
  });

  it("10. only managers see the total stock value: by hand 12×1,500 + 75×150 + 8×850 + 60×550 = 69,050", async () => {
    const manager = await as(c.manager, "get_stock_dashboard");
    expect(ok(manager)).toMatchObject({ products: 5, low: 2, out: 0, not_counted: 1, orders_waiting: 1, orders_on_the_way: 1, stock_value: { currency: "PKR", total: 69050, without_price: 0 } });
    const staff = await as(c.staff, "get_stock_dashboard");
    expect(ok(staff)).toMatchObject({ products: 5, stock_value: null });
    expect(JSON.stringify(staff)).not.toMatch(/69,?050|33,?000/);
    expect(textOf(staff)).toContain("Only managers see the total stock value");
  });
});
