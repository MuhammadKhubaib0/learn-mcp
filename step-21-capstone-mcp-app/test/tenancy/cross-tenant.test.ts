// The cross-tenant suite (book lesson 19.12): act as company A and try to reach
// company B through every door the server has. Every attempt must fail. Both
// companies' rows are in the same tables, so row-level security is what keeps
// them apart.
//
// The doors, one test each:
//   1. every tool answers only from A's own data;
//   2. B's audit cursor, and a field naming B;
//   3. resources, prompts and skills, also with a guessed address;
//   4. queries with no company filter: row-level security alone;
//   5. a token naming B, and the company picker;
//   6. A's manager tools aimed at B's people;
//   7. access after removal from B;
//   8. every inventory tool that reads, with both companies full of data;
//   9. every inventory tool that takes a name or a number, aimed at B's things;
//   10. foreign keys: no row of A can point at a row of B.
// A's confirmation used by B is in confirm.test.ts (test 12).
//
// Live: needs the dev branch (.dev.vars); without it, it skips rather than pass by
// testing nothing. It uses new company IDs every run and deletes no database rows.

import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { LIVE_RETRY } from "../live-retry";
import { writeAudit } from "../../src/audit";
import { ORG_CLAIM } from "../../src/auth-options";
import { inTenantTransaction } from "../../src/db";
import { resolveTenant, tenantKey } from "../../src/tenant";
import { PRODUCTS_URI, SUPPLIERS_URI } from "../../src/resources";
import { NOTES_URI } from "../../src/skills";
import { WIDGET_URIS } from "../../src/widgets";
import { MODERN_VERSION, asUser, callConfirmed, callTool } from "../mcp-client";
import { BASE, type Connected, connect, cookiesFrom, postJson, signUpAndConnect, uniqueEmail } from "../oauth";
import { ownerLive, ownerRows } from "../owner-db";
import { KARACHI_TRADERS, LAHORE_MART } from "../../db/seed/sample-companies";
import { as, fill, key, ok, refused, yes } from "../company";

const live = ownerLive && /^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? "");
const A_PASSWORD = "correct-horse-battery"; // signUpAndConnect's default

// A JSON-RPC call to /mcp that returns whatever comes back (status and body),
// for doors that may answer with an error instead of a result.
async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const name = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : undefined;
  const response = await exports.default!.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method,
      params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "cross-tenant", version: "0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }),
  }));
  const text = await response.text();
  const json = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:"))?.slice(5) ?? "{}");
  return { status: response.status, text, body: JSON.parse(json || "{}") as { result?: unknown; error?: { message: string } } };
}

const BUSINESS = ["company_settings", "products", "product_other_names", "suppliers", "product_suppliers", "purchase_orders", "purchase_order_lines", "stock_movements"];

