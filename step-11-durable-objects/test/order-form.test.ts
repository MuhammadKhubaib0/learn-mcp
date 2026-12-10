// Step 09: the OrderForm screen's server side, live on the dev branch.
// The form calls create_order back through the host with the arguments
// widgets/shared/order-form.ts builds (the SAME function the widget uses), so
// these tests send exactly what the widget sends, as the signed-in user.
//
// The five cross-tenant checks from the plan:
// 1. open_order_form lists only the caller's own customers and products.
// 2. Another company's customer ID gets the same "not found" as an ID nobody has.
// 3. Another company's product ID gets the same "not found" as an ID nobody has.
// 4. An extra org_id (or any company or user field) is refused, and nothing is saved.
// 5. Prices come from the database, not the widget: a price field is refused,
//    and the order is charged the list price in the database at that moment,
//    even if it changed after the form showed it.
// Plus: a retry with the same idempotency key returns the same order, not a second one.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { env } from "cloudflare:workers";
import { type CreatedOrder, type OrderFormData, createOrderArguments, newIdempotencyKey } from "../widgets/shared/order-form";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { BRAVO, asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows, seedBravo } from "./owner-db";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");

// IDs that exist ONLY in company B. (BRAVO reuses the demo's C001 and P001 on
// purpose; these don't, so "not found" for A can only come from isolation.)
const B_CUSTOMER = "C9901";
const B_PRODUCT = "P9901";
// IDs no company has.
const NOBODY_CUSTOMER = "C9998";
const NOBODY_PRODUCT = "P9998";

