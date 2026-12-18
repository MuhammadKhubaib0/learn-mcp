// Step 11: the draft-order tools through /mcp, live on the dev branch
// (step-17-dev), as signed-in users.
//
// What they prove:
// 1. The same person (one user ID) in two companies has two separate drafts:
//    a draft built while connected to one company is never seen from the other.
// 2. add_to_draft checks IDs in the caller's company only: another company's
//    product gets the same "not found" as an ID nobody has, and the draft is
//    not changed.
// 3. No price, draft ID, company or user can be passed in.
// 4. submit_draft uses create_order's rules: the order is charged the list
//    price IN THE DATABASE at the moment of submit (even if it changed since the
//    draft was viewed), and the draft is cleared only after the order is saved.
// 5. A retry after a lost clear (the same draft submitted twice) returns the
//    same order: no second order.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { env, exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { asUser, callTool, callConfirmed } from "./mcp-client";
import { type Connected, connect, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, ownerRows, seedBravo } from "./owner-db";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const PASSWORD = "correct-horse-battery"; // signUpAndConnect's default

const B_PRODUCT = "P9901"; // exists ONLY in company B
const NOBODY_PRODUCT = "P9998"; // no company has it

type DraftView = { draft: { draft_id: string; customer_id: string | null; lines: Array<{ product_id: string; quantity: number; unit_price_cents: number | null }> } | null };

