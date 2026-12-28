// Risk R4: /mcp accepts only tokens made for THIS server,
// and never passes a user's token on to anyone.
//
// The wrong tokens are made from a REAL access token's claims, re-signed with
// the server's own key (Better Auth's signJWT keeps a payload's iss, aud and
// exp). A control token, re-signed with nothing changed, must be accepted: so
// each refusal is caused by the one field that differs, not by the re-signing.
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignJWT, decodeJwt, generateKeyPair } from "jose";
import { asUser, callTool } from "./mcp-client";
import { type Connected, signUpAndConnect } from "./oauth";
import { auth } from "../src/auth";

/** A raw POST to /mcp with this bearer token; returns status and WWW-Authenticate. */
async function hit(token: string) {
  const res = await exports.default!.fetch(new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost", authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "get_started",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "get_started", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "0" }, "io.modelcontextprotocol/clientCapabilities": {} } },
    }),
  }));
  await res.text();
  return { status: res.status, www: res.headers.get("www-authenticate") ?? "" };
}

const resign = async (payload: Record<string, unknown>) =>
  (await auth.api.signJWT({ body: { payload } })).token;

describe("token checks at /mcp", { timeout: 60_000 }, () => {
  let me: Connected;
  let claims: Record<string, unknown>;
  const expectRefused = (r: { status: number; www: string }, what: string) => {
    expect(r.status, what).toBe(401);
    expect(r.www, what).toMatch(/^Bearer /);
    expect(r.www, what).toMatch(/resource_metadata="[^"]*oauth-protected-resource/);
  };

  it("1. control: the real token, and the same claims re-signed with our key, are both accepted", async () => {
    me = await signUpAndConnect("Token Checks");
    claims = decodeJwt(me.accessToken) as Record<string, unknown>;
    expect((await hit(me.accessToken)).status).toBe(200);
    expect((await hit(await resign(claims))).status).toBe(200);
  });

  it("2. a token for another audience (another server) is refused with 401", async () => {
    expectRefused(await hit(await resign({ ...claims, aud: "https://other-server.example/mcp" })), "other audience");
  });

  it("3. a token from another issuer is refused with 401", async () => {
    expectRefused(await hit(await resign({ ...claims, iss: "https://evil-issuer.example/api/auth" })), "other issuer");
  });

  it("4. an expired token is refused with 401", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expectRefused(await hit(await resign({ ...claims, iat: past - 3600, exp: past })), "expired");
  });

  it("5. a tampered token (its payload changed, signature kept) is refused with 401", async () => {
    const [h, p, s] = me.accessToken.split(".");
    const body = JSON.parse(atob(p!.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
    const forged = btoa(JSON.stringify({ ...body, sub: "someone-else" })).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    expectRefused(await hit(`${h}.${forged}.${s}`), "tampered");
  });

  it("6. a token with the right claims but signed by a different key is refused with 401", async () => {
    const { privateKey } = await generateKeyPair("ES256");
    const header = JSON.parse(atob(me.accessToken.split(".")[0]!.replaceAll("-", "+").replaceAll("_", "/"))) as { kid?: string };
    const other = await new SignJWT(claims).setProtectedHeader({ alg: "ES256", kid: header.kid ?? "k" }).sign(privateKey);
    expectRefused(await hit(other), "other key");
  });

  it("7. no token, and a token that isn't a JWT, are refused with 401", async () => {
    const none = await exports.default!.fetch(new Request("http://localhost/mcp", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: "{}" }));
    await none.text();
    expect(none.status).toBe(401);
    expectRefused(await hit("not-a-jwt"), "garbage");
  });
});

describe("no token passthrough", { timeout: 60_000 }, () => {
  afterEach(() => vi.restoreAllMocks());

  it("8. serving tool calls sends no request anywhere, so the user's token can't leave this server", async () => {
    const me = await signUpAndConnect("No Passthrough");
    const outbound: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      outbound.push(new Request(input).url);
      return new Response(null, { status: 599 });
    });
    for (const tool of ["get_started", "list_company_members"]) {
      expect((await asUser(me.accessToken, () => callTool(tool))).isError, tool).toBeFalsy();
    }
    expect(outbound).toEqual([]);
  });
});

describe("no token passthrough (static)", () => {
  it("9. only src/index.ts reads the Authorization header, and no file reads the token back out of authInfo", () => {
    // Vite's import.meta.glob (the test build runs through Vite). It must be
    // written out in full for Vite to replace it, and the tsconfig doesn't
    // include Vite's client types, hence the one expected type error.
    // @ts-expect-error import.meta.glob is provided by Vite at build time
    const files = import.meta.glob("../src/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(10);
    const readsHeader = Object.entries(files).filter(([, src]) => /headers\.get\(\s*["']authorization["']\s*\)/i.test(src)).map(([f]) => f);
    expect(readsHeader).toEqual(["../src/index.ts"]);
    const readsToken = Object.entries(files).filter(([, src]) => /authInfo\??\.token\b/.test(src)).map(([f]) => f);
    expect(readsToken).toEqual([]);
  });
});