describe.skipIf(!live)("OrderForm: open_order_form and create_order as the screen uses them (live, dev branch)", { retry: LIVE_RETRY }, () => {
  let a: Connected;
  let b: Connected;

  const orderCount = async (orgId: string) =>
    (await ownerRows<{ n: number }>(orgId, "select count(*)::int as n from orders where org_id = $1", [orgId]))[0]!.n;

  beforeAll(async () => {
    a = await signUpAndConnect("Form A");
    b = await signUpAndConnect("Form B");
    await copyDemoInto(a.orgId);
    await seedBravo(b.orgId);
    await asOwner(b.orgId, async (c) => {
      await c.query("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, 'Bravo Form Buyer', 'form@bravo.example', $3)", [b.orgId, B_CUSTOMER, BRAVO.city]);
      await c.query("insert into products (org_id, product_id, name, category_id, list_price_cents) values ($1, $2, 'Bravo Form Saffron', 'CAT01', 700000)", [b.orgId, B_PRODUCT]);
    });
  }, 180_000);

  afterAll(async () => {
    await deleteCompany(a.orgId);
    await deleteCompany(b.orgId);
  }, 120_000);

  it("1. open_order_form lists only the caller's own customers and products", async () => {
    const formA = await asUser(a.accessToken, () => callTool("open_order_form", {}));
    expect(formA.isError, formA.content[0]?.text).toBeFalsy();
    const dataA = formA.structuredContent as unknown as OrderFormData;
    expect(dataA.customers.length).toBeGreaterThan(0);
    expect(dataA.products.length).toBeGreaterThan(0);
    expect(dataA.customers.map((c) => c.customer_id)).not.toContain(B_CUSTOMER);
    expect(dataA.products.map((p) => p.product_id)).not.toContain(B_PRODUCT);
    expect(JSON.stringify(formA)).not.toContain("Bravo");

    const formB = await asUser(b.accessToken, () => callTool("open_order_form", {}));
    const dataB = formB.structuredContent as unknown as OrderFormData;
    expect(dataB.customers.map((c) => c.customer_id).sort()).toEqual(["C001", B_CUSTOMER]);
    expect(dataB.products.map((p) => p.product_id).sort()).toEqual(["P001", B_PRODUCT]);
    expect(JSON.stringify(formB)).not.toContain("Madina"); // a demo customer only A has
  }, 60_000);

  it("2. another company's customer ID gets the same 'not found' as an ID nobody has", async () => {
    const before = [await orderCount(a.orgId), await orderCount(b.orgId)];
    const theirs = await asUser(a.accessToken, () =>
      callTool("create_order", createOrderArguments(B_CUSTOMER, [{ product_id: "P001", quantity: 1 }], newIdempotencyKey())));
    const nobody = await asUser(a.accessToken, () =>
      callTool("create_order", createOrderArguments(NOBODY_CUSTOMER, [{ product_id: "P001", quantity: 1 }], newIdempotencyKey())));
    expect(theirs.isError).toBe(true);
    expect(nobody.isError).toBe(true);
    // Word for word the same once the ID is blanked out: nothing tells A that B has it.
    expect(theirs.content[0]!.text.replace(B_CUSTOMER, "<id>")).toBe(nobody.content[0]!.text.replace(NOBODY_CUSTOMER, "<id>"));
    expect(theirs.content[0]!.text).toContain("Nothing was saved");
    expect(JSON.stringify(theirs)).not.toContain("Bravo");
    expect([await orderCount(a.orgId), await orderCount(b.orgId)]).toEqual(before);
  }, 60_000);

  it("3. another company's product ID gets the same 'not found' as an ID nobody has", async () => {
    const before = [await orderCount(a.orgId), await orderCount(b.orgId)];
    const theirs = await asUser(a.accessToken, () =>
      callTool("create_order", createOrderArguments("C001", [{ product_id: B_PRODUCT, quantity: 1 }], newIdempotencyKey())));
    const nobody = await asUser(a.accessToken, () =>
      callTool("create_order", createOrderArguments("C001", [{ product_id: NOBODY_PRODUCT, quantity: 1 }], newIdempotencyKey())));
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0]!.text.replace(B_PRODUCT, "<id>")).toBe(nobody.content[0]!.text.replace(NOBODY_PRODUCT, "<id>"));
    expect(JSON.stringify(theirs)).not.toContain("Saffron");
    expect([await orderCount(a.orgId), await orderCount(b.orgId)]).toEqual(before);
  }, 60_000);

  it("4. an extra org_id (or any company or user field) is refused, and nothing is saved anywhere", async () => {
    // What the widget itself sends: never a company, a user or a price.
    const args = createOrderArguments("C001", [{ product_id: "P001", quantity: 1 }], newIdempotencyKey());
    expect(Object.keys(args).sort()).toEqual(["customer_id", "idempotency_key", "items"]);

    const before = [await orderCount(a.orgId), await orderCount(b.orgId)];
    for (const field of ["org_id", "orgId", "company_id", "user_id"]) {
      // A tampered widget aims the order at B, with B's own customer and product.
      const tampered = { ...createOrderArguments(B_CUSTOMER, [{ product_id: B_PRODUCT, quantity: 1 }], newIdempotencyKey()), [field]: b.orgId };
      const result = await asUser(a.accessToken, () => callTool("create_order", tampered));
      expect(result.isError, field).toBe(true);
      expect(result.content[0]!.text, field).toContain(`Unknown field(s): ${field}`);
    }
    expect([await orderCount(a.orgId), await orderCount(b.orgId)]).toEqual(before);
  }, 60_000);

  it("5. prices come from the database, not the widget", async () => {
    // A price on a line, or a total, is refused before anything runs.
    const line = await asUser(a.accessToken, () =>
      callTool("create_order", { customer_id: "C001", items: [{ product_id: "P001", quantity: 1, unit_price_cents: 1 }], idempotency_key: newIdempotencyKey() }));
    expect(line.isError).toBe(true);
    expect(line.content[0]!.text).toContain("Each line takes only product_id and quantity");
    const total = await asUser(a.accessToken, () =>
      callTool("create_order", { ...createOrderArguments("C001", [{ product_id: "P001", quantity: 1 }], newIdempotencyKey()), total_cents: 1 }));
    expect(total.isError).toBe(true);
    expect(total.content[0]!.text).toContain("Unknown field(s): total_cents");

    // The form shows a price; then the list price changes before the user presses Create.
    const form = (await asUser(a.accessToken, () => callTool("open_order_form", {}))).structuredContent as unknown as OrderFormData;
    const shown = form.products.find((p) => p.product_id === "P002")!;
    const newCents = shown.list_price_cents + 12_345;
    await asOwner(a.orgId, (c) => c.query("update products set list_price_cents = $2 where org_id = $1 and product_id = 'P002'", [a.orgId, newCents]));

    const created = await asUser(a.accessToken, () =>
      callTool("create_order", createOrderArguments("C002", [{ product_id: "P002", quantity: 3 }], newIdempotencyKey())));
    expect(created.isError, created.content[0]?.text).toBeFalsy();
    const order = (created.structuredContent as unknown as CreatedOrder).order;
    // Charged the price in the database at that moment, not the one the form showed.
    expect(order.lines[0]!.unit_price_rupees).toBe(newCents / 100);
    expect(order.lines[0]!.unit_price_rupees).not.toBe(shown.list_price_rupees);
    const [stored] = await ownerRows<{ unit_price_cents: string }>(a.orgId,
      "select unit_price_cents::text as unit_price_cents from order_items where org_id = $1 and order_id = $2", [a.orgId, order.order_id]);
    expect(Number(stored!.unit_price_cents)).toBe(newCents);
  }, 60_000);

  it("a retry with the same idempotency key returns the same order instead of a second one", async () => {
    const key = newIdempotencyKey();
    const args = createOrderArguments("C003", [{ product_id: "P001", quantity: 2 }], key);
    const before = await orderCount(a.orgId);
    const first = await asUser(a.accessToken, () => callTool("create_order", args));
    const retry = await asUser(a.accessToken, () => callTool("create_order", args));
    const o1 = first.structuredContent as unknown as CreatedOrder;
    const o2 = retry.structuredContent as unknown as CreatedOrder;
    expect(o1.replayed).toBe(false);
    expect(o2.replayed).toBe(true);
    expect(o2.order.order_id).toBe(o1.order.order_id);
    expect(await orderCount(a.orgId)).toBe(before + 1);
  }, 60_000);
});
