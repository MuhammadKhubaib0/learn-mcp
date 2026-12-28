// /mcp behind a token, and the identity tools receive.
//
// Why these tests: the 401 and its WWW-Authenticate header are how Claude and
// ChatGPT find our sign-in, so their exact shape matters. A token must be ours
// AND minted for /mcp. And because the role is read fresh on every request, a
// demotion or removal must take effect on the very next call, even while the
// person's token is still valid.

import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MODERN_VERSION, asUser, callTool } from "./mcp-client";
import { BASE, signUpAndConnect } from "./oauth";

// A raw tools/list to /mcp with whatever Authorization header a test wants.
function rawMcp(authorization?: string) {
  return exports.default!.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": "tools/list",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/list",
      params: { _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "0.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      } },
    }),
  }));
}

const setRole = (userId: string, orgId: string, role: string) =>
  env.DB.prepare("update member set role = ? where userId = ? and organizationId = ?").bind(role, userId, orgId).run();

describe("/mcp without a valid token", () => {
  it("answers 401 with a WWW-Authenticate header pointing at our discovery document", async () => {
    const response = await rawMcp();
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("rejects a made-up token with 401", async () => {
    expect((await rawMcp("Bearer not-a-real-token")).status).toBe(401);
  });

  it("rejects a token signed by us but minted for something else (wrong audience)", async () => {
    // The ID token from the same sign-in is signed with the same keys, but its
    // audience is the app (ChatGPT, Claude), not /mcp. It must not open /mcp.
    const me = await signUpAndConnect("Zara");
    expect(me.idToken).toBeTruthy();
    expect((await rawMcp(`Bearer ${me.idToken}`)).status).toBe(401);
    expect((await rawMcp(`Bearer ${me.accessToken}`)).status).toBe(200); // the right token still works
  });
});

describe("identity inside tool handlers", () => {
  it("get_started shows the user, the company from the token and the role from the membership table", async () => {
    const me = await signUpAndConnect("Ayesha");
    const result = await asUser(me.accessToken, () => callTool("get_started"));
    expect(result.structuredContent).toMatchObject({
      userId: me.userId, name: "Ayesha", email: me.email,
      orgId: me.orgId, company: "Ayesha's company", role: "manager",
    });
  });

  it("get_started takes no input, so a company or user can't be passed in", async () => {
    const me = await signUpAndConnect();
    const result = await asUser(me.accessToken, () => callTool("get_started", { orgId: "someone-elses-company" }));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Unknown field(s): orgId");
  });

  it("sees a demotion on the very next call, with the same token", async () => {
    const me = await signUpAndConnect("Bilal");
    await setRole(me.userId, me.orgId, "member");
    const result = await asUser(me.accessToken, () => callTool("get_started"));
    expect(result.structuredContent).toMatchObject({ role: "staff" });
  });

  it("refuses with 403 once the user is removed from the company, even with a valid token", async () => {
    const me = await signUpAndConnect("Sana");
    await env.DB.prepare("delete from member where userId = ?").bind(me.userId).run();
    const response = await rawMcp(`Bearer ${me.accessToken}`);
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain("no longer a member of this company");
  });

  it("refuses a role this server doesn't know", async () => {
    const me = await signUpAndConnect();
    await setRole(me.userId, me.orgId, "owner");
    expect((await rawMcp(`Bearer ${me.accessToken}`)).status).toBe(403);
  });
});

describe("other paths", () => {
  it("lets CORS preflights through without a token", async () => {
    const response = await exports.default!.fetch(new Request("http://localhost/mcp", {
      method: "OPTIONS",
      headers: { host: "localhost", origin: "http://localhost:8787", "access-control-request-method": "POST" },
    }));
    expect(response.status).toBeLessThan(300);
  });

  it("answers 404 for unknown paths", async () => {
    expect((await exports.default!.fetch(new Request("http://localhost/nope"))).status).toBe(404);
  });
});
