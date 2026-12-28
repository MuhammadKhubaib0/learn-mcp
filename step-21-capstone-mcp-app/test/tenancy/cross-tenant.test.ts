// The cross-tenant suite (book lesson 19.12): act as company A and try to reach
// company B through every door the server has. Every attempt must fail. Both
// companies' rows are in the same tables, so row-level security is what keeps
// them apart.
//
// The doors, one test each:
//   1. every tool answers only from A's own data;
//   2. B's audit cursor, and a field naming B;
//   3. resources and prompts;
//   4. queries with no company filter: row-level security alone;
//   5. a token naming B, and the company picker;
//   6. A's manager tools aimed at B's people;
//   7. access after removal from B.
// A's confirmation used by B is in confirm.test.ts (test 12). Each business table
// adds its own doors here in README prompt 4.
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
import { MODERN_VERSION, asUser, callConfirmed, callTool } from "../mcp-client";
import { BASE, type Connected, connect, cookiesFrom, postJson, signUpAndConnect, uniqueEmail } from "../oauth";
import { ownerLive, ownerRows } from "../owner-db";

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

describe.skipIf(!live)("cross-tenant: company A tries to reach company B (live)", { timeout: 120_000, retry: LIVE_RETRY }, () => {
  let a: Connected;
  let b: Connected;
  const bNonce = crypto.randomUUID();
  const asA = <T>(run: () => Promise<T>) => asUser(a.accessToken, run);
  // Everything that would prove a leak if it showed up in an answer to A.
  const noLeak = (value: unknown, where: string) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    for (const secret of [b.orgId, b.userId, b.email, "Bravo Only"]) expect(text, `${where} leaked "${secret}"`).not.toContain(secret);
  };
  const auditCount = async (orgId: string) => (await ownerRows(orgId, "select 1 from audit_log where org_id = $1", [orgId])).length;

  beforeAll(async () => {
    a = await signUpAndConnect("Alpha Manager");
    b = await signUpAndConnect("Bravo Only Manager");
    // Something of each company's to find: an audit row each, and a used confirmation of B's.
    for (const c of [a, b]) await writeAudit({ orgId: c.orgId, userId: c.userId, action: "get_started", outcome: "ok" });
    await inTenantTransaction(b.orgId, "write", (q) => q("insert into used_confirmations (org_id, nonce) values ($1, $2)", [b.orgId, bNonce]));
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

  it("3. there is no resource or prompt to read, whatever URI A guesses", async () => {
    for (const [method, params] of [
      ["resources/list", {}], ["prompts/list", {}],
      ["resources/read", { uri: `stockroom://org/${b.orgId}/stock` }], ["prompts/get", { name: `company:${b.orgId}` }],
    ] as const) {
      const { body } = await rpc(a.accessToken, method, params);
      const listed = Object.values((body.result ?? {}) as Record<string, unknown>).filter(Array.isArray).flat();
      expect(listed, method).toEqual([]);
      if (!method.endsWith("/list")) expect(body.error, method).toBeDefined();
    }
  });

  it("4. row-level security alone: with no company filter A sees only A's rows, can't write B's, and with no company set there are none", async () => {
    for (const table of ["audit_log", "used_confirmations"]) {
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
});