describe.skipIf(!live)("draft orders through /mcp (live, step-17-dev)", { timeout: 60_000, retry: LIVE_RETRY }, () => {
  let a: Connected; // demo data
  let b: Connected; // Bravo data, plus a product only B has

  const orderCount = async (orgId: string) =>
    (await ownerRows<{ n: number }>(orgId, "select count(*)::int as n from orders where org_id = $1", [orgId]))[0]!.n;
  const listPrice = async (orgId: string, productId: string) =>
    (await ownerRows<{ p: number }>(orgId, "select list_price_cents::int as p from products where org_id = $1 and product_id = $2", [orgId, productId]))[0]!.p;

  beforeAll(async () => {
    a = await signUpAndConnect("Draft A");
    b = await signUpAndConnect("Draft B");
    await copyDemoInto(a.orgId);
    await seedBravo(b.orgId);
    await asOwner(b.orgId, (c) =>
      c.query("insert into products (org_id, product_id, name, category_id, list_price_cents) values ($1, $2, 'Bravo Draft Saffron', 'CAT01', 700000)", [b.orgId, B_PRODUCT]));
  }, 180_000);

  afterAll(async () => {
    await deleteCompany(a.orgId);
    await deleteCompany(b.orgId);
  }, 120_000);

  it("1. the same user ID in two companies has two separate drafts", async () => {
    // A person in A's company is added to B's company too (as a member), then
    // connects once per company: same user ID, two tokens, two companies.
    await env.DB.prepare(
      `insert into member (id, organizationId, userId, role, createdAt)
       select ?, ?, ?, 'member', createdAt from member where userId = ? limit 1`,
    ).bind(crypto.randomUUID(), b.orgId, a.userId, a.userId).run();
    const inA = await connect(a.email, PASSWORD, a.orgId);
    const inB = await connect(a.email, PASSWORD, b.orgId);
    const whoA = (await asUser(inA.accessToken, () => callTool("whoami"))).structuredContent as { orgId: string; userId: string };
    const whoB = (await asUser(inB.accessToken, () => callTool("whoami"))).structuredContent as { orgId: string; userId: string };
    expect(whoA.userId).toBe(whoB.userId);
    expect([whoA.orgId, whoB.orgId]).toEqual([a.orgId, b.orgId]);

    const addA = await asUser(inA.accessToken, () => callTool("add_to_draft", { customer_id: "C001", items: [{ product_id: "P002", quantity: 2 }] }));
    expect(addA.isError, addA.content[0]?.text).toBeFalsy();
    const seenFromB = await asUser(inB.accessToken, () => callTool("view_draft"));
    expect((seenFromB.structuredContent as DraftView).draft).toBeNull();

    await asUser(inB.accessToken, () => callTool("add_to_draft", { items: [{ product_id: "P001", quantity: 1 }] }));
    const draftA = (await asUser(inA.accessToken, () => callTool("view_draft"))).structuredContent as DraftView;
    const draftB = (await asUser(inB.accessToken, () => callTool("view_draft"))).structuredContent as DraftView;
    expect(draftA.draft!.lines.map((l) => [l.product_id, l.quantity])).toEqual([["P002", 2]]);
    expect(draftB.draft!.lines.map((l) => [l.product_id, l.quantity])).toEqual([["P001", 1]]);
    expect(draftB.draft!.customer_id).toBeNull();
    // B's view prices B's own P001 (Bravo's price), not the demo's.
    expect(draftB.draft!.lines[0]!.unit_price_cents).toBe(await listPrice(b.orgId, "P001"));
    expect(JSON.stringify(draftB)).not.toContain("Madina");

    // Two objects, named from the token's company and user.
    expect(tenantObjectName({ orgId: a.orgId, userId: whoA.userId })).not.toBe(tenantObjectName({ orgId: b.orgId, userId: whoB.userId }));
    await asUser(inA.accessToken, () => callConfirmed("clear_draft"));
    await asUser(inB.accessToken, () => callConfirmed("clear_draft"));
  }, 120_000);

  it("2. another company's product gets the same 'not found' as one nobody has, and the draft is unchanged", async () => {
    await asUser(a.accessToken, () => callTool("add_to_draft", { customer_id: "C003" }));
    const theirs = await asUser(a.accessToken, () => callTool("add_to_draft", { items: [{ product_id: B_PRODUCT, quantity: 1 }] }));
    const nobody = await asUser(a.accessToken, () => callTool("add_to_draft", { items: [{ product_id: NOBODY_PRODUCT, quantity: 1 }] }));
    expect(theirs.isError).toBe(true);
    expect(nobody.isError).toBe(true);
    expect(theirs.content[0]!.text.replace(B_PRODUCT, "X")).toBe(nobody.content[0]!.text.replace(NOBODY_PRODUCT, "X"));
    expect(JSON.stringify(theirs)).not.toContain("Bravo");
    const draft = (await asUser(a.accessToken, () => callTool("view_draft"))).structuredContent as DraftView;
    expect(draft.draft!.lines).toEqual([]);
    await asUser(a.accessToken, () => callConfirmed("clear_draft"));
  });

  it("3. refuses a price, a draft ID, a company or a user in the input", async () => {
    const tries: Array<[string, Record<string, unknown>, RegExp]> = [
      ["add_to_draft", { items: [{ product_id: "P001", quantity: 1, unit_price_cents: 1 }] }, /takes only product_id and quantity/],
      ["add_to_draft", { customer_id: "C001", draft_id: "x" }, /Unknown field\(s\): draft_id/],
      ["add_to_draft", { customer_id: "C001", org_id: b.orgId }, /Unknown field\(s\): org_id/],
      ["submit_draft", { draft_id: "x" }, /Unknown field\(s\): draft_id/],
      ["view_draft", { user_id: b.userId }, /Unknown field\(s\): user_id/],
      ["clear_draft", { org_id: b.orgId }, /Unknown field\(s\): org_id/],
    ];
    for (const [tool, args, error] of tries) {
      const result = await asUser(a.accessToken, () => callTool(tool, args));
      expect(result.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(result.content[0]!.text).toMatch(error);
    }
    expect((await asUser(a.accessToken, () => callTool("view_draft"))).structuredContent).toEqual({ draft: null });
  });

  it("4. submit_draft charges the price in the database at submit time, then clears the draft", async () => {
    const empty = await asUser(a.accessToken, () => callTool("submit_draft"));
    expect(empty.isError).toBe(true);
    expect(empty.content[0]!.text).toMatch(/no products yet/);

    await asUser(a.accessToken, () => callTool("add_to_draft", { customer_id: "C003", items: [{ product_id: "P007", quantity: 2 }, { product_id: "P001", quantity: 1 }] }));
    const viewed = (await asUser(a.accessToken, () => callTool("view_draft"))).structuredContent as DraftView;
    const shownPrice = viewed.draft!.lines.find((l) => l.product_id === "P007")!.unit_price_cents!;
    expect(shownPrice).toBe(await listPrice(a.orgId, "P007"));

    // The price changes after the draft was viewed: the order gets the NEW one.
    await asOwner(a.orgId, (c) => c.query("update products set list_price_cents = list_price_cents + 1234 where org_id = $1 and product_id = 'P007'", [a.orgId]));
    const before = await orderCount(a.orgId);
    const submitted = await asUser(a.accessToken, () => callTool("submit_draft"));
    expect(submitted.isError, submitted.content[0]?.text).toBeFalsy();
    const out = submitted.structuredContent as { order: { order_id: string; customer_id: string; lines: Array<{ product_id: string; quantity: number; unit_price_cents: number }> }; replayed: boolean; draft_cleared: boolean };
    expect(out.replayed).toBe(false);
    expect(out.draft_cleared).toBe(true);
    expect(out.order.customer_id).toBe("C003");
    expect(out.order.lines.find((l) => l.product_id === "P007")).toMatchObject({ quantity: 2, unit_price_cents: shownPrice + 1234 });
    expect(await orderCount(a.orgId)).toBe(before + 1);
    const saved = await ownerRows<{ created_by: string; idempotency_key: string }>(a.orgId,
      "select created_by, idempotency_key from orders where org_id = $1 and order_id = $2", [a.orgId, out.order.order_id]);
    expect(saved[0]!.created_by).toBe(a.userId);
    expect(saved[0]!.idempotency_key).toMatch(/^[0-9a-f-]{36}$/); // the draft's ID
    expect((await asUser(a.accessToken, () => callTool("view_draft"))).structuredContent).toEqual({ draft: null });
  });

  it("5. the same draft submitted again (a lost clear) returns the same order, never a second one", async () => {
    await asUser(a.accessToken, () => callTool("add_to_draft", { customer_id: "C002", items: [{ product_id: "P003", quantity: 4 }] }));
    const first = await asUser(a.accessToken, () => callTool("submit_draft"));
    const order = (first.structuredContent as { order: { order_id: string; idempotency_key?: string } }).order;
    const [{ idempotency_key: draftId }] = await ownerRows<{ idempotency_key: string }>(a.orgId,
      "select idempotency_key from orders where org_id = $1 and order_id = $2", [a.orgId, order.order_id]) as [{ idempotency_key: string }];

    // Put the same draft back, as if clearing it had failed after the order was saved.
    const stub = exports.UserState.getByName(tenantObjectName({ orgId: a.orgId, userId: a.userId }));
    await runInDurableObject(stub, (_instance: UserState, state) => {
      const now = Date.now();
      state.storage.sql.exec("insert into draft (only, draft_id, customer_id, created_at, updated_at) values (1, ?, 'C002', ?, ?)", draftId, now, now);
      state.storage.sql.exec("insert into draft_lines (product_id, quantity, position) values ('P003', 4, 1)");
    });

    const before = await orderCount(a.orgId);
    const again = await asUser(a.accessToken, () => callTool("submit_draft"));
    expect(again.isError, again.content[0]?.text).toBeFalsy();
    expect(again.structuredContent).toMatchObject({ order: { order_id: order.order_id }, replayed: true, draft_cleared: true });
    expect(await orderCount(a.orgId)).toBe(before);
  });
});
