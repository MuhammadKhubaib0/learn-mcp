// Step 16, prompt 3 (risk R3): the scope gate in src/scopes.ts.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer, requireScopes } from "@modelcontextprotocol/server";
import { isInsufficientScopeError } from "better-auth/oauth2";
import { z } from "zod";
import { LIVE_RETRY } from "./live-retry";
import { asUser, callTool, modernRaw, callConfirmed } from "./mcp-client";
import { type Connected, connect, postJson, signUpAndConnect, uniqueEmail } from "./oauth";
import { createServer } from "../src/server";
import {
  ADMIN_TOOLS, MAX_MCP_BODY_BYTES, METHOD_SCOPES, SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE, TOOL_SCOPES,
  checkScopes, scopeMode, scopesFor,
} from "../src/scopes";

type Registered = Record<string, { annotations?: { readOnlyHint?: boolean } }>;
const registeredTools = () => (createServer() as unknown as { _registeredTools: Registered })._registeredTools;
const post = (body: unknown, extra: Record<string, string> = {}) =>
  new Request("http://localhost/mcp", { method: "POST", headers: { "content-type": "application/json", ...extra }, body: typeof body === "string" ? body : JSON.stringify(body) });
const call = (name: string) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });
const ALL = [SCOPE_READ, SCOPE_WRITE, SCOPE_ADMIN];

describe("the scope map (offline)", () => {
  it("1. covers every tool the server registers, and nothing else", () => {
    expect(Object.keys(TOOL_SCOPES).sort()).toEqual(Object.keys(registeredTools()).sort());
  });

  it("2. a tool that writes never needs only stockroom:read, and a read-only tool needs exactly stockroom:read", () => {
    for (const [name, tool] of Object.entries(registeredTools())) {
      if (tool.annotations?.readOnlyHint === true) {
        expect(TOOL_SCOPES[name], name).toContain(SCOPE_READ);
        expect(TOOL_SCOPES[name], name).not.toContain(SCOPE_WRITE);
      }
      else expect(TOOL_SCOPES[name], name).toContain(SCOPE_WRITE);
    }
  });

  it("3. the admin tools are exactly the nine that check the admin role: eight writers need write AND admin, the audit log read AND admin", () => {
    expect([...ADMIN_TOOLS].sort()).toEqual([
      "add_policy_document", "approve_report", "bulk_import_orders", "get_audit_log", "invite_member", "remove_member", "update_company_playbook", "update_company_settings", "upgrade_plan",
    ]);
    for (const t of ADMIN_TOOLS) expect(TOOL_SCOPES[t]).toEqual(t === "get_audit_log" ? [SCOPE_READ, SCOPE_ADMIN] : [SCOPE_WRITE, SCOPE_ADMIN]);
  });

  it("4. fails closed: an unknown method or tool is 'unmapped', and notifications and responses need nothing", () => {
    expect(scopesFor({ jsonrpc: "2.0", id: 1, method: "admin/dropEverything" })).toEqual({ method: "admin/dropEverything", unmapped: true });
    expect(scopesFor(call("delete_all_orders"))).toEqual({ method: "tools/call", tool: "delete_all_orders", unmapped: true });
    expect(scopesFor({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(scopesFor({ jsonrpc: "2.0", id: 3, result: {} })).toBeNull();
    expect(scopesFor({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toEqual({ method: "tools/list", scopes: [] });
    expect(METHOD_SCOPES["tasks/cancel"]).toEqual([SCOPE_WRITE]);
  });

  it("4b. every request method the server actually registers (core, Tasks, Events, Skills) is in the map", () => {
    const server = createServer() as unknown as { server: { _requestHandlers: Map<string, unknown> } };
    const registered = [...server.server._requestHandlers.keys()];
    expect(registered.length).toBeGreaterThan(10);
    const unmapped = registered.filter((m) => m !== "tools/call" && !(m in METHOD_SCOPES));
    expect(unmapped, "methods the server answers but the scope map doesn't know").toEqual([]);
  });

  it("5. any setting other than exactly 'report' means enforce", () => {
    expect(scopeMode("report")).toBe("report");
    for (const s of ["enforce", "Report", "off", "", undefined, null]) expect(scopeMode(s)).toBe("enforce");
  });
});

describe("the gate (offline)", () => {
  it("6. enforce: a missing scope throws Better Auth's insufficient_scope error naming exactly the missing scope", async () => {
    const err = await checkScopes(post(call("create_order")), [SCOPE_READ], "enforce", {}).catch((e) => e);
    expect(isInsufficientScopeError(err)).toBe(true);
    expect(JSON.stringify(err)).toContain(SCOPE_WRITE);
    const adminErr = await checkScopes(post(call("remove_member")), [SCOPE_READ, SCOPE_WRITE], "enforce", {}).catch((e) => e);
    expect(isInsufficientScopeError(adminErr)).toBe(true);
    expect(JSON.stringify(adminErr)).toContain(SCOPE_ADMIN);
    expect(JSON.stringify(adminErr)).not.toContain(SCOPE_WRITE);
    expect(await checkScopes(post(call("remove_member")), ALL, "enforce", {})).toBeUndefined();
  });

  it("7. enforce: an unmapped method or tool is refused with 403; report: it's logged as scope_missing and runs", async () => {
    const refused = await checkScopes(post(call("delete_all_orders")), ALL, "enforce", {});
    expect(refused?.status).toBe(403);
    expect(((await refused!.json()) as { error: { code: number } }).error.code).toBe(-32003);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(await checkScopes(post({ jsonrpc: "2.0", id: 1, method: "admin/dropEverything" }), [], "report", { orgId: "o" })).toBeUndefined();
      expect(await checkScopes(post(call("create_order")), [SCOPE_READ], "report", { orgId: "o" })).toBeUndefined();
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes('"scope_missing"') && l.includes('"reason":"unmapped"'))).toBe(true);
      expect(lines.some((l) => l.includes('"scope_missing"') && l.includes(SCOPE_WRITE) && l.includes('"mode":"report"'))).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it("8. an oversized body is refused with 413 before it's parsed, whether or not it declares its length", async () => {
    const big = "x".repeat(MAX_MCP_BODY_BYTES + 1);
    const declared = await checkScopes(post(big, { "content-length": String(big.length) }), ALL, "enforce", {});
    expect(declared?.status).toBe(413);
    // A body that doesn't declare its length (a stream) is counted as it's read.
    const stream = new Request("http://localhost/mcp", {
      method: "POST",
      body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } }),
      // @ts-expect-error duplex is needed for a streamed request body
      duplex: "half",
    });
    expect((await checkScopes(stream, ALL, "enforce", {}))?.status).toBe(413);
    // Exactly at the limit is still accepted (and is just not JSON here).
    expect(await checkScopes(post("y".repeat(MAX_MCP_BODY_BYTES)), ALL, "enforce", {})).toBeUndefined();
  });

  it("9. the MCP SDK's requireScopes does fire behind createMcpHandler, but its challenge has no resource_metadata (why our gate is used)", async () => {
    const probe = async (guarded: boolean) => {
      let ran = false;
      const handler = createMcpHandler(() => {
        const s = new McpServer({ name: "probe", version: "0.0.0" });
        s.registerTool("guarded", { inputSchema: z.object({}), ...(guarded ? { scopeChallenge: requireScopes("needs:this") } : {}) }, async () => {
          ran = true;
          return { content: [{ type: "text" as const, text: "ran" }] };
        });
        return s;
      });
      const res = await (handler.fetch as (r: Request, o: unknown) => Promise<Response>)(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "guarded" },
          body: JSON.stringify({
            jsonrpc: "2.0", id: 1, method: "tools/call",
            params: { name: "guarded", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "0" }, "io.modelcontextprotocol/clientCapabilities": {} } },
          }),
        }),
        { authInfo: { token: "t", clientId: "c", scopes: [] } },
      );
      await res.text();
      return { ran, status: res.status, www: res.headers.get("www-authenticate") ?? "" };
    };
    const guarded = await probe(true);
    expect(guarded).toMatchObject({ ran: false, status: 403 });
    expect(guarded.www).toMatch(/error="insufficient_scope"/);
    expect(guarded.www).not.toMatch(/resource_metadata=/);
    expect(await probe(false)).toMatchObject({ ran: true, status: 200 });
  });
});