describe.skipIf(!live)("cross-tenant: company A tries to reach company B (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let a: Connected;
  let b: Connected;
  const bNonce = crypto.randomUUID();
  const B_KEY = key();
  const asA = <T>(run: () => Promise<T>) => asUser(a.accessToken, run);
  // Everything that would prove a leak if it showed up in an answer to A.
  const noLeak = (value: unknown, where: string) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    // "sabun" is left out: a test types it, and only B has it.
    for (const secret of [b.orgId, b.userId, b.email, "Bravo Only", "Sella", "Ravi", "Bilal", "Bath Soap", "SOAP-3", "Long-life", "MILK-1", "sack", "7777", "7,777", "5333", "3111"]) expect(text, `${where} leaked "${secret}"`).not.toContain(secret);
  };
  const auditCount = async (orgId: string) => (await ownerRows(orgId, "select 1 from audit_log where org_id = $1", [orgId])).length;

  beforeAll(async () => {
    a = await signUpAndConnect("Alpha Manager");
    b = await signUpAndConnect("Bravo Only Manager");
    // Something of each company's to find: an audit row each, and a used confirmation of B's.
    for (const c of [a, b]) await writeAudit({ orgId: c.orgId, userId: c.userId, action: "get_started", outcome: "ok" });
    await inTenantTransaction(b.orgId, "write", (q) => q("insert into used_confirmations (org_id, nonce) values ($1, $2)", [b.orgId, bNonce]));
    // Both companies use the code RICE-5, for different products.
    await Promise.all([fill(a, KARACHI_TRADERS), fill(b, LAHORE_MART)]);
    // An order number that only B has.
    await ownerRows(b.orgId, `insert into purchase_orders (org_id, order_number, supplier_id, idempotency_key, created_by)
      select $1, 900, supplier_id, $2, $3 from suppliers where org_id = $1`, [b.orgId, B_KEY, b.userId]);
    await ownerRows(b.orgId, "insert into purchase_order_lines (org_id, order_number, product_code, quantity, pack_size, pack_price) values ($1, 900, 'SOAP-3', 24, 24, 5333)", [b.orgId]);
  }, 120_000);

  it("1. every tool answers A from A's data only, and B's rows are really there", async () => {
    expect(await auditCount(b.orgId)).toBeGreaterThan(0);
    for (const tool of ["get_started", "list_company_members", "get_audit_log"]) {
      const result = await asA(() => callTool(tool));
      expect(result.isError, `${tool}: ${JSON.stringify(result)}`).toBeFalsy();
      expect(JSON.stringify(result), tool).toContain(a.userId);
      noLeak(result, tool);
    }
  });

  it("2. B's audit cursor shows A nothing of B's, and a field naming B is refused", async () => {
    const [row] = await ownerRows<{ at: string; id: string }>(b.orgId,
      `select to_char((at + interval '1 minute') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, audit_id::text as id
         from audit_log where org_id = $1 order by at desc limit 1`, [b.orgId]);
    const cursor = btoa(`${row!.at}|${row!.id}`).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    const page = await asA(() => callTool("get_audit_log", { cursor }));
    expect(page.isError, JSON.stringify(page)).toBeFalsy();
    noLeak(page, "get_audit_log with B's cursor");
    for (const field of ["user_id", "org_id", "userId", "orgId", "company_id"]) {
      const result = await asA(() => callTool("get_audit_log", { [field]: b.orgId }));
      expect(result.content[0]!.text).toContain(`Unknown field(s): ${field}`);
    }
  });

  it("3. resources, prompts and skills give A only A's notes, products and supplier terms, and a guessed address gives nothing", async () => {
    ok(await yes(a, "update_company_settings", { review_notes: "Alpha rule: rice first" }));
    ok(await yes(b, "update_company_settings", { review_notes: "Bravo Only rule: soap first" }));
    // B's own data really is behind the same addresses, for B.
    for (const [uri, mine, theirs] of [
      [NOTES_URI, "Alpha rule", "Bravo Only rule"], [PRODUCTS_URI, "Basmati", "Sella"], [SUPPLIERS_URI, "Indus Grains", "Ravi"],
    ] as const) {
      const [forA, forB] = [await rpc(a.accessToken, "resources/read", { uri }), await rpc(b.accessToken, "resources/read", { uri })];
      expect(forA.text, uri).toContain(mine);
      noLeak(forA.text, uri);
      expect(forB.text, uri).toContain(theirs);
      expect(forB.text, uri).not.toContain(mine);
    }
    for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: NOTES_URI }], ["resources/list", {}], ["resources/templates/list", {}], ["prompts/list", {}], ["prompts/get", { name: "weekly_stock_check" }]] as const) {
      const { body } = await rpc(a.accessToken, method, params);
      expect(body.result, `${method}: ${JSON.stringify(body)}`).toBeDefined();
      noLeak(body, method);
    }
    const listed = (await rpc(a.accessToken, "resources/list")).body.result as { resources: Array<{ uri: string }> };
    // widgets.test.ts proves that each screen is the same page for every company.
    expect(listed.resources.map((x) => x.uri).sort()).toEqual([...Object.values(WIDGET_URIS), PRODUCTS_URI, SUPPLIERS_URI].sort());

    for (const uri of [
      `stockroom://org/${b.orgId}/products`, `stockroom://${b.orgId}/products`, `${PRODUCTS_URI}/${b.orgId}`, `${PRODUCTS_URI}?org_id=${b.orgId}`, `${SUPPLIERS_URI}?company=${b.orgId}`, `${SUPPLIERS_URI}#${b.orgId}`,
      `skill://stockroom/${b.orgId}/company-review-notes/SKILL.md`, `skill://stockroom/company-review-notes/${b.orgId}.md`, `${NOTES_URI}?org=${b.orgId}`,
      `ui://stockroom/${b.orgId}/stock-table.html`,
    ]) {
      const { body } = await rpc(a.accessToken, "resources/read", { uri });
      expect(body.error, uri).toBeDefined();
      expect(body.result, uri).toBeUndefined();
    }
    expect((await rpc(a.accessToken, "skills/get", { uri: `${NOTES_URI}?org=${b.orgId}` })).body.error).toBeDefined();
    expect((await rpc(a.accessToken, "prompts/get", { name: `company:${b.orgId}` })).body.error).toBeDefined();
    // The one change A can make to notes stays in A's company.
    const [row] = await ownerRows<{ review_notes: string }>(b.orgId, "select review_notes from company_settings where org_id = $1", [b.orgId]);
    expect(row!.review_notes).toBe("Bravo Only rule: soap first");
  });

  it("4. row-level security alone: with no company filter A sees only A's rows, can't write B's, and with no company set there are none", async () => {
    for (const table of ["audit_log", "used_confirmations", ...BUSINESS]) {
      const rows = await inTenantTransaction(a.orgId, "read", (q) => q<{ org_id: string }>(`select distinct org_id from ${table}`));
      expect(rows.map((r) => r.org_id).filter((o) => o !== a.orgId), table).toEqual([]);
      const unset = await inTenantTransaction(a.orgId, "read", async (q) => {
        await q("select set_config('app.tenant_id', '', true)");
        return q(`select 1 from ${table}`);
      });
      expect(unset, `${table} with no company`).toEqual([]);
    }
    await expect(inTenantTransaction(a.orgId, "write", (q) => q("insert into used_confirmations (org_id, nonce) values ($1, $2)", [b.orgId, crypto.randomUUID()])))
      .rejects.toThrow(/row-level security/);
    // The same nonce in A's company is A's own row, so B's can't be probed or used up.
    const own = await inTenantTransaction(a.orgId, "write", (q) => q("insert into used_confirmations (org_id, nonce) values ($1, $2) on conflict do nothing returning org_id", [a.orgId, crypto.randomUUID()]));
    expect(own).toEqual([{ org_id: a.orgId }]);
    // Keys can't be bent into B's either.
    expect(() => tenantKey(a, `x:org:${b.orgId}`)).toThrow();
  });

  it("5. a token naming B is refused for A's user (403), an edited token fails its signature (401), and the picker refuses B", async () => {
    const forged = await resolveTenant({ sub: a.userId, [ORG_CLAIM]: b.orgId, azp: a.clientId }, "req", `${BASE}/mcp`);
    expect((forged as Response).status).toBe(403);

    const [head, payload, signature] = a.accessToken.split(".");
    const claims = JSON.parse(atob(payload!.replace(/-/g, "+").replace(/_/g, "/")));
    const edited = btoa(JSON.stringify({ ...claims, [ORG_CLAIM]: b.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const { status, text } = await rpc(`${head}.${edited}.${signature}`, "tools/call", { name: "get_started", arguments: {} });
    expect(status).toBe(401);
    noLeak(text, "edited token");

    const signIn = await postJson("/api/auth/sign-in/email", { email: a.email, password: A_PASSWORD });
    expect((await postJson("/api/auth/organization/set-active", { organizationId: b.orgId }, cookiesFrom(signIn))).status).toBe(403);
  });

  it("6. A's manager tools can't reach B's people, and A's invitation is for A's company", async () => {
    const removed = await asA(() => callConfirmed("remove_member", { email: b.email }));
    expect(removed.content[0]!.text).toMatch(/isn't a member of your company/);
    expect(await env.DB.prepare("select role from member where userId = ? and organizationId = ?").bind(b.userId, b.orgId).first()).toEqual({ role: "admin" });
    const email = uniqueEmail();
    expect((await asA(() => callConfirmed("invite_member", { email }))).isError).toBeFalsy();
    expect((await env.DB.prepare("select organizationId from invitation where email = ?").bind(email).all()).results).toEqual([{ organizationId: a.orgId }]);
  });

  it("7. someone removed from B is refused on their very next call, and reconnecting gives only their own company", async () => {
    // X joins B the real way: invited through the tool, then opens the link.
    const email = uniqueEmail();
    const password = "correct-horse-leaver";
    const signUp = await postJson("/api/auth/sign-up/email", { name: "Leaver", email, password });
    const invited = await asUser(b.accessToken, () => callConfirmed("invite_member", { email }));
    const link = new URL((invited.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url);
    expect(link.pathname).toBe("/accept-invitation");
    expect((await postJson("/accept-invitation", { secret: link.hash.slice(1) }, cookiesFrom(signUp))).status).toBe(200);
    const x = await connect(email, password, b.orgId);
    expect((await asUser(x.accessToken, () => callTool("get_started"))).structuredContent).toMatchObject({ orgId: b.orgId, role: "staff" });

    const gone = await asUser(b.accessToken, () => callConfirmed("remove_member", { email }));
    expect(gone.structuredContent).toMatchObject({ removed: { email, role: "staff" } });
    for (const tool of ["get_started", "get_audit_log"]) {
      const { status, text } = await rpc(x.accessToken, "tools/call", { name: tool, arguments: {} });
      expect(status, tool).toBe(403);
      noLeak(text, `${tool} after removal`);
    }
    const again = await connect(email, password);
    noLeak(await asUser(again.accessToken, () => callTool("get_started")), "get_started after reconnecting");
  });

  // Everything B has, to show that nothing A does changes it.
  const everythingOfB = async () => JSON.stringify(await Promise.all(BUSINESS.map((t) => ownerRows(b.orgId, `select * from ${t} where org_id = $1 order by 1, 2, 3`, [b.orgId]))));

  it("8. every tool that reads inventory shows A only A's, and B sees its own under the same code", async () => {
    for (const [tool, args] of [
      ["list_stock", {}], ["get_product", { product: "RICE-5" }], ["get_product", { product: "chawal" }], ["list_suppliers", {}], ["review_reorders", {}],
      ["list_purchase_orders", {}], ["get_purchase_order", { number: "PO-0001" }], ["get_stock_dashboard", {}],
    ] as const) {
      const result = await as(a, tool, args);
      ok(result);
      noLeak(result, tool);
    }
    expect(ok(await as(a, "get_product", { product: "RICE-5" }))).toMatchObject({ name: "Basmati Rice 5 kg", stock: 12 });
    expect(ok(await as(b, "get_product", { product: "RICE-5" }))).toMatchObject({ name: "Sella Rice 5 kg", stock: 91 });
    // B's cursors are only a place in A's own list.
    for (const [tool, cursor] of [["list_stock", "MILK-1"], ["list_suppliers", "Ravi Distributors"], ["list_purchase_orders", "PO-0900"]] as const) noLeak(await as(a, tool, { cursor }), `${tool} with B's cursor`);
  });

  it("9. A can't read, change or guess B's products, suppliers or orders through any tool, and B's rows stay the same", async () => {
    const before = await everythingOfB();
    const unknown = /No (product|supplier) here has exactly that name|There is no purchase order PO-0900|There is no product SOAP-3 yet/;
    for (const [tool, args] of [
      ["get_product", { product: "SOAP-3" }], ["get_product", { product: "sabun" }], ["get_product", { product: "Bath Soap, pack of 3" }],
      ["record_movement", { product: "SOAP-3", type: "out", quantity: 1, idempotency_key: key() }],
      ["record_movement", { product: "RICE-5", type: "in", quantity: 1, purchase_order: "PO-0900", idempotency_key: key() }],
      ["correct_stock", { product: "MILK-1", counted: 0 }],
      ["save_supplier", { name: "Ravi Distributors", new_name: "Mine now" }],
      ["save_supplier_price", { product: "RICE-5", supplier: "Ravi Distributors", pack_size: 1, pack_price: 1 }],
      ["save_supplier_price", { product: "SOAP-3", supplier: "Indus Grains", pack_size: 1, pack_price: 1 }],
      ["create_purchase_order", { supplier: "Ravi Distributors", lines: [{ product: "RICE-5", quantity: 5 }], idempotency_key: key() }],
      ["get_purchase_order", { number: "PO-0900" }], ["approve_purchase_order", { number: "PO-0900" }], ["cancel_purchase_order", { number: "PO-0900" }],
    ] as const) {
      const result = await yes(a, tool, args);
      refused(result, unknown);
      noLeak(result, `${tool} aimed at B`);
    }
    // save_product repeats the code A typed. So B's code must get the same answer,
    // word for word, as a code that no company has.
    const [theirs, nobodys] = [await yes(a, "save_product", { code: "SOAP-3", target_level: 99 }), await yes(a, "save_product", { code: "NONE-3", target_level: 99 })];
    refused(theirs, unknown);
    expect(JSON.stringify(theirs).replaceAll("SOAP-3", "NONE-3")).toBe(JSON.stringify(nobodys));
    // Using the same names, codes and keys as B works, in A only, and hints at nothing.
    ok(await as(a, "create_purchase_order", { supplier: "Indus Grains", lines: [{ product: "RICE-5", quantity: 12 }], idempotency_key: B_KEY }));
    ok(await yes(a, "correct_stock", { product: "RICE-5", counted: 13 }));
    ok(await yes(a, "update_company_settings", { currency: "USD" }));
    expect(await everythingOfB()).toBe(before);
  });

  it("10. no foreign key can point across companies, even for the owner, whom row-level security doesn't stop", async () => {
    const [ravi] = await ownerRows<{ id: string }>(b.orgId, "select supplier_id::text as id from suppliers where org_id = $1", [b.orgId]);
    const [indus] = await ownerRows<{ id: string }>(a.orgId, "select supplier_id::text as id from suppliers where org_id = $1 and name = 'Indus Grains'", [a.orgId]);
    for (const [what, sql, params] of [
      ["an other name for B's product", "insert into product_other_names (org_id, product_code, name) values ($1, 'SOAP-3', 'x')", []],
      ["a price for B's product", "insert into product_suppliers (org_id, product_code, supplier_id, pack_size, pack_price) values ($1, 'SOAP-3', $2, 1, 1)", [indus!.id]],
      ["a price from B's supplier", "insert into product_suppliers (org_id, product_code, supplier_id, pack_size, pack_price) values ($1, 'SALT-800', $2, 1, 1)", [ravi!.id]],
      ["an order to B's supplier", "insert into purchase_orders (org_id, order_number, supplier_id, idempotency_key, created_by) values ($1, 901, $2, 'cross-tenant-1', 'x')", [ravi!.id]],
      ["a line on B's order", "insert into purchase_order_lines (org_id, order_number, product_code, quantity, pack_size, pack_price) values ($1, 900, 'RICE-5', 1, 1, 1)", []],
      ["a line with B's product", "insert into purchase_order_lines (org_id, order_number, product_code, quantity, pack_size, pack_price) values ($1, 1, 'SOAP-3', 1, 1, 1)", []],
      ["a movement of B's product", "insert into stock_movements (org_id, product_code, type, change, idempotency_key, recorded_by) values ($1, 'SOAP-3', 'in', 1, 'cross-tenant-2', 'x')", []],
      ["a delivery on B's order", "insert into stock_movements (org_id, product_code, type, change, order_number, idempotency_key, recorded_by) values ($1, 'RICE-5', 'in', 1, 900, 'cross-tenant-3', 'x')", []],
    ] as const) {
      await expect(ownerRows(a.orgId, sql, [a.orgId, ...params]), what).rejects.toThrow(/violates foreign key constraint/);
    }
  });
});
