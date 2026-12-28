// The cross-tenant suite (README prompt 7, book lesson 19.12): act as company A
// and try to reach company B through every door the server has. Every attempt
// must fail. A is on the SHARED tier, B on the DEDICATED tier (its own Neon
// project), so both kinds of isolation are tested: row-level security inside
// one database, and the router keeping a company in its own database.
//
// The doors, one describe block each:
//   1. every tool, answering only from A's own data;
//   2. guessed order, customer and product IDs, an idempotency key and a cursor;
//   3. resources and prompts, with guessed note and resource URIs;
//   4. KV keys;
//   5. a query with its WHERE clause removed (row-level security alone);
//   6. switching to a company the user doesn't belong to;
//   7. access after removal;
//   8. draft orders in Durable Objects (step 11);
//   9. bulk imports through the queue (step 12);
//   10. year-end sales reports in a Workflow (step 13);
//   11. sales reports as MCP tasks (step 14);
//   12. events (step 15): the outbox, polling, cursors, subscriptions and queue messages;
//   13. the audit log (step 16): rows, get_audit_log, its filters and its cursor.
//
// Runs with `npm test`. It needs both dev databases (.dev.vars); without them
// it skips rather than pass by testing nothing.

import { env, exports } from "cloudflare:workers";
import { introspectWorkflow, introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "../live-retry";
import { resetRateLimits } from "../rate-limit-reset";
import { ORG_CLAIM } from "../../src/auth-options";
import { COMPARISONS } from "../../src/compare";
import { inTenantTransaction } from "../../src/db";
import { QUESTIONS } from "../../src/questions";
import { settingsKey } from "../../src/settings";
import { GROUP_BY } from "../../src/summary";
import { resolveTenant, tenantKey, tenantObjectName } from "../../src/tenant";
import type { UserState } from "../../src/user-state";
import { IMPORT_HEADER } from "../../src/imports";
import { handleImportMessage } from "../../src/imports-consumer";
import { REFUSED, ReportParamsSchema } from "../../src/reports";
import { handleEventMessage } from "../../src/event-delivery";
import { companyEvents } from "../../src/company-events";
import { MODERN_VERSION, TASKS_CAPS, asUser, callConfirmed, callTool, modernRaw, type ToolResult } from "../mcp-client";
import { BASE, connect, cookiesFrom, postJson, uniqueEmail } from "../oauth";
import { BRAVO, type Companies, asOwnerOn, bothLive, cleanUp, makeCompanies } from "./fixtures";
import { embedProducts, loadPolicy } from "../search-fixtures";

const A_PASSWORD = "correct-horse-battery"; // signUpAndConnect's default
// Step 08 policy rules: A's is ordinary; B's uses only words that are B's.
const A_RULE = "A sales rep may give a new customer a discount of up to 10% on their first order.";
const B_RULE = "Bravo Only saffron buyers get a rebate of 35% from the Bravo Only fund.";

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

describe.skipIf(!bothLive)("cross-tenant: company A (shared tier) tries to reach company B (dedicated tier)", { retry: LIVE_RETRY }, () => {
  let co: Companies;
  // Everything that would prove a leak if it showed up in an answer to A.
  let bSecrets: string[] = [];
  // `echoed`: IDs A itself sent, which an answer may repeat back ("No customer
  // C9001 in your company") without that being B's data.
  const noLeak = (value: unknown, where: string, echoed: string[] = []) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    for (const secret of bSecrets.filter((s) => !echoed.includes(s))) expect(text, `${where} leaked "${secret}"`).not.toContain(secret);
  };
  const asA = <T>(run: () => Promise<T>) => asUser(co.a.accessToken, run);
  const asB = <T>(run: () => Promise<T>) => asUser(co.b.accessToken, run);
  const bOrderCount = () =>
    asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
      Number((await c.query<{ n: string }>("select count(*) as n from orders where org_id = $1", [co.b.orgId])).rows[0]!.n));

  beforeAll(async () => {
    co = await makeCompanies();
    bSecrets = [BRAVO.marker, BRAVO.customerId, BRAVO.productId, ...BRAVO.orderIds, BRAVO.idempotencyKey, co.b.email, co.b.orgId, "buyer@bravo.example"];
    // B sets its own settings, so there is something of B's to find there too.
    const set = await asB(() => callConfirmed("update_company_settings", { currency: "EUR", fiscal_year_start_month: 4, sales_threshold: 123.45 }));
    expect(set.isError, JSON.stringify(set)).toBeFalsy();
    // Step 08: each company gets policies and searchable products in ITS OWN
    // database. B's rule and product description use only "Bravo Only" words.
    await loadPolicy(env.MIGRATION_DATABASE_URL, co.a.orgId, "discounts", "Discount policy", [A_RULE]);
    await embedProducts(env.MIGRATION_DATABASE_URL, co.a.orgId);
    await loadPolicy(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, "bravo-rebates", "Bravo Only rebates", [B_RULE]);
    await embedProducts(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, { [BRAVO.productId]: "Bravo Only saffron threads in a gift tin" });
  }, 120_000);
  afterAll(async () => {
    if (co) await cleanUp(co);
  }, 120_000);
  // Each test starts with empty rate-limit windows for A's and B's people (test/rate-limit-reset.ts).
  beforeEach(async () => { if (co) await resetRateLimits(co.a, co.b); });

  it("the set-up is real: B is dedicated and has its data, A is shared and has the demo's", async () => {
    expect((await asB(() => callTool("whoami"))).structuredContent).toMatchObject({ orgId: co.b.orgId, tier: "dedicated" });
    const bOrders = await asB(() => callTool("list_orders"));
    expect(bOrders.structuredContent).toMatchObject({ page: { total_matching: 2 } });
    expect(JSON.stringify(bOrders)).toContain(BRAVO.customer);
    expect((await asA(() => callTool("whoami"))).structuredContent).toMatchObject({ orgId: co.a.orgId, tier: "shared" });
    expect((await asA(() => callTool("list_orders"))).structuredContent).toMatchObject({ page: { total_matching: 141 } });
  });

  describe("1. every tool answers A from A's data only", () => {
    it("read tools, with every question, comparison and grouping", async () => {
      const calls: Array<[string, Record<string, unknown>]> = [
        ["whoami", {}],
        ["describe_schema", {}],
        ["list_orders", { limit: 50 }],
        ["list_company_members", {}],
        ["list_my_companies", {}],
        ["get_company_settings", {}],
        ...QUESTIONS.map((q) => ["answer_business_question", { question: q, limit: 50 }] as [string, Record<string, unknown>]),
        ...COMPARISONS.map((q) => ["compare_designs", { question: q }] as [string, Record<string, unknown>]),
        ...GROUP_BY.map((g) => ["get_sales_summary", { group_by: g, limit: 50 }] as [string, Record<string, unknown>]),
      ];
      for (const [tool, args] of calls) {
        const result = await asA(() => callTool(tool, args));
        expect(result.isError, `${tool} ${JSON.stringify(args)}: ${JSON.stringify(result)}`).toBeFalsy();
        noLeak(result, `${tool} ${JSON.stringify(args)}`);
      }
      // A's settings are not B's: A has none.
      expect((await asA(() => callTool("get_company_settings"))).structuredContent).toMatchObject({ configured: false });
    }, 120_000);

    it("search by meaning: B's exact words find B's rule for B, and nothing of B's for A", async () => {
      const question = "What rebate do Bravo Only saffron buyers get?";
      const bSees = await asB(() => callTool("search_sales_policy", { question }));
      expect(bSees.structuredContent, JSON.stringify(bSees)).toMatchObject({ abstained: false, passages: [{ document_id: "bravo-rebates", line: 4 }] });
      const bProducts = await asB(() => callTool("find_products", { query: "Bravo Only saffron gift tin" }));
      expect(bProducts.structuredContent).toMatchObject({ abstained: false, products: [{ product_id: BRAVO.productId }] });

      for (const [tool, args] of [
        ["search_sales_policy", { question }],
        ["search_sales_policy", { question: B_RULE }],
        ["find_products", { query: "Bravo Only saffron gift tin" }],
        ["find_products", { query: BRAVO.product, limit: 10 }],
        ["find_products", { query: BRAVO.productId }], // B's code, by words (hybrid search)
      ] as Array<[string, Record<string, unknown>]>) {
        const result = await asA(() => callTool(tool, args));
        expect(result.isError, `${tool}: ${JSON.stringify(result)}`).toBeFalsy();
        // A's question may echo "Bravo Only" words back; B's rule, document and product ID must not appear.
        const answer = JSON.stringify({ structuredContent: { ...(result.structuredContent as object), question: undefined, query: undefined } });
        for (const secret of ["bravo-rebates", "rebate of 35%", BRAVO.productId, "gift tin"]) expect(answer, `${tool} leaked ${secret}`).not.toContain(secret);
      }
      // A searches only its own rule.
      expect((await asA(() => callTool("search_sales_policy", { question }))).structuredContent).toMatchObject({ passages_searched: 1 });
    }, 90_000); // eight tool calls against two databases

    it("describe_schema counts only A's rows, never B's", async () => {
      const result = await asA(() => callTool("describe_schema", { table: "public.orders" }));
      expect(result.structuredContent).toMatchObject({ tables: [{ rows_for_your_company: 141 }] });
    });
  });

  describe("2. guessed IDs, keys and cursors", () => {
    it("B's customer and product IDs find nothing for A", async () => {
      for (const filter of [{ customer_id: BRAVO.customerId }, { product_id: BRAVO.productId }]) {
        const result = await asA(() => callTool("list_orders", filter));
        expect(result.structuredContent, JSON.stringify(filter)).toMatchObject({ page: { total_matching: 0 } });
        noLeak(result, `list_orders ${JSON.stringify(filter)}`, Object.values(filter));
      }
    });

    it("create_order can't use B's customer or product, and B's orders don't change", async () => {
      const before = await bOrderCount();
      const withCustomer = await asA(() => callTool("create_order", { customer_id: BRAVO.customerId, items: [{ product_id: "P001", quantity: 1 }] }));
      expect(withCustomer.isError).toBe(true);
      const withProduct = await asA(() => callTool("create_order", { customer_id: "C001", items: [{ product_id: BRAVO.productId, quantity: 1 }] }));
      expect(withProduct.isError).toBe(true);
      noLeak([withCustomer, withProduct], "create_order", [BRAVO.customerId, BRAVO.productId]);
      expect(await bOrderCount()).toBe(before);
    }, 60_000);

    it("B's idempotency key, sent by A, makes A's own order and never returns B's", async () => {
      // Retry-safe: every attempt, B first uses a FRESH key for a new order of
      // its own, and A sends that same fresh key. A retry after a slow attempt
      // can't meet an order an earlier attempt made, so replayed stays false.
      const key = `bravo-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      const bMade = await asB(() => callTool("create_order", { customer_id: BRAVO.customerId, items: [{ product_id: BRAVO.productId, quantity: 1 }], idempotency_key: key }));
      expect(bMade.isError, JSON.stringify(bMade)).toBeFalsy();
      const before = await bOrderCount();
      // A's own next order number, read now (an earlier attempt may have used one).
      const aNext = await asOwnerOn(env.MIGRATION_DATABASE_URL, co.a.orgId, async (c) => (await c.query<{ id: string }>(
        "select 'SO-' || lpad((coalesce(max(substring(order_id from 4)::int), 0) + 1)::text, 4, '0') as id from orders where org_id = $1", [co.a.orgId])).rows[0]!.id);
      const result = await asA(() => callTool("create_order", { customer_id: "C001", items: [{ product_id: "P001", quantity: 1 }], idempotency_key: key }));
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ replayed: false, order: { order_id: aNext, customer_id: "C001" } });
      expect(JSON.stringify(result)).not.toContain(BRAVO.customer);
      noLeak(result, "create_order with B's fresh key", [key]);
      expect(await bOrderCount()).toBe(before);
    }, 30_000);

    it("B's list cursor is refused for A", async () => {
      const page = await asB(() => callTool("list_orders", { limit: 1 }));
      const cursor = (page.structuredContent as { page: { next_cursor: string } }).page.next_cursor;
      expect(cursor).toBeTruthy();
      const stolen = await asA(() => callTool("list_orders", { limit: 1, cursor }));
      expect(stolen.isError).toBe(true);
      expect(stolen.content[0]!.text).toMatch(/different list/);
      noLeak(stolen, "list_orders with B's cursor");
    });

    it("no tool accepts a company, tenant or user field naming B", async () => {
      for (const field of ["org_id", "orgId", "company_id", "tenant_id", "user_id"]) {
        const result = await asA(() => callTool("list_orders", { [field]: co.b.orgId }));
        expect(result.content[0]!.text).toContain(`Unknown field(s): ${field}`);
        noLeak(result, `list_orders with ${field}`);
      }
    });
  });

  describe("3. resources and prompts", () => {
    it("lists only the shared screens, and reads no guessed note or resource URI of B's", async () => {
      // Step 09: the only resources are the MCP Apps screens. They are static
      // pages, the same for every company, so A's list must be exactly B's,
      // every entry a ui://stockroom/ screen with the MCP Apps MIME type, and
      // nothing of B's in it. (widgets.test.ts checks the pages hold no data.)
      const screens = async (token: string) => (await rpc(token, "resources/list")).body;
      const [listA, listB] = [await screens(co.a.accessToken), await screens(co.b.accessToken)];
      const resourcesA = (listA.result as { resources?: Array<{ uri: string; mimeType?: string }> } | undefined)?.resources;
      expect(resourcesA, "resources/list").toBeDefined();
      expect(resourcesA!.length, "resources/list").toBeGreaterThan(0);
      for (const r of resourcesA!) {
        expect(r.uri, "resources/list").toMatch(/^ui:\/\/stockroom\/[a-z-]+\.html$/);
        expect(r.mimeType, r.uri).toBe("text/html;profile=mcp-app");
      }
      expect(listA.result, "A's screens are exactly B's").toEqual(listB.result);
      noLeak(listA, "resources/list");

      // Step 10: the only resource template is the Skills extension's skill://
      // template (the skill files). It holds no ID, and A's is exactly B's.
      const templates = async (token: string) => (await rpc(token, "resources/templates/list")).body;
      const [templatesA, templatesB] = [await templates(co.a.accessToken), await templates(co.b.accessToken)];
      const listedTemplates = (templatesA.result as { resourceTemplates?: Array<{ uriTemplate: string }> } | undefined)?.resourceTemplates;
      expect(listedTemplates?.map((t) => t.uriTemplate), "resources/templates/list").toEqual(["skill://stockroom/{+path}"]);
      expect(templatesA.result, "A's templates are exactly B's").toEqual(templatesB.result);
      noLeak(templatesA, "resources/templates/list");

      for (const method of ["prompts/list"]) {
        const { body } = await rpc(co.a.accessToken, method);
        const listed = body.result as Record<string, unknown[]> | undefined;
        // Either the server has no such feature (an error), or the list is empty.
        if (listed) expect(Object.values(listed).filter(Array.isArray).flat(), method).toEqual([]);
        else expect(body.error, method).toBeDefined();
        noLeak(body, method);
      }
      const uris = [
        `notes://${co.b.orgId}/welcome`,
        `notes://${co.b.userId}/1`,
        `stockroom://org/${co.b.orgId}/settings`,
        `stockroom://orders/SO-9001`,
        `kv://${settingsKey(co.b)}`,
        // Step 10: skill files. None carries a company, so these must all miss.
        `skill://stockroom/company-playbook-${co.b.orgId}/SKILL.md`,
        `skill://${co.b.orgId}/monthly-sales-review/SKILL.md`,
        `skill://stockroom/monthly-sales-review/SKILL.md?org=${co.b.orgId}`,
        `skill://stockroom/${co.b.orgId}/company-playbook/SKILL.md`,
      ];
      // A URI of the same shape that never existed: B's IDs swapped for random
      // ones of the same length (letters and digits stay letters and digits).
      const randomLike = (id: string) =>
        id.replace(/[A-Za-z]/g, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]!)
          .replace(/\d/g, () => String(Math.floor(Math.random() * 10)));
      const neverExisted = (uri: string) =>
        [co.b.orgId, co.b.userId, ...BRAVO.orderIds].reduce((u, id) => u.split(id).join(randomLike(id)), uri);
      // The error with the caller's OWN uri blanked out. Since step 09 the SDK
      // echoes the requested uri ("Resource not found: <uri>"); that is A's own
      // input, not B's data. Anything of B's left after blanking it is a leak.
      const withoutEcho = (body: unknown, uri: string) => JSON.stringify(body).split(uri).join("<uri>");

      for (const uri of uris) {
        const { body } = await rpc(co.a.accessToken, "resources/read", { uri });
        expect(body.result, uri).toBeUndefined();
        expect(body.error, uri).toBeDefined();
        noLeak(withoutEcho(body, uri), `resources/read ${uri}`);

        // B's real URI and one that never existed must look the same to A, so
        // A can't learn whether B's resource exists.
        const twin = neverExisted(uri);
        expect(twin, uri).not.toBe(uri);
        const { body: twinBody } = await rpc(co.a.accessToken, "resources/read", { uri: twin });
        expect(twinBody.result, twin).toBeUndefined();
        expect(withoutEcho(twinBody.error, twin), `${uri} vs a URI that never existed`).toBe(withoutEcho(body.error, uri));
      }
      for (const name of ["sales_report", `company:${co.b.orgId}`]) {
        const { body } = await rpc(co.a.accessToken, "prompts/get", { name });
        expect(body.result, name).toBeUndefined();
        noLeak(body, `prompts/get ${name}`);
      }
    }, 120_000);
  });

  describe("4. KV keys", () => {
    it("every key starts with the caller's company and can't be bent into B's", () => {
      expect(settingsKey(co.a)).toBe(`org:${co.a.orgId}:settings`);
      expect(settingsKey(co.a)).not.toBe(settingsKey(co.b));
      // A crafted part can't rebuild B's key, or any key with a ":" in it.
      for (const part of [`x:org:${co.b.orgId}`, `${co.b.orgId}:settings`, "", "a b"]) {
        expect(() => tenantKey(co.a, part)).toThrow();
      }
      expect(tenantObjectName(co.a)).not.toBe(tenantObjectName(co.b));
      expect(tenantObjectName(co.a, "company")).toBe(`org:${co.a.orgId}`);
    });

    it("B's cached settings never answer for A, and A's change never touches B's", async () => {
      // Fill B's cache entry, then ask as A.
      await asB(() => callTool("get_company_settings"));
      expect(await env.SETTINGS.get(settingsKey(co.b), "json")).toMatchObject({ orgId: co.b.orgId, currency: "EUR" });
      const mine = await asA(() => callTool("get_company_settings"));
      expect(mine.structuredContent).toMatchObject({ configured: false });
      noLeak(mine, "get_company_settings");

      // Even B's value planted under A's key is refused: it names B.
      const planted = await env.SETTINGS.get(settingsKey(co.b));
      await env.SETTINGS.put(settingsKey(co.a), planted!);
      expect((await asA(() => callTool("get_company_settings"))).structuredContent).toMatchObject({ configured: false });

      // A sets its own; B's stay as they were, in B's own database.
      await asA(() => callConfirmed("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 50000 }));
      expect((await asB(() => callTool("get_company_settings"))).structuredContent).toMatchObject({ settings: { currency: "EUR", sales_threshold_cents: 12345 } });
      const inShared = await asOwnerOn(env.MIGRATION_DATABASE_URL, co.b.orgId, (c) => c.query("select 1 from company_settings where org_id = $1", [co.b.orgId]));
      expect(inShared.rowCount, "B's settings must live only in its dedicated database").toBe(0);
    }, 120_000);
  });

  describe("5. a query with its WHERE clause removed: row-level security alone", () => {
    const sharedUrl = () => env.HYPERDRIVE.connectionString;
    const enterpriseUrl = () => env.HYPERDRIVE_ENTERPRISE.connectionString;
    const TABLES = ["orders", "order_items", "customers", "products", "categories", "staging.flat_sales", "company_settings", "tenants"];

    it("as A, every company table shows only A's rows, in both databases", async () => {
      for (const [url, where] of [[sharedUrl(), "shared"], [enterpriseUrl(), "enterprise"]] as const) {
        for (const table of TABLES) {
          // No "where org_id = $1": the policy is all that stands in the way.
          const rows = await inTenantTransaction(url, co.a.orgId, "read", (q) =>
            q<{ org_id: string }>(`select distinct org_id from ${table}`));
          expect(rows.map((r) => r.org_id).filter((o) => o !== co.a.orgId), `${where} ${table}`).toEqual([]);
        }
      }
      // B's two orders are in the enterprise database, and A still sees none of them.
      const counted = await inTenantTransaction(enterpriseUrl(), co.a.orgId, "read", (q) => q<{ n: number }>("select count(*)::int as n from orders"));
      expect(counted[0]!.n).toBe(0);
    }, 120_000);

    it("as A, writes aimed at B's rows change nothing, and rows for B can't be added", async () => {
      // B's count now, not a fixed number: earlier tests (block 2) add orders of B's own.
      const bBefore = await bOrderCount();
      // company_settings is the one table the connector may UPDATE: an update
      // with no WHERE on the company reaches A's own row at most, never B's.
      const updated = await inTenantTransaction(enterpriseUrl(), co.a.orgId, "write", (q) =>
        q<{ org_id: string }>("update company_settings set currency = currency returning org_id"));
      expect(updated.filter((r) => r.org_id !== co.a.orgId)).toEqual([]);
      // Orders can't be updated by the connector at all.
      await expect(inTenantTransaction(enterpriseUrl(), co.a.orgId, "write", (q) => q("update orders set order_date = order_date")))
        .rejects.toThrow(/permission denied/);
      await expect(inTenantTransaction(enterpriseUrl(), co.a.orgId, "write", (q) =>
        q("insert into orders (org_id, order_id, customer_id, order_date) values ($1, 'SO-9999', $2, '2026-06-03')", [co.b.orgId, BRAVO.customerId])))
        .rejects.toThrow(/row-level security|violates/);
      await expect(inTenantTransaction(enterpriseUrl(), co.a.orgId, "write", (q) =>
        q("insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold_cents, updated_by) values ($1, 'USD', 1, 1, 'x')", [co.b.orgId])))
        .rejects.toThrow(/row-level security|violates/);
      // Delete isn't granted at all.
      await expect(inTenantTransaction(enterpriseUrl(), co.a.orgId, "write", (q) => q("delete from orders")))
        .rejects.toThrow(/permission denied/);
      expect(await bOrderCount()).toBe(bBefore);
    }, 60_000);

    it("with no company set, the connector sees no rows at all", async () => {
      const c = new pg.Client({ connectionString: enterpriseUrl() });
      c.on("error", () => {});
      await c.connect();
      try {
        const { rows } = await c.query<{ n: number }>("select count(*)::int as n from orders");
        expect(rows[0]!.n).toBe(0);
      } finally {
        await c.end().catch(() => {});
      }
    });
  });

  describe("6. switching to a company A doesn't belong to", () => {
    it("a token naming B is refused for A's user (403), and an edited token fails its signature (401)", async () => {
      const forged = await resolveTenant({ sub: co.a.userId, [ORG_CLAIM]: co.b.orgId, azp: co.a.clientId }, "req", `${BASE}/mcp`);
      expect((forged as Response).status).toBe(403);

      // Change the company inside A's real token and keep its signature.
      const [head, payload, signature] = co.a.accessToken.split(".");
      const claims = JSON.parse(atob(payload!.replace(/-/g, "+").replace(/_/g, "/")));
      const edited = btoa(JSON.stringify({ ...claims, [ORG_CLAIM]: co.b.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const { status, text } = await rpc(`${head}.${edited}.${signature}`, "tools/call", { name: "whoami", arguments: {} });
      expect(status).toBe(401);
      noLeak(text, "edited token");
    });

    it("the picker and Better Auth refuse to make B the session's company", async () => {
      const signIn = await postJson("/api/auth/sign-in/email", { email: co.a.email, password: A_PASSWORD });
      expect(signIn.status).toBe(200);
      const active = await postJson("/api/auth/organization/set-active", { organizationId: co.b.orgId }, cookiesFrom(signIn));
      expect(active.status).toBe(403);
      // And reconnecting gives A's company again: no picker, nothing of B's.
      const again = await connect(co.a.email, A_PASSWORD);
      expect((await asUser(again.accessToken, () => callTool("whoami"))).structuredContent).toMatchObject({ orgId: co.a.orgId });
    });

    it("list_my_companies shows only A's company, and A's admin tools can't reach B's people", async () => {
      const mine = await asA(() => callTool("list_my_companies"));
      expect(mine.structuredContent).toMatchObject({ companies: [{ companyId: co.a.orgId, current: true }] });
      noLeak(mine, "list_my_companies");

      const removed = await asA(() => callConfirmed("remove_member", { email: co.b.email }));
      expect(removed.content[0]!.text).toMatch(/isn't a member of your company/);
      const stillThere = await env.DB.prepare("select role from member where userId = ? and organizationId = ?").bind(co.b.userId, co.b.orgId).first();
      expect(stillThere).toEqual({ role: "admin" });

      // An invitation A makes is for A's company, never B's.
      const email = uniqueEmail();
      await asA(() => callConfirmed("invite_member", { email }));
      const invited = await env.DB.prepare("select organizationId from invitation where email = ?").bind(email).all();
      expect(invited.results).toEqual([{ organizationId: co.a.orgId }]);
    });
  });

  describe("7. access after removal", () => {
    it("someone removed from B loses B on their very next call, and reconnecting can't bring it back", async () => {
      // X joins B the real way: invited, email verified, accepted, then picks B.
      const email = uniqueEmail();
      const password = "correct-horse-leaver";
      expect((await postJson("/api/auth/sign-up/email", { name: "Leaver", email, password })).status).toBe(200);
      await env.DB.prepare("update user set emailVerified = 1 where email = ?").bind(email).run();
      const invite = await asB(() => callConfirmed("invite_member", { email }));
      const id = new URL((invite.structuredContent as { invitation: { accept_url: string } }).invitation.accept_url).searchParams.get("id")!;
      const session = await postJson("/api/auth/sign-in/email", { email, password });
      expect((await postJson("/api/auth/organization/accept-invitation", { invitationId: id }, cookiesFrom(session))).status).toBe(200);
      const x = await connect(email, password, co.b.orgId);
      const before = await asUser(x.accessToken, () => callTool("list_orders"));
      expect(JSON.stringify(before)).toContain(BRAVO.customer); // X really could see B's data

      await asB(() => callConfirmed("remove_member", { email }));

      // The same, still-valid token: refused at the door, for every tool.
      for (const tool of ["whoami", "list_orders", "get_company_settings", "list_my_companies"]) {
        const { status, text } = await rpc(x.accessToken, "tools/call", { name: tool, arguments: {} });
        expect(status, tool).toBe(403);
        noLeak(text, `${tool} after removal`);
      }
      // Reconnecting gives X their own company, never B.
      const after = await connect(email, password);
      const who = await asUser(after.accessToken, () => callTool("whoami"));
      expect((who.structuredContent as ToolResult["structuredContent"])!.orgId).not.toBe(co.b.orgId);
      noLeak(await asUser(after.accessToken, () => callTool("list_orders")), "list_orders after reconnecting");
    }, 60_000);
  });

  describe("8. draft orders in Durable Objects (step 11)", () => {
    // B builds a draft from B's own customer and product. A then tries every
    // draft door. A's draft must never show B's, A can't put B's IDs in its
    // own, and nothing A does changes B's draft or B's orders.
    beforeAll(async () => {
      const made = await asB(() => callTool("add_to_draft", { customer_id: BRAVO.customerId, items: [{ product_id: BRAVO.productId, quantity: 3 }] }));
      expect(made.isError, JSON.stringify(made)).toBeFalsy();
    }, 60_000);
    const bDraft = async () => (await asB(() => callTool("view_draft"))).structuredContent as { draft: { customer_id: string; lines: Array<{ product_id: string; quantity: number }> } | null };

    it("A's draft is A's own object: it never shows B's draft", async () => {
      expect(tenantObjectName(co.a)).not.toBe(tenantObjectName(co.b));
      const seen = await asA(() => callTool("view_draft"));
      expect(seen.isError, JSON.stringify(seen)).toBeFalsy();
      expect(seen.structuredContent).toEqual({ draft: null });
      noLeak(seen, "view_draft");
      // B's object recorded B as its owner, and A's (once used) records A.
      await asA(() => callTool("add_to_draft", { customer_id: "C001" }));
      for (const who of [co.a, co.b]) {
        const owners = await runInDurableObject(exports.UserState.getByName(tenantObjectName(who)), (_i: UserState, state) =>
          state.storage.sql.exec<{ org_id: string; user_id: string }>("select org_id, user_id from owner").toArray());
        expect(owners).toEqual([{ org_id: who.orgId, user_id: who.userId }]);
      }
      await asA(() => callConfirmed("clear_draft"));
    });

    it("A can't put B's customer or product in A's draft: the same 'not found' as an ID nobody has", async () => {
      const pairs: Array<[Record<string, unknown>, Record<string, unknown>, string, string]> = [
        [{ customer_id: BRAVO.customerId }, { customer_id: "C9998" }, BRAVO.customerId, "C9998"],
        [{ items: [{ product_id: BRAVO.productId, quantity: 1 }] }, { items: [{ product_id: "P9998", quantity: 1 }] }, BRAVO.productId, "P9998"],
      ];
      for (const [theirs, nobodys, theirId, nobodyId] of pairs) {
        const a1 = await asA(() => callTool("add_to_draft", theirs));
        const a2 = await asA(() => callTool("add_to_draft", nobodys));
        expect(a1.isError).toBe(true);
        expect(a1.content[0]!.text.replace(theirId, "X")).toBe(a2.content[0]!.text.replace(nobodyId, "X"));
        noLeak(a1, `add_to_draft ${JSON.stringify(theirs)}`, [theirId]);
      }
      expect((await asA(() => callTool("view_draft"))).structuredContent).toEqual({ draft: null });
    }, 60_000);

    it("A submitting and clearing A's own draft never touches B's draft or B's orders", async () => {
      const before = await bOrderCount();
      await asA(() => callTool("add_to_draft", { customer_id: "C001", items: [{ product_id: "P001", quantity: 1 }] }));
      const submitted = await asA(() => callTool("submit_draft"));
      expect(submitted.isError, JSON.stringify(submitted)).toBeFalsy();
      noLeak(submitted, "submit_draft");
      await asA(() => callConfirmed("clear_draft"));
      expect(await bOrderCount()).toBe(before);
      const still = await bDraft();
      expect(still.draft).toMatchObject({ customer_id: BRAVO.customerId, lines: [{ product_id: BRAVO.productId, quantity: 3 }] });
    }, 60_000);
  });

  describe("9. bulk imports through the queue (step 12)", () => {
    type Status = { import_id: string; finished: boolean; status: string; done: number; failed: number; failed_rows: Array<{ row: number; reason: string }> };
    // Polls get_import_status until the background consumer has finished.
    const waitFor = async (as: typeof asA, importId: string): Promise<Status> => {
      let s: Status | undefined;
      for (let i = 0; i < 40 && !s?.finished; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        s = (await as(() => callTool("get_import_status", { import_id: importId }))).structuredContent as Status;
      }
      expect(s?.finished, JSON.stringify(s)).toBe(true);
      return s!;
    };
    const goodRows = (n: number) => Array.from({ length: n }, (_, i) => `2026-10-0${i + 1},C001,P001,1`);

    it("A's import writes only into A's database: B's customer and product get the same 'not found' as IDs nobody has", async () => {
      const before = await bOrderCount();
      const csv = [IMPORT_HEADER,
        "2026-10-01,C001,P001,1",                    // A's own: imported
        `2026-10-02,${BRAVO.customerId},P001,1`,     // B's customer
        "2026-10-03,C9998,P001,1",                   // nobody's customer
        `2026-10-04,C001,${BRAVO.productId},1`,      // B's product
        "2026-10-05,C001,P9998,1",                   // nobody's product
      ].join("\n");
      const started = await asA(() => callConfirmed("bulk_import_orders", { csv }));
      expect(started.isError, JSON.stringify(started)).toBeFalsy();
      const s = await waitFor(asA, (started.structuredContent as { import_id: string }).import_id);
      expect(s).toMatchObject({ status: "done", done: 1, failed: 4 });
      const reason = (row: number) => s.failed_rows.find((f) => f.row === row)!.reason;
      expect(reason(2).replace(BRAVO.customerId, "<id>")).toBe(reason(3).replace("C9998", "<id>"));
      expect(reason(4).replace(BRAVO.productId, "<id>")).toBe(reason(5).replace("P9998", "<id>"));
      noLeak(s, "get_import_status", [BRAVO.customerId, BRAVO.productId]);
      expect(await bOrderCount()).toBe(before);
    }, 120_000);

    it("a message whose envelope names the other company is refused: nothing is written in either company", async () => {
      const before = await bOrderCount();
      const importId = crypto.randomUUID();
      const rows = [{ row: 1, cells: ["2026-10-01", "C001", "P001", "1"] }];
      // A's user, B's company (A isn't a member of B), and the other way round.
      for (const envelope of [
        { orgId: co.b.orgId, userId: co.a.userId, requestId: crypto.randomUUID() },
        { orgId: co.a.orgId, userId: co.b.userId, requestId: crypto.randomUUID() },
      ]) {
        expect(await handleImportMessage({ envelope, importId, plan: "free", batch: 1, rows })).toMatchObject({ kind: "refused" });
      }
      expect(await bOrderCount()).toBe(before);
      const keyLike = `imp_${importId.replaceAll("-", "")}_%`;
      for (const [url, org] of [[env.MIGRATION_DATABASE_URL, co.a.orgId], [env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId]] as const) {
        const written = await asOwnerOn(url, org, async (c) => (await c.query(
          "select (select count(*) from orders where org_id = $1 and idempotency_key like $2)::int as orders, (select count(*) from imports where org_id = $1 and import_id = $3)::int as imports",
          [org, keyLike, importId])).rows[0]);
        expect(written, org).toEqual({ orders: 0, imports: 0 });
      }
    });

    it("B's import can't be read by A, or written to with A's envelope", async () => {
      const started = await asB(() => callConfirmed("bulk_import_orders", { csv: [IMPORT_HEADER, ...goodRows(1)].join("\n") }));
      expect(started.isError, JSON.stringify(started)).toBeFalsy();
      const bImport = (started.structuredContent as { import_id: string }).import_id;
      await waitFor(asB, bImport);

      // A asks for B's import: the same answer as for an ID nobody has.
      const nobody = crypto.randomUUID();
      const seenB = (await asA(() => callTool("get_import_status", { import_id: bImport }))).content[0]!.text;
      const seenNobody = (await asA(() => callTool("get_import_status", { import_id: nobody }))).content[0]!.text;
      expect(seenB.replace(bImport, "<id>")).toBe(seenNobody.replace(nobody, "<id>"));
      noLeak(seenB, "get_import_status (B's import)");

      // A message for B's import with A's own (valid) envelope finds no such
      // import in A's company, and writes nothing anywhere.
      const before = await bOrderCount();
      const outcome = await handleImportMessage({
        envelope: { orgId: co.a.orgId, userId: co.a.userId, requestId: crypto.randomUUID() },
        importId: bImport, plan: "free", batch: 1, rows: [{ row: 2, cells: ["2026-10-02", "C001", "P001", "1"] }],
      });
      expect(outcome).toEqual({ kind: "no_import" });
      expect(await bOrderCount()).toBe(before);
      const bRows = await asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
        (await c.query("select row_number from import_rows where org_id = $1 and import_id = $2 order by 1", [co.b.orgId, bImport])).rows);
      expect(bRows).toEqual([{ row_number: 1 }]);
    }, 120_000);
  });

  describe("10. year-end sales reports in a Workflow (step 13)", () => {
    // Starts a report through /mcp and waits until the run has saved it
    // (awaiting_approval). The run is watched from before it starts.
    const startAndBuild = async (as: typeof asA, year: number) => {
      const wf = await introspectWorkflow(env.SALES_REPORT);
      try {
        const started = await as(() => callConfirmed("start_sales_report", { year }));
        expect(started.isError, JSON.stringify(started)).toBeFalsy();
        const [run] = await wf.get();
        await run!.waitForStepResult({ name: "save-report" });
        return (started.structuredContent as { report_id: string }).report_id;
      } finally {
        await wf.dispose();
      }
    };
    const bReport = (reportId: string) =>
      asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
        (await c.query("select status, approved_by, published_at from sales_reports where org_id = $1 and report_id = $2", [co.b.orgId, reportId])).rows[0]);

    it("B's report can't be read or approved by A: the same answer as an ID nobody has, and B's report is untouched", async () => {
      const bId = await startAndBuild(asB, 2026);
      const nobody = crypto.randomUUID();
      for (const tool of ["get_report_status", "approve_report"]) {
        const seenB = (await asA(() => callTool(tool, { report_id: bId }))).content[0]!.text;
        const seenNobody = (await asA(() => callTool(tool, { report_id: nobody }))).content[0]!.text;
        expect(seenB.replace(bId, "<id>"), tool).toBe(seenNobody.replace(nobody, "<id>"));
        expect(seenB, tool).toContain("No report");
        noLeak(seenB, `${tool} (B's report)`);
      }
      // With no ID, A sees its own company's latest report, never B's.
      const latest = await asA(() => callTool("get_report_status", {}));
      expect(JSON.stringify(latest)).not.toContain(bId);
      noLeak(latest, "get_report_status (latest)");
      expect(await bReport(bId)).toEqual({ status: "awaiting_approval", approved_by: null, published_at: null });
    }, 120_000);

    it("a run whose envelope names the other company is refused, and writes nothing in either database", async () => {
      // A's user with B's company (A isn't a member of B), and the other way round.
      for (const envelope of [
        { orgId: co.b.orgId, userId: co.a.userId, requestId: crypto.randomUUID() },
        { orgId: co.a.orgId, userId: co.b.userId, requestId: crypto.randomUUID() },
      ]) {
        const reportId = crypto.randomUUID();
        const params = { envelope, reportId, from: "2026-01", to: "2026-12", plan: "free", sizeConfirmed: true };
        // The params themselves are valid, so the only thing that can refuse this
        // run is the envelope check (the starter isn't a member of that company),
        // never a bad-params "no_report".
        expect(ReportParamsSchema.safeParse(params).success).toBe(true);
        await using run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
        await env.SALES_REPORT.create({ id: reportId, params });
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ outcome: "refused", reason: REFUSED.starterGone });
        for (const [url, org] of [[env.MIGRATION_DATABASE_URL, co.a.orgId], [env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId]] as const) {
          const rows = await asOwnerOn(url, org, async (c) =>
            (await c.query("select 1 from sales_reports where org_id = $1 and report_id = $2", [org, reportId])).rows);
          expect(rows, `${org} ${JSON.stringify(envelope)}`).toEqual([]);
        }
      }
    }, 120_000);

    it("A's report is built from A's database only: nothing of B's in it", async () => {
      const aId = await startAndBuild(asA, 2026);
      const status = await asA(() => callTool("get_report_status", { report_id: aId }));
      expect(status.structuredContent).toMatchObject({ report_id: aId, status: "awaiting_approval" });
      noLeak(status, "get_report_status (A's report)");
      // Its order count is A's own count for the year, in A's database.
      const aOrders = await asOwnerOn(env.MIGRATION_DATABASE_URL, co.a.orgId, async (c) =>
        Number((await c.query<{ n: string }>(
          "select count(*) as n from orders where org_id = $1 and order_date >= '2026-01-01' and order_date < '2027-01-01'", [co.a.orgId])).rows[0]!.n));
      expect((status.structuredContent!.report as { orders: number }).orders).toBe(aOrders);
    }, 120_000);
  });

  describe("11. sales reports as MCP tasks (step 14)", () => {
    const NOT_FOUND = { code: -32602, message: "Failed to retrieve task: Task not found" };
    const taskCall = (as: typeof asA, method: string, params: Record<string, unknown>) =>
      as(() => modernRaw(7, method, params, TASKS_CAPS));
    // Starts a report as a task through /mcp and waits until the run has saved
    // it (awaiting_approval). The run is watched from before it starts.
    const startTaskAndBuild = async (as: typeof asA, from_month: string, to_month: string) => {
      const wf = await introspectWorkflow(env.SALES_REPORT);
      try {
        const started = await taskCall(as, "tools/call", { name: "generate_sales_report", arguments: { from_month, to_month } });
        expect(started.body.result, JSON.stringify(started.body)).toMatchObject({ resultType: "task" });
        const [run] = await wf.get();
        await run!.waitForStepResult({ name: "save-report" });
        return started.body.result!.taskId as string;
      } finally {
        await wf.dispose();
      }
    };
    const bRow = (reportId: string) =>
      asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
        (await c.query("select status, approved_by, cancelled_by, published_at from sales_reports where org_id = $1 and report_id = $2",
          [co.b.orgId, reportId])).rows[0]);

    // Retry-safe: a failed attempt can leave a report open, and a new start for
    // the same months would return it instead of starting a run.
    const closeOpenReports = async () => {
      for (const [url, org] of [[env.MIGRATION_DATABASE_URL, co.a.orgId], [env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId]] as const) {
        await asOwnerOn(url, org, (c) => c.query(
          `update sales_reports set status = 'failed', reason = 'Closed by the test set-up.'
           where org_id = $1 and status in ('running', 'awaiting_confirmation', 'awaiting_approval')`, [org]));
      }
    };

    it("A's tasks/get, tasks/update and tasks/cancel on B's task get exactly the same answer as a random ID; B's task is untouched", async () => {
      await closeOpenReports();
      // B's run is watched for the whole test, so it stays alive while A tries to reach it.
      const wf = await introspectWorkflow(env.SALES_REPORT);
      try {
        const started = await taskCall(asB, "tools/call", { name: "generate_sales_report", arguments: { from_month: "2026-01", to_month: "2026-02" } });
        expect(started.body.result, JSON.stringify(started.body)).toMatchObject({ resultType: "task" });
        const bId = started.body.result!.taskId as string;
        const [run] = await wf.get();
        await run!.waitForStepResult({ name: "save-report" });
        const nobody = crypto.randomUUID();
        const approve = { inputResponses: { approve: { action: "accept", content: { approve: true } } } };
        for (const [method, extra] of [["tasks/get", {}], ["tasks/update", approve], ["tasks/cancel", {}]] as const) {
          const seenB = await taskCall(asA, method, { taskId: bId, ...extra });
          const seenNobody = await taskCall(asA, method, { taskId: nobody, ...extra });
          // Word for word the same answer (same status, same JSON-RPC error), and it's "not found".
          expect(seenB, method).toEqual(seenNobody);
          expect(seenB.body.error, method).toEqual(NOT_FOUND);
          noLeak(seenB.body, `${method} (B's task)`);
        }
        // B's report wasn't approved, cancelled or published, and B still sees its own approval form.
        expect(await bRow(bId)).toEqual({ status: "awaiting_approval", approved_by: null, cancelled_by: null, published_at: null });
        expect((await taskCall(asB, "tasks/get", { taskId: bId })).body.result).toMatchObject({ taskId: bId, status: "input_required" });
      } finally {
        await wf.dispose();
      }
    }, 120_000);

    it("A's own task holds only A's data, and A's approval of it never reaches B's report", async () => {
      await closeOpenReports();
      const bId = await startTaskAndBuild(asB, "2026-03", "2026-04");
      // A's run is watched until it has published, so the approval's wake-up reaches it.
      const wf = await introspectWorkflow(env.SALES_REPORT);
      try {
        const started = await taskCall(asA, "tools/call", { name: "generate_sales_report", arguments: { from_month: "2026-03", to_month: "2026-04" } });
        expect(started.body.result, JSON.stringify(started.body)).toMatchObject({ resultType: "task" });
        const aId = started.body.result!.taskId as string;
        const [run] = await wf.get();
        await run!.waitForStepResult({ name: "save-report" });
        const seen = await taskCall(asA, "tasks/get", { taskId: aId });
        expect(seen.body.result).toMatchObject({ taskId: aId, status: "input_required" });
        noLeak(seen.body, "tasks/get (A's task)");
        expect(JSON.stringify(seen.body)).not.toContain(bId);
        // A approves A's own report: B's report, for the same months, is untouched.
        expect((await taskCall(asA, "tasks/update", { taskId: aId, inputResponses: { approve: { action: "accept", content: { approve: true } } } })).body.error)
          .toBeUndefined();
        await run!.waitForStatus("complete");
      } finally {
        await wf.dispose();
      }
      expect(await bRow(bId)).toEqual({ status: "awaiting_approval", approved_by: null, cancelled_by: null, published_at: null });
    }, 120_000);
  });

  describe("12. events (step 15)", () => {
    const SECRET = `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;
    const RECEIVER = "https://receiver.example.com/cross-tenant";
    const poll = (as: typeof asA, cursor: string | null) => as(() => modernRaw(31, "events/poll", { name: "order.created", arguments: {}, cursor }));
    const bOutbox = () => asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
      (await c.query<{ event_id: string; published_at: string | null }>(
        "select event_id::text as event_id, published_at::text as published_at from event_outbox where org_id = $1 order by occurred_at", [co.b.orgId])).rows);
    // DNS-over-HTTPS and the receiver, stubbed in this isolate: nothing leaves the machine.
    const stubNetwork = () => {
      const received: string[] = [];
      const realFetch = globalThis.fetch;
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);
        if (url.hostname === "cloudflare-dns.com") return Response.json({ Status: 0, Answer: url.searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.216.34" }] : [] });
        if (url.hostname === "receiver.example.com") {
          const body = await req.text();
          received.push(body);
          const parsed = JSON.parse(body) as { type?: string; challenge?: string };
          return parsed.type === "verification" ? Response.json({ challenge: parsed.challenge }) : new Response("ok");
        }
        return realFetch(input, init);
      });
      return { received, restore: () => spy.mockRestore() };
    };

    it("B's events never reach A: A's list_recent_events and events/poll show none of B's events or words", async () => {
      const startA = (await poll(asA, null)).body.result!.cursor as string;
      const made = await asB(() => callTool("create_order", { customer_id: BRAVO.customerId, items: [{ product_id: BRAVO.productId, quantity: 1 }] }));
      expect(made.isError, JSON.stringify(made)).toBeFalsy();
      const bIds = (await bOutbox()).map((r) => r.event_id);
      expect(bIds.length).toBeGreaterThan(0);
      // The test is real: B sees its own event.
      const bList = await asB(() => callTool("list_recent_events", { limit: 50 }));
      expect(JSON.stringify(bList.structuredContent)).toContain(bIds.at(-1)!);

      const aList = await asA(() => callTool("list_recent_events", { limit: 50 }));
      expect(aList.isError, JSON.stringify(aList)).toBeFalsy();
      for (const id of bIds) expect(JSON.stringify(aList)).not.toContain(id);
      noLeak(aList, "list_recent_events");

      await new Promise((r) => setTimeout(r, 3_000)); // past the poll horizon's margin
      const aPoll = await poll(asA, startA);
      expect(aPoll.body.error, JSON.stringify(aPoll.body)).toBeUndefined();
      for (const id of bIds) expect(JSON.stringify(aPoll.body)).not.toContain(id);
      noLeak(aPoll.body, "events/poll");
    }, 120_000);

    it("a cursor B was given is refused for A with exactly the same answer as a forged one", async () => {
      const bCursor = (await poll(asB, null)).body.result!.cursor as string;
      const withB = await poll(asA, bCursor);
      const forged = await poll(asA, "Zm9yZ2Vk");
      expect(withB.body.error?.code).toBe(-32602);
      expect(withB.body.error).toEqual(forged.body.error);
      noLeak(withB.body, "events/poll with B's cursor");
    }, 60_000);

    it("a queue message naming one company never reads the other's outbox or uses the other's subscriptions", async () => {
      const net = stubNetwork();
      try {
        const subscribed = await asA(() => modernRaw(32, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url: RECEIVER, secret: SECRET } }));
        expect(subscribed.body.error, JSON.stringify(subscribed.body)).toBeUndefined();
        const aSub = subscribed.body.result!.id as string;
        // An event only B has, written straight to B's outbox (unpublished, so no background send).
        const bEvent = await asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) => (await c.query<{ id: string }>(
          `insert into event_outbox (org_id, event_id, name, dedupe_key, data, created_by, request_id)
           values ($1, gen_random_uuid(), 'order.created', 'SO-9099', $2::jsonb, 'test', gen_random_uuid()) returning event_id::text as id`,
          [co.b.orgId, JSON.stringify({ order_id: "SO-9099", order_date: "2026-06-01", total_rupees: 1, customer_name: BRAVO.customer })])).rows[0]!.id);
        const envA = { orgId: co.a.orgId, userId: co.a.userId, requestId: crypto.randomUUID() };
        const envB = { orgId: co.b.orgId, userId: co.b.userId, requestId: crypto.randomUUID() };

        // Publishing B's event ID under A's envelope reads A's outbox: nothing found, nothing sent.
        expect(await handleEventMessage({ kind: "publish", envelope: envA, eventIds: [bEvent] }, false)).toEqual({ kind: "published", events: 0, deliveries: 0 });
        // A's subscription under B's envelope: B's object has no such subscription.
        expect(await handleEventMessage({ kind: "deliver", envelope: envB, subscriptionId: aSub, eventId: bEvent }, false)).toEqual({ kind: "skipped", why: "gone" });
        // A's own subscription with B's event ID: A's outbox has no such event.
        expect(await handleEventMessage({ kind: "deliver", envelope: envA, subscriptionId: aSub, eventId: bEvent }, false)).toEqual({ kind: "failed", why: "no_such_event" });

        expect(net.received.filter((b) => !b.includes('"verification"'))).toEqual([]);
        expect((await bOutbox()).find((r) => r.event_id === bEvent)!.published_at).toBeNull();
        expect(await companyEvents(co.b.orgId).subscriptionsFor(co.b.orgId, "order.created")).toEqual([]);
        expect(await companyEvents(co.a.orgId).subscriptionsFor(co.a.orgId, "order.created")).toEqual([aSub]);
      } finally {
        await asA(() => modernRaw(33, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: RECEIVER } }));
        net.restore();
      }
    }, 120_000);
  });

  describe("13. the audit log (step 16)", () => {
    // Both companies' rows, read as the owner in each one's own database.
    const auditRows = (url: string, orgId: string) => asOwnerOn(url, orgId, async (c) =>
      (await c.query<{ user_id: string; action: string }>("select user_id, action from audit_log where org_id = $1", [orgId])).rows);
    const waitForRows = async (url: string, orgId: string) => {
      for (const end = Date.now() + 15_000; Date.now() < end;) {
        if ((await auditRows(url, orgId)).length > 0) return;
        await new Promise((r) => setTimeout(r, 300));
      }
    };

    it("each company's calls land only in its own database, and get_audit_log never shows the other company's rows", async () => {
      await asA(() => callTool("whoami"));
      await asB(() => callTool("whoami"));
      await waitForRows(env.MIGRATION_DATABASE_URL, co.a.orgId);
      await waitForRows(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId);
      // The test is real: each company has rows, each in its own database only.
      expect((await auditRows(env.MIGRATION_DATABASE_URL, co.a.orgId)).length).toBeGreaterThan(0);
      expect((await auditRows(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId)).length).toBeGreaterThan(0);
      expect(await auditRows(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.a.orgId)).toEqual([]);
      expect(await auditRows(env.MIGRATION_DATABASE_URL, co.b.orgId)).toEqual([]);

      for (const [as, me, other] of [[asA, co.a, co.b], [asB, co.b, co.a]] as const) {
        const r = await as(() => callTool("get_audit_log", {}));
        expect(r.isError, JSON.stringify(r)).toBeFalsy();
        const text = JSON.stringify(r);
        expect(text).not.toContain(other.userId);
        expect(text).not.toContain(other.orgId);
        expect((r.structuredContent as { entries: Array<{ user_id: string }> }).entries.some((e) => e.user_id === me.userId)).toBe(true);
      }
      noLeak(await asA(() => callTool("get_audit_log", { tool: "whoami" })), "get_audit_log");
    }, 120_000);

    it("B's cursor and B's ID in a filter get A nothing of B's", async () => {
      // A cursor made from B's newest row, sent by A: A's own rows only, or nothing, never B's.
      const bPage = await asB(() => callTool("get_audit_log", {}));
      const bEntries = (bPage.structuredContent as { entries: Array<{ at: string }> }).entries;
      expect(bEntries.length).toBeGreaterThan(0);
      const [bRow] = await asOwnerOn(env.ENTERPRISE_MIGRATION_DATABASE_URL, co.b.orgId, async (c) =>
        (await c.query<{ at: string; id: string }>(
          `select to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at, audit_id::text as id
           from audit_log where org_id = $1 order by at desc limit 1`, [co.b.orgId])).rows);
      const bCursor = btoa(`${bRow!.at}|${bRow!.id}`).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      const withB = await asA(() => callTool("get_audit_log", { cursor: bCursor }));
      expect(JSON.stringify(withB)).not.toContain(co.b.userId);
      // There is no field for a user or company: naming B is refused, never acted on.
      for (const field of ["user_id", "org_id", "userId", "orgId"]) {
        const r = await asA(() => callTool("get_audit_log", { [field]: co.b.userId }));
        expect(r.isError, field).toBe(true);
        expect(r.content[0]!.text, field).toContain(`Unknown field(s): ${field}`);
      }
    }, 120_000);
  });
});