// A second person in an existing company, as a plain member (as in isolation.test.ts and tenant.test.ts).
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

describe.skipIf(!/^postgres(ql)?:\/\//.test(env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ?? ""))("the gate through /mcp (live, enforce mode in tests)", { timeout: 60_000, retry: LIVE_RETRY }, () => {
  const PASSWORD = "correct-horse-battery";
  let admin: Connected;
  const reconnect = async (c: Connected, scope: string) => ({ ...c, ...(await connect(c.email, PASSWORD, undefined, scope)) });

  it("10. a read-only token: reads work, a write gets 403 insufficient_scope naming stockroom:write and our metadata", async () => {
    admin = await signUpAndConnect("Scope Admin");
    const readOnly = await reconnect(admin, "openid stockroom:read");
    const read = await asUser(readOnly.accessToken, () => callTool("whoami"));
    expect(read.isError, JSON.stringify(read)).toBeFalsy();
    const res = await exports.default!.fetch(post(call("clear_draft"), {
      host: "localhost", authorization: `Bearer ${readOnly.accessToken}`, accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "clear_draft",
    }));
    await res.text();
    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/error="insufficient_scope"/);
    expect(challenge).toMatch(/scope="stockroom:write"/);
    expect(challenge).toMatch(/resource_metadata="[^"]*oauth-protected-resource/);
  });

  it("11. an admin without stockroom:admin is refused an admin tool by the scope; with it, the tool runs", async () => {
    const noAdmin = await reconnect(admin, "openid stockroom:read stockroom:write");
    const refused = await asUser(noAdmin.accessToken, () => modernRaw(3, "tools/call", { name: "update_company_settings", arguments: { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1 } }));
    expect(refused.status).toBe(403);
    const ok = await asUser(admin.accessToken, () => callConfirmed("update_company_settings", { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 1 }));
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
  });

  it("12. both guards: a MEMBER whose token has stockroom:admin is still refused by the role check in the database", async () => {
    const member = await joinAsMember(admin, "Scoped Member");
    const result = await asUser(member.accessToken, () => callConfirmed("update_company_settings", { currency: "USD" }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/^Not allowed \(403\)/);
  });
});
