// Products, their names, suppliers and prices (NOTES.md rule 3).
import { beforeAll, describe, expect, it } from "vitest";
import { cleanText, closest } from "../src/matching";
import { addProduct, as, code, live, newCompany, ok, refused, textOf, tokenOf, yes } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { ownerRows } from "./owner-db";

describe("close spellings (offline)", () => {
  const known = [{ label: "SUGAR-1 Sugar 1 kg", name: "Sugar 1 kg" }, { label: "SUGAR-1 Sugar 1 kg", name: "cheeni" }, { label: "RICE-5 Basmati Rice 5 kg", name: "Basmati Rice 5 kg" }, { label: "TEA-500 Black Tea 500 g", name: "Black Tea 500 g" }];

  it("1. suggests names with close spelling, each product once, and nothing unrelated", () => {
    expect(closest("sugr", known)).toEqual(["SUGAR-1 Sugar 1 kg"]);
    expect(closest("basmti rice", known)).toEqual(["RICE-5 Basmati Rice 5 kg"]);
    expect(closest("shakkar", known)).toEqual([]); // sugar in Urdu, but not spelled like it
    expect(closest("Soap 5 kg", known)).toEqual([]); // the same size isn't the same thing
  });

  it("2. gives at most five", () => {
    expect(closest("thing", Array.from({ length: 9 }, (_, i) => ({ label: `P-${i}`, name: `thing ${i}` })))).toHaveLength(5);
  });

  it("3. text is stored without invisible characters or extra spaces", () => {
    expect(cleanText("  Black\u200b   Tea ")).toBe("Black Tea");
  });
});

