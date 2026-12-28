// The tenant module (src/tenant.ts): one context per request, and the helpers
// every later step uses to name things after the company.
//
// Why these tests:
// - The company and user must come ONLY from the verified token. Membership
//   and role must be re-read on every request, so a removal or demotion bites
//   on the very next call, with the same token.
// - A tool argument that names another company must never be used: every tool
//   refuses it, and no tool's input schema even has such a field.
// - The naming helpers are the only way to build KV keys and Durable Object
//   names, so they must never let one company's name collide with another's.
// - Every tool call leaves exactly one log line with the company and user, and
//   never the token or the person's email.

import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_RETRY } from "./live-retry";
import { ORG_CLAIM } from "../src/auth-options";
import {
  TenantEnvelopeSchema,
  envelopeFor,
  reloadTenant,
  resolveTenant,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../src/tenant";
import { MODERN_VERSION, asUser, callTool, modernCall } from "./mcp-client";
import { BASE, type Connected, connect, freshen, postJson, signUpAndConnect, uniqueEmail } from "./oauth";

const RESOURCE = `${BASE}/mcp`;
const A = { orgId: "orgA", userId: "user1" };
const B = { orgId: "orgB", userId: "user1" };

const setRole = (userId: string, orgId: string, role: string) =>
  env.DB.prepare("update member set role = ? where userId = ? and organizationId = ?").bind(role, userId, orgId).run();
const removeMember = (userId: string, orgId: string) =>
  env.DB.prepare("delete from member where userId = ? and organizationId = ?").bind(userId, orgId).run();

// A second person in an existing company, as a plain member (as in isolation.test.ts).
async function joinAsMember(company: Connected, name: string): Promise<Connected> {
  const email = uniqueEmail();
  const password = "correct-horse-member";
  await postJson("/api/auth/sign-up/email", { name, email, password });
  const { id: userId } = (await env.DB.prepare("select id from user where email = ?").bind(email).first<{ id: string }>())!;
  await env.DB.prepare("delete from member where userId = ?").bind(userId).run();
  await env.DB
    .prepare("insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), company.orgId, userId, new Date().toISOString())
    .run();
  const tokens = await connect(email, password);
  return { ...tokens, userId, orgId: company.orgId, email };
}

// A raw tools/call, for refusals that happen before any tool runs (401/403).
function rawToolCall(token: string, name: string, args: Record<string, unknown> = {}) {
  return exports.default!.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": name,
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name, arguments: args, _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }),
  }));
}

