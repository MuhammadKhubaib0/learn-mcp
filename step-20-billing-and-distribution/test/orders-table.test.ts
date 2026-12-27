// Step 09: the OrdersTable screen's server side, live on the dev branch.
// - The screen's Next page button calls list_orders again with the arguments
//   widgets/shared/orders.ts builds (the SAME function the widget uses), and
//   gets the next page of the SAME company, chosen by the token.
// - Another company replaying that cursor, or a widget slipping in a company
//   field, gets nothing of the first company.
// - A hostile customer name comes back unchanged as data (the widget renders it
//   as text; the preview checks that side), and pages stay within the payload budget.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { env } from "cloudflare:workers";
import { nextPageArguments, type OrdersPage } from "../widgets/shared/orders";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { asOwner, copyDemoInto, deleteCompany, ownerLive, seedBravo } from "./owner-db";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const HOSTILE = `<img src=x onerror="window.__xss=1">`;
// Under the ~130 KB the build-mcp-app skill budgets for, with plenty of room.
const PAGE_BUDGET_BYTES = 30_000;

describe.skipIf(!live)("OrdersTable: list_orders as the screen uses it (live, dev branch)", { retry: LIVE_RETRY }, () => {
  let a: Connected;
  let b: Connected;

  beforeAll(async () => {
    a = await signUpAndConnect("Table A");
    b = await signUpAndConnect("Table B");
    await copyDemoInto(a.orgId);
    await seedBravo(b.orgId);
    // One of A's customers gets an HTML attack as its name (test data only).
    await asOwner(a.orgId, (c) => c.query("update customers set name = $2 where org_id = $1 and customer_id = 'C001'", [a.orgId, HOSTILE]));
  }, 180_000);

  afterAll(async () => {
    await deleteCompany(a.orgId);
    await deleteCompany(b.orgId);
  }, 120_000);

  it("Next page: the widget's arguments return the next page of the same company", async () => {
    const first = await asUser(a.accessToken, () => callTool("list_orders", { limit: 5 }));
    const p1 = first.structuredContent as unknown as OrdersPage;
    expect(p1.page).toMatchObject({ returned: 5, has_more: true });
    const args = nextPageArguments(p1, 5, p1.page.next_cursor!);
    expect(Object.keys(args).sort()).toEqual(["cursor", "limit"]); // no filters were set, and never a company
    const second = await asUser(a.accessToken, () => callTool("list_orders", args));
    const p2 = second.structuredContent as unknown as OrdersPage;
    expect(second.isError).toBeFalsy();
    expect(p2.page.total_matching).toBe(p1.page.total_matching);
    const ids1 = p1.orders.map((o) => o.order_id);
    expect(p2.orders.some((o) => ids1.includes(o.order_id))).toBe(false);
  }, 60_000);

  it("Next page keeps the filters the model chose", async () => {
    const first = await asUser(a.accessToken, () => callTool("list_orders", { customer_id: "C001", limit: 1 }));
    const p1 = first.structuredContent as unknown as OrdersPage;
    expect(p1.page.has_more).toBe(true);
    const args = nextPageArguments(p1, 1, p1.page.next_cursor!);
    expect(args).toMatchObject({ customer_id: "C001", limit: 1 });
    const p2 = (await asUser(a.accessToken, () => callTool("list_orders", args))).structuredContent as unknown as OrdersPage;
    expect(p2.orders.every((o) => o.customer_id === "C001")).toBe(true);
  }, 60_000);

  it("another company replaying A's cursor sees none of A's orders", async () => {
    const p1 = (await asUser(a.accessToken, () => callTool("list_orders", { limit: 5 }))).structuredContent as unknown as OrdersPage;
    const replay = await asUser(b.accessToken, () => callTool("list_orders", nextPageArguments(p1, 5, p1.page.next_cursor!)));
    const seen = JSON.stringify(replay);
    for (const o of p1.orders) expect(seen).not.toContain(o.customer);
    expect(seen).not.toContain("Madina"); // a demo customer only A has
  }, 60_000);

  it("a widget can't add a company field: list_orders refuses it", async () => {
    const result = await asUser(a.accessToken, () => callTool("list_orders", { limit: 5, org_id: b.orgId }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Unknown field(s): org_id");
  }, 60_000);

  it("a hostile customer name comes back unchanged, as data for the screen to show as text", async () => {
    const result = await asUser(a.accessToken, () => callTool("list_orders", { customer_id: "C001", limit: 3 }));
    const page = result.structuredContent as unknown as OrdersPage;
    expect(page.orders.length).toBeGreaterThan(0);
    for (const o of page.orders) expect(o.customer).toBe(HOSTILE);
    expect(result.content[0]!.text).toContain(HOSTILE); // the text answer is plain text for the model
  }, 60_000);

  it("the biggest page (50 orders) stays within the payload budget", async () => {
    const result = await asUser(a.accessToken, () => callTool("list_orders", { limit: 50 }));
    expect((result.structuredContent as unknown as OrdersPage).page.returned).toBe(50);
    expect(JSON.stringify(result).length).toBeLessThan(PAGE_BUDGET_BYTES);
  }, 60_000);
});