describe.skipIf(!live)("products and suppliers (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  let other: Awaited<ReturnType<typeof newCompany>>;
  beforeAll(async () => {
    c = await newCompany("Catalog");
    other = await newCompany("Other Catalog");
  }, 120_000);
  const unique = (word: string) => `${word} ${crypto.randomUUID().slice(0, 6)}`;
  const levels = { unit: "Bag", reorder_level: 5, target_level: 20 };

  it("4. a product is found by code, name or other name, whatever the capitals, spaces or invisible characters", async () => {
    const [id, name, nick] = [code(), unique("Brown Sugar"), unique("چینی")];
    const made = ok<{ result: string; product: { unit: string } }>(await as(c.manager, "save_product", { code: id.toLowerCase(), name, ...levels, other_names: [nick] }));
    expect(made).toMatchObject({ result: "added", product: { code: id, name, unit: "bag", other_names: [nick] } });
    for (const typed of [id.toLowerCase(), `  ${name.toUpperCase()} `, name.replace(" ", "   "), `${name.slice(0, 3)}\u200b${name.slice(3)}`, nick]) {
      expect(ok(await as(c.staff, "get_product", { product: typed })), typed).toMatchObject({ code: id, name, stock: null, status: "not_counted" });
    }
  });

  it("5. a name that isn't exact saves nothing and lists close spellings, even one; with nothing close it asks for the usual name", async () => {
    const p = await addProduct(c.orgId, 10, unique("Turmeric"));
    const near = await as(c.staff, "record_movement", { product: "Turmerik", type: "in", quantity: 3, idempotency_key: crypto.randomUUID() });
    refused(near, /Ask the user which one they mean, even if only one is listed/);
    expect(textOf(near)).toContain(`${p.code} ${p.name}`);
    const far = await as(c.staff, "record_movement", { product: "zzqqxx", type: "in", quantity: 3, idempotency_key: crypto.randomUUID() });
    refused(far, /Nothing here is spelled like it either\. Ask the user for the product's usual name or its code/);
    expect(ok(await as(c.staff, "get_product", { product: p.code })).stock).toBe(10);
  });

  it("6. one name can't belong to two products in a company, in either table, and the error names the owner; another company may use it", async () => {
    const [name, nick] = [unique("Ghee"), unique("desi")];
    const first = code();
    ok(await as(c.manager, "save_product", { code: first, name, ...levels, other_names: [nick] }));
    for (const clash of [{ name: name.toUpperCase() }, { name: nick }, { name: unique("Fine"), other_names: [name] }, { name: unique("Fine"), other_names: [nick] }, { name: first.toLowerCase() }]) {
      refused(await as(c.manager, "save_product", { code: code(), ...levels, ...clash }), new RegExp(`already belongs to ${first}`));
    }
    ok(await as(other.manager, "save_product", { code: first, name, ...levels, other_names: [nick] }));
  });

  it("7. two save_product calls at the same moment can't give one name to two products, also across the two tables", async () => {
    for (let round = 0; round < 3; round++) {
      const name = unique("Race");
      // One as a product's name, one as another's nickname: no single index covers both.
      const results = await Promise.all([
        as(c.manager, "save_product", { code: code(), name, ...levels }),
        as(c.manager, "save_product", { code: code(), name: unique("Fine"), ...levels, other_names: [name] }),
      ]);
      expect(results.filter((r) => !r.isError), JSON.stringify(results)).toHaveLength(1);
      refused(results.find((r) => r.isError)!, /already belongs to/);
      const owners = await ownerRows(c.orgId, `select code from products where org_id = $1 and name_key(name) = name_key($2)
        union all select product_code from product_other_names where org_id = $1 and name_key(name) = name_key($2)`, [c.orgId, name]);
      expect(owners).toHaveLength(1);
    }
  });

  it("8. changing a product asks first and says what changes; a yes doesn't count once the product has changed again", async () => {
    const p = await addProduct(c.orgId);
    const change = { code: p.code, target_level: 50 };
    const asked = await as(c.manager, "save_product", change);
    refused(asked, /target level from 20 to 50/);
    ok(await yes(c.manager, "save_product", { code: p.code, reorder_level: 8 })); // meanwhile, another change
    refused(await as(c.manager, "save_product", { ...change, confirmation_token: tokenOf(asked) }), /nothing was changed/);
    expect(ok(await as(c.manager, "get_product", { product: p.code }))).toMatchObject({ reorder_level: 8, target_level: 20 });
    expect(ok(await as(c.manager, "save_product", { code: p.code, reorder_level: 8 }))).toMatchObject({ result: "no_change" });
    refused(await as(c.manager, "save_product", { code: p.code, target_level: 8 }), /must be higher than reorder_level/);
  });

  it("9. suppliers and prices: adding is direct, changing asks, and one supplier is preferred", async () => {
    const p = await addProduct(c.orgId, 4);
    const [first, second] = [unique("Alpha Foods"), unique("Beta Foods")];
    for (const name of [first, second]) ok(await as(c.manager, "save_supplier", { name, delivery_days: 2, min_order: 500.5, note: "Closed on Fridays." }));
    expect(ok(await as(c.manager, "save_supplier_price", { product: p.code, supplier: first, pack_size: 10, pack_price: 99.95 }))).toMatchObject({ result: "added", price: { preferred: true } });
    expect(ok(await as(c.manager, "save_supplier_price", { product: p.code, supplier: second, pack_size: 5, pack_price: 60 }))).toMatchObject({ result: "added", price: { preferred: false } });
    refused(await as(c.manager, "save_supplier_price", { product: p.code, supplier: second, preferred: true }), /preferred supplier instead of Alpha/);
    ok(await yes(c.manager, "save_supplier_price", { product: p.code, supplier: second, preferred: true }));
    const seen = ok<{ suppliers: Array<{ supplier: string; preferred: boolean }> }>(await as(c.staff, "get_product", { product: p.code }));
    expect(seen.suppliers.map((s) => [s.supplier, s.preferred])).toEqual([[second, true], [first, false]]);
    refused(await as(c.manager, "save_supplier", { name: second, new_name: first }), /already called/);
    expect(ok(await yes(c.manager, "save_supplier", { name: second, note: "" }))).toMatchObject({ result: "changed", supplier: { note: null, min_order: 500.5 } });
    expect(textOf(await as(c.staff, "list_suppliers"))).toContain(first);
  });

  it("10. staff can't change products, suppliers, prices or settings, and settings ask first", async () => {
    for (const [tool, args] of [
      ["save_product", { code: code(), name: unique("Staff"), ...levels }], ["save_supplier", { name: unique("Staff"), delivery_days: 1 }],
      ["save_supplier_price", { product: "x", supplier: "y", pack_size: 1, pack_price: 1 }], ["update_company_settings", { currency: "USD" }],
    ] as const) refused(await as(c.staff, tool, args), /^Not allowed \(403\)/);
    refused(await as(c.manager, "update_company_settings", { currency: "USD" }), /currency from PKR to USD.*nothing is converted/);
    refused(await as(c.manager, "update_company_settings", { time_zone: "Mars/Base" }), /isn't known/);
    expect(ok(await yes(c.manager, "update_company_settings", { currency: "USD" }))).toMatchObject({ settings: { currency: "USD", time_zone: "Asia/Karachi" } });
  });
});