describe("tenantKey: KV keys inside the caller's company", { retry: LIVE_RETRY }, () => {
  it("starts every key with the company from the context", () => {
    expect(tenantKey(A, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(A, "cache", "summary", "2026-11")).toBe("org:orgA:cache:summary:2026-11");
  });

  it("gives two companies different keys for the same parts", () => {
    expect(tenantKey(A, "settings")).not.toBe(tenantKey(B, "settings"));
  });

  it("refuses a part that could fake another company's key, an empty part, or no part at all", () => {
    // "x:org:orgB:settings" would otherwise build org:orgA:x:org:orgB:settings,
    // which a careless prefix search could read as orgB's.
    expect(() => tenantKey(A, "x:org:orgB:settings")).toThrow(/key part/);
    expect(() => tenantKey(A, "")).toThrow(/key part/);
    expect(() => tenantKey(A, "a b")).toThrow(/key part/);
    expect(() => tenantKey(A)).toThrow(/at least one part/);
    expect(() => tenantKey({ orgId: "orgA:evil", userId: "u" }, "settings")).toThrow(/orgId/);
  });
});

describe("tenantObjectName: Durable Object names", { retry: LIVE_RETRY }, () => {
  it("names one object per person in a company, or one per company", () => {
    expect(tenantObjectName(A)).toBe("org:orgA:user:user1");
    expect(tenantObjectName(A, "company")).toBe("org:orgA");
  });

  it("never gives the same name to two companies or two people", () => {
    expect(tenantObjectName(A)).not.toBe(tenantObjectName(B)); // same user ID, other company
    expect(tenantObjectName(A)).not.toBe(tenantObjectName({ orgId: "orgA", userId: "user2" }));
    expect(tenantObjectName(A, "company")).not.toBe(tenantObjectName(B, "company"));
  });

  it("refuses IDs that could break the name apart", () => {
    expect(() => tenantObjectName({ orgId: "orgA", userId: "u:user:x" })).toThrow(/userId/);
  });
});

describe("TenantEnvelope: what background work carries", { retry: LIVE_RETRY }, () => {
  const tenant: TenantContext = { ...A, role: "admin", tier: "shared", database: "HYPERDRIVE", plan: "free", monthlyCalls: 100, clientId: "claude", requestId: "req-1" };

  it("carries exactly the company, the user and the request, nothing else", () => {
    expect(envelopeFor(tenant)).toEqual({ orgId: "orgA", userId: "user1", requestId: "req-1" });
  });

  it("rejects an envelope with extra fields (such as a role to trust) or bad IDs", () => {
    expect(TenantEnvelopeSchema.safeParse({ ...envelopeFor(tenant), role: "admin" }).success).toBe(false);
    expect(TenantEnvelopeSchema.safeParse({ orgId: "", userId: "u", requestId: "r" }).success).toBe(false);
    expect(TenantEnvelopeSchema.safeParse({ orgId: "a:b", userId: "u", requestId: "r" }).success).toBe(false);
  });

  it("reloadTenant re-reads membership and role NOW: a demotion shows, a removal stops the work", async () => {
    const me = await signUpAndConnect("Envelope Owner");
    const envelope = { orgId: me.orgId, userId: me.userId, requestId: "req-123" };
    expect(await reloadTenant(envelope)).toMatchObject({ ...envelope, role: "admin", tier: "shared" });

    await setRole(me.userId, me.orgId, "member");
    expect(await reloadTenant(envelope)).toMatchObject({ role: "member" });

    await removeMember(me.userId, me.orgId);
    expect(await reloadTenant(envelope)).toBeNull();
    expect(await reloadTenant({ ...envelope, extra: 1 })).toBeNull();
  });
});

describe("resolveTenant: one context per request, from the token and the membership table", { retry: LIVE_RETRY }, () => {
  it("builds { orgId, userId, role, tier } from the claims and the current membership", async () => {
    const me = await signUpAndConnect("Context Owner");
    const tenant = await resolveTenant({ sub: me.userId, [ORG_CLAIM]: me.orgId, azp: "claude" }, "req-7", RESOURCE);
    expect(tenant).toEqual({ orgId: me.orgId, userId: me.userId, role: "admin", tier: "shared", database: "HYPERDRIVE", plan: "free", monthlyCalls: 100, clientId: "claude", requestId: "req-7" });
  });

  it("answers 401, with the sign-in pointer, for a token without a company or a user", async () => {
    for (const claims of [{ sub: "u1", azp: "claude" }, { [ORG_CLAIM]: "orgA", azp: "claude" }, { sub: "u1", [ORG_CLAIM]: "", azp: "claude" }]) {
      const response = await resolveTenant(claims, "req", RESOURCE);
      expect(response).toBeInstanceOf(Response);
      const r = response as Response;
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
      expect(JSON.stringify(await r.json())).toContain("doesn't say which user and company");
    }
  });

  it("answers 403 for a company the user isn't a member of, even if the token names it", async () => {
    const me = await signUpAndConnect("Not In Theirs");
    const theirs = await signUpAndConnect("Owner Of Theirs");
    const response = await resolveTenant({ sub: me.userId, [ORG_CLAIM]: theirs.orgId, azp: "claude" }, "req", RESOURCE);
    expect((response as Response).status).toBe(403);
  });
});

// The smallest VALID input for each tool, so the only problem is the extra field.
const VALID_INPUT: Record<string, Record<string, unknown>> = {
  whoami: {},
  describe_schema: {},
  answer_business_question: { question: "monthly_revenue" },
  compare_designs: { question: "customer_count" },
  list_orders: {},
  get_sales_summary: { group_by: "month" },
  create_order: { customer_id: "C001", items: [{ product_id: "P001", quantity: 1 }] },
  open_order_form: {},
  list_company_members: {},
  list_my_companies: {},
  get_company_settings: {},
  update_company_settings: { currency: "PKR" },
  update_company_playbook: { sales_targets: [] },
  invite_member: { email: "someone@example.com" },
  remove_member: { email: "someone@example.com" },
  search_sales_policy: { question: "How much discount can I give?" },
  find_products: { query: "rice" },
  // Step 11: the draft-order tools (the draft lives in the caller's own UserState object).
  add_to_draft: { customer_id: "C001" },
  view_draft: {},
  clear_draft: {},
  submit_draft: {},
  add_policy_document: { document_id: "delivery", text: "# Delivery\nOwner: Logistics\n\n1. Orders ship the same day." },
  // Step 12: bulk imports (the company and user come from the token, never the CSV).
  bulk_import_orders: { csv: "order_date,customer_id,product_id,quantity\n2026-11-01,C001,P001,1" },
  get_import_status: {},
  // Step 13: year-end sales reports (a Workflow run carries the envelope from the token).
  start_sales_report: { year: 2026 },
  get_report_status: {},
  approve_report: { report_id: "00000000-0000-4000-8000-000000000000" },
  generate_sales_report: { from_month: "2026-01", to_month: "2026-01" },
  list_recent_events: {},
  get_audit_log: {},
  // Step 20: the plan and usage (the company comes from the token).
  get_my_plan: {},
  upgrade_plan: { plan: "pro" },
};

const FOREIGN_FIELDS = ["org_id", "orgId", "company_id", "tenant_id", "user_id", "userId"] as const;

describe("negative tests through /mcp", { retry: LIVE_RETRY }, () => {
  it("a removed member's still-valid token gets 403 on the very next tool call", async () => {
    const admin = await signUpAndConnect("Removing Admin");
    const member = await joinAsMember(admin, "Leaving Member");
    expect((await rawToolCall(member.accessToken, "whoami")).status).toBe(200);
    await removeMember(member.userId, admin.orgId);
    const response = await rawToolCall(member.accessToken, "list_orders");
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain("no longer a member of this company");
  });

  it("a demoted admin is refused the admin tool on the very next call, with the same token", async () => {
    const admin = await signUpAndConnect("Soon Demoted");
    const before = await asUser(admin.accessToken, () => callTool("list_company_members"));
    expect(before.isError).toBeFalsy();
    await setRole(admin.userId, admin.orgId, "member");
    const after = await asUser(admin.accessToken, () => callTool("list_company_members"));
    expect(after.isError).toBe(true);
    expect(after.content[0]!.text).toMatch(/^Not allowed \(403\)/);
    expect(after.structuredContent).toBeUndefined();
  });

  // One test per tool (step 13): the single 27-tool test made 162 calls in one
  // test and timed out at 300 s on every attempt in the full suite. Split, a
  // slow tool shows up by name, and a retry repeats only that tool's 6 calls.
  // The two companies are signed up once for all of these tests.
  describe("every tool refuses an argument naming a company or a user, and never acts on it", () => {
    let me: Connected;
    let theirs: Connected;
    beforeAll(async () => {
      me = await signUpAndConnect("Tries Another Company");
      theirs = await signUpAndConnect("The Other Company");
    }, 60_000);
    // These 28 tests share one sign-in; a slow run must not outlive its token.
    beforeEach(async () => {
      await freshen(me);
    }, 60_000);

    it("the list below covers every tool the server has", async () => {
      const listed = (await asUser(me.accessToken, () => modernCall(1, "tools/list"))) as { result: { tools: Array<{ name: string }> } };
      expect(listed.result.tools.map((t) => t.name).sort()).toEqual(Object.keys(VALID_INPUT).sort());
    }, 60_000);

    it.each(Object.entries(VALID_INPUT))("%s refuses each of the six fields", async (tool, args) => {
      for (const field of FOREIGN_FIELDS) {
        const started = Date.now();
        const result = await asUser(me.accessToken, () => callTool(tool, { ...args, [field]: theirs.orgId }));
        // Timing only (no token, no email), to see which calls are slow.
        console.log(JSON.stringify({ event: "refusal_call", tool, field, ms: Date.now() - started }));
        expect(result.isError, `${tool} with ${field}`).toBe(true);
        expect(result.content[0]!.text, `${tool} with ${field}`).toContain(`Unknown field(s): ${field}`);
        expect(JSON.stringify(result), `${tool} with ${field}`).not.toContain(theirs.email);
      }
    }, 60_000);
  });

  it("no tool's input schema has a field for a company, tenant or user", async () => {
    const listed = (await modernCall(1, "tools/list")) as {
      result: { tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown>; additionalProperties?: unknown } }> };
    };
    for (const tool of listed.result.tools) {
      const fields = Object.keys(tool.inputSchema.properties ?? {});
      expect(fields.filter((f) => /org|company|tenant|user/i.test(f)), tool.name).toEqual([]);
      // Strict: an unknown field is refused, never quietly dropped.
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });
});

