// Purchase orders: made once, approved for exactly what was shown, decided once.
import { beforeAll, describe, expect, it } from "vitest";
import { KARACHI_TRADERS } from "../db/seed/sample-companies";
import { inTenantTransaction } from "../src/db";
import { decide, orderNumber, planDecision } from "../src/purchase-orders";
import { addStaff, as, key, live, newCompany, ok, refused, textOf, tokenOf, yes } from "./company";
import { LIVE_RETRY } from "./live-retry";
import { ownerRows } from "./owner-db";
import { type MadeOrder, type Review, orderArguments, startPacks } from "../widgets/shared/inventory";
import type { Connected } from "./oauth";

type Order = { number: string; status: string; total: number; lines: Array<{ code: string; quantity: number; received: number }> };

describe.skipIf(!live)("purchase orders (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let c: Awaited<ReturnType<typeof newCompany>>;
  let colleague: Connected;
  beforeAll(async () => {
    c = await newCompany("Orders", KARACHI_TRADERS);
    colleague = await addStaff(c.manager, "Orders Colleague");
  }, 120_000);
  const RICE = { supplier: "Indus Grains", lines: [{ product: "chawal", quantity: 36 }] };
  const make = async (who: Connected = c.staff, more: Record<string, unknown> = {}) =>
    ok<{ order: Order }>(await as(who, "create_purchase_order", { ...RICE, idempotency_key: key(), ...more })).order;
  const status = async (number: string) =>
    (await ownerRows<{ status: string }>(c.orgId, "select status from purchase_orders where org_id = $1 and order_number = $2", [c.orgId, orderNumber(number)]))[0]!.status;

  it("1. an order is saved once for the same request, waits for approval, and takes its prices from the supplier", async () => {
    const request = { ...RICE, note: "Morning delivery.", idempotency_key: key() };
    const both = await Promise.all([as(c.staff, "create_purchase_order", request), as(c.staff, "create_purchase_order", request)]);
    const [a, b] = both.map((r) => ok<{ result: string; order: Order }>(r));
    expect([a!.result, b!.result].sort()).toEqual(["already_saved", "saved"]);
    expect(a!.order.number).toBe(b!.order.number);
    expect(a!.order).toMatchObject({ status: "waiting", total: 54000, created_by: "Orders Staff", lines: [{ code: "RICE-5", quantity: 36, packs: 3, pack_price: 18000 }] });
    refused(await as(c.staff, "create_purchase_order", { ...request, lines: [{ product: "RICE-5", quantity: 48 }] }), /already used for a different order/);
  });

  it("2. refuses part packs, a product twice, and a product the supplier doesn't sell; warns below the smallest order", async () => {
    const create = (more: Record<string, unknown>) => as(c.staff, "create_purchase_order", { ...RICE, idempotency_key: key(), ...more });
    refused(await create({ lines: [{ product: "RICE-5", quantity: 30 }] }), /packs of 12 bag, so 30 isn't possible\. Ask the user: 24 or 36\?/);
    refused(await create({ lines: [{ product: "RICE-5", quantity: 12 }, { product: "chawal", quantity: 12 }] }), /on the order twice/);
    refused(await create({ lines: [{ product: "TEA-500", quantity: 10 }] }), /has no price here for TEA-500/);
    const small = await create({ lines: [{ product: "SUGAR-1", quantity: 20 }] });
    expect(ok(small)).toMatchObject({ order: { total: 3000, below_min_order: true } });
    expect(textOf(small)).toContain("below the supplier's smallest order of PKR 15,000");
  });

  it("3. staff can't approve, directly or with a manager's token", async () => {
    const { number } = await make();
    refused(await as(c.staff, "approve_purchase_order", { number }), /^Not allowed \(403\)/);
    const confirmation_token = tokenOf(await as(c.manager, "approve_purchase_order", { number }));
    refused(await as(c.staff, "approve_purchase_order", { number, confirmation_token }), /^Not allowed \(403\)/);
    expect(await status(number)).toBe("waiting");
  });

  it("4. the manager is shown the whole order, and the yes works for that order only", async () => {
    const [first, second] = [await make(), await make(c.staff, { lines: [{ product: "RICE-5", quantity: 48 }] })];
    const asked = await as(c.manager, "approve_purchase_order", { number: first.number });
    refused(asked, new RegExp(`Approve ${first.number} to Indus Grains: 36 bag of RICE-5 Basmati Rice 5 kg \\(3 × pack of 12\\) for PKR 54,000\\. Total PKR 54,000`));
    const confirmation_token = tokenOf(asked);
    refused(await as(c.manager, "approve_purchase_order", { number: second.number, confirmation_token }), /different action or different details/);
    expect(await status(second.number)).toBe("waiting");
    const done = ok<{ order: Order; order_text: string }>(await as(c.manager, "approve_purchase_order", { number: first.number, confirmation_token }));
    expect(done.order).toMatchObject({ status: "approved", decided_by: "Orders Manager" });
    expect(done.order_text).toContain("36 bag of RICE-5 Basmati Rice 5 kg");
    expect(await status(second.number)).toBe("waiting");
  });

  it("5. if the order is no longer what was shown, the yes doesn't count: before saving, and inside the transaction that saves", async () => {
    const { number } = await make();
    const n = orderNumber(number);
    const confirmation_token = tokenOf(await as(c.manager, "approve_purchase_order", { number }));
    const manager = { orgId: c.orgId, userId: c.manager.userId, role: "admin" as const };
    const { shown } = await inTenantTransaction(c.orgId, "read", (q) => planDecision(q, manager, n, "approved"));
    // The app has no way to do this, so the owner does it.
    await ownerRows(c.orgId, "update purchase_order_lines set quantity = 120 where org_id = $1 and order_number = $2", [c.orgId, n]);
    refused(await as(c.manager, "approve_purchase_order", { number, confirmation_token }), /different details, so nothing was changed/);
    await expect(inTenantTransaction(c.orgId, "write", (q) => decide(q, manager, n, "approved", shown))).rejects.toThrow(/Someone changed this while you were deciding/);
    expect(await status(number)).toBe("waiting");
  });

  it("6. an order can't be approved twice, even at the same moment, or after it was cancelled", async () => {
    const { number } = await make();
    const [t1, t2] = [tokenOf(await as(c.manager, "approve_purchase_order", { number })), tokenOf(await as(c.manager, "approve_purchase_order", { number }))];
    const both = await Promise.all([t1, t2].map((confirmation_token) => as(c.manager, "approve_purchase_order", { number, confirmation_token })));
    expect(both.filter((r) => !r.isError), JSON.stringify(both)).toHaveLength(1);
    refused(both.find((r) => r.isError)!, /already approved/);
    refused(await yes(c.manager, "approve_purchase_order", { number }), /already approved/);

    const other = await make();
    const early = tokenOf(await as(c.manager, "approve_purchase_order", { number: other.number }));
    ok(await yes(c.manager, "cancel_purchase_order", { number: other.number }));
    refused(await as(c.manager, "approve_purchase_order", { number: other.number, confirmation_token: early }), /already cancelled, so it can't be approved/);
    expect(await status(other.number)).toBe("cancelled");
  });

  it("7. staff cancel only their own waiting orders; a manager can cancel any", async () => {
    const mine = await make();
    refused(await as(colleague, "cancel_purchase_order", { number: mine.number }), /^Not allowed \(403\): staff can cancel only the orders they made/);
    ok(await yes(c.staff, "cancel_purchase_order", { number: mine.number }));
    const approved = await make();
    ok(await yes(c.manager, "approve_purchase_order", { number: approved.number }));
    refused(await as(c.staff, "cancel_purchase_order", { number: approved.number }), /^Not allowed \(403\)/);
    ok(await yes(c.manager, "cancel_purchase_order", { number: approved.number }));
  });

  it("8. goods are received only on an approved order, for a product on it, and count as received", async () => {
    const { number } = await make();
    const receive = (more: Record<string, unknown> = {}) => as(c.staff, "record_movement", { product: "RICE-5", type: "in", quantity: 36, purchase_order: number, idempotency_key: key(), ...more });
    refused(await receive(), /still waiting for a manager's approval/);
    ok(await yes(c.manager, "approve_purchase_order", { number }));
    refused(await receive({ product: "TEA-500" }), /isn't on PO-/);
    refused(await receive({ type: "out" }), /Only goods in can belong to a purchase order/);
    expect(ok(await receive())).toMatchObject({ result: "saved", purchase_order: { number, ordered: 36, received: 36 } });
    expect(ok<Order>(await as(c.staff, "get_purchase_order", { number })).lines[0]!.received).toBe(36);
    const listed = ok<{ orders: Array<{ number: string; fully_received: boolean }> }>(await as(c.staff, "list_purchase_orders", { status: "approved" }));
    expect(listed.orders.find((o) => o.number === number)).toMatchObject({ fully_received: true });
  });

  it("9. the reorder form: two presses at the same moment make one order, with the review's quantities; other quantities with the same key are refused", async () => {
    const shop = await newCompany("Form", KARACHI_TRADERS);
    const review = ok<Review>(await as(shop.staff, "review_reorders"));
    expect(new Set(review.suppliers.map((g) => g.order_key)).size).toBe(review.suppliers.length); // one key per supplier
    const group = review.suppliers.find((g) => g.supplier === "Indus Grains")!;
    const send = (packs: number[]) => as(shop.staff, "create_purchase_order", orderArguments(group, packs));
    const both = (await Promise.all([send(startPacks(group)), send(startPacks(group))])).map((r) => ok<MadeOrder>(r));
    expect(both.map((r) => r.result).sort()).toEqual(["already_saved", "saved"]);
    expect(both[0]!.order).toMatchObject({ number: both[1]!.order.number, status: "waiting", total: group.total, lines: [{ code: "RICE-5", quantity: 36 }] });
    refused(await send([5]), /idempotency_key was already used for a different order/); // the words the form looks for
    expect(await ownerRows(shop.orgId, "select 1 from purchase_orders where org_id = $1", [shop.orgId])).toHaveLength(3); // two samples and this one
  });
});