describe("one log line per tool call", { retry: LIVE_RETRY }, () => {
  afterEach(() => vi.restoreAllMocks());

  const toolCallLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.includes('"event":"tool_call"'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  it("names the company, user, app, tier, request, tool, outcome and duration, and never the token or email", async () => {
    const me = await signUpAndConnect("Logged Caller");
    const spy = vi.spyOn(console, "log");
    await asUser(me.accessToken, () => callTool("whoami"));
    const lines = toolCallLines(spy);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "tool_call", tool: "whoami", orgId: me.orgId, userId: me.userId, clientId: me.clientId, tier: "shared", outcome: "ok" });
    expect(typeof lines[0]!.requestId).toBe("string");
    expect(typeof lines[0]!.ms).toBe("number");
    const everything = spy.mock.calls.map((args) => args.map(String).join(" ")).join("\n");
    expect(everything).not.toContain(me.accessToken);
    expect(everything).not.toContain(me.email);
  });

  it("records a role refusal as refused, and gives each request its own requestId", async () => {
    const admin = await signUpAndConnect("Log Admin");
    const member = await joinAsMember(admin, "Log Member");
    const spy = vi.spyOn(console, "log");
    await asUser(member.accessToken, () => callTool("list_company_members"));
    await asUser(member.accessToken, () => callTool("whoami"));
    const [refused, ok] = toolCallLines(spy);
    expect(refused).toMatchObject({ tool: "list_company_members", outcome: "refused", orgId: admin.orgId, userId: member.userId });
    expect(ok).toMatchObject({ tool: "whoami", outcome: "ok" });
    expect(refused!.requestId).not.toBe(ok!.requestId);
  });
});
