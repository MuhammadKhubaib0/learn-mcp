// Better Auth as the OAuth server for MCP clients, tested the way Claude and
// ChatGPT use it: read discovery, register, send a person through sign-in and
// consent, swap the code for a token, and check what the token says.
//
// Why these tests: if discovery or registration breaks, the client can't even
// start; if the personal company or the company claim is missing, later steps
// can't keep companies apart. Each test proves one of those links.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ORG_CLAIM } from "../src/auth-options";
import {
  BASE, CLAUDE_CALLBACK, ISSUER, RESOURCE, call, cookiesFrom, decodeJwt, pkce, postJson, registerClient,
} from "./oauth";

const unique = () => `${crypto.randomUUID().slice(0, 8)}@example.com`;

describe("discovery", () => {
  it("serves protected-resource metadata for /mcp, pointing at our auth server", async () => {
    const response = await call("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
    });
  });

  it("serves authorization-server metadata with DCR and PKCE, and no CIMD yet", async () => {
    const response = await call("/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: ISSUER,
      registration_endpoint: `${ISSUER}/oauth2/register`,
      code_challenge_methods_supported: ["S256"],
    });
    expect(metadata.grant_types_supported).not.toContain("client_credentials");
    // CIMD is advertised only when the cimd() plugin is installed (see step 04's NOTES.md).
    expect(metadata.client_id_metadata_document_supported).not.toBe(true);
  });
});

describe("client registration (DCR)", () => {
  it("lets an MCP client register itself with Claude's callback URL", async () => {
    const client = await registerClient();
    expect(client.client_id).toBeTruthy();
    expect(client.client_secret).toBeUndefined(); // public client
  });
});

describe("personal company", () => {
  it("gives a new user a personal company, with them as admin, and makes it the session's company", async () => {
    const email = unique();
    const response = await postJson("/api/auth/sign-up/email", { name: "Ayesha", email, password: "correct-horse-1" });
    expect(response.status, await response.clone().text()).toBe(200);

    const row = await env.DB.prepare(
      `select o.id, o.name, m.role from user u
         join member m on m.userId = u.id
         join organization o on o.id = m.organizationId
       where u.email = ?`,
    ).bind(email).first<{ id: string; name: string; role: string }>();
    expect(row).toMatchObject({ name: "Ayesha's company", role: "admin" });

    const session = await call("/api/auth/get-session", { headers: { cookie: cookiesFrom(response) } });
    expect(await session.json()).toMatchObject({ session: { activeOrganizationId: row!.id } });
  });

  it("reuses that company on later sign-ins instead of making another", async () => {
    const email = unique();
    await postJson("/api/auth/sign-up/email", { name: "Omar", email, password: "correct-horse-4" });
    await postJson("/api/auth/sign-in/email", { email, password: "correct-horse-4" });
    await postJson("/api/auth/sign-in/email", { email, password: "correct-horse-4" });

    const { companies } = (await env.DB.prepare(
      "select count(*) as companies from member m join user u on u.id = m.userId where u.email = ?",
    ).bind(email).first<{ companies: number }>())!;
    expect(companies).toBe(1);
  });
});

describe("the full OAuth flow", () => {
  it("signs a person in, asks consent, and issues a token for /mcp that names their company", async () => {
    // A person who already has an account.
    const email = unique();
    await postJson("/api/auth/sign-up/email", { name: "Bilal", email, password: "correct-horse-2" });
    const orgId = (await env.DB.prepare(
      "select m.organizationId as id from member m join user u on u.id = m.userId where u.email = ?",
    ).bind(email).first<{ id: string }>())!.id;

    // 1. The client registers and starts the flow, as Claude does.
    const { client_id } = await registerClient();
    const { verifier, challenge } = await pkce();
    const authorize = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: CLAUDE_CALLBACK,
      scope: "openid offline_access",
      state: "xyz",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    });
    const start = await call(`/api/auth/oauth2/authorize?${authorize}`);
    expect(start.status).toBe(302);
    const toSignIn = new URL(start.headers.get("location")!, BASE);
    expect(toSignIn.pathname).toBe("/sign-in");
    expect(toSignIn.searchParams.get("sig")).toBeTruthy(); // the signed request

    // 2. The sign-in page posts the person's details plus the signed request.
    const signIn = await postJson("/api/auth/sign-in/email", {
      email, password: "correct-horse-2", oauth_query: toSignIn.search.slice(1),
    });
    expect(signIn.status, await signIn.clone().text()).toBe(200);
    const cookie = cookiesFrom(signIn);
    const toConsent = new URL(((await signIn.json()) as { url: string }).url, BASE);
    expect(toConsent.pathname).toBe("/consent");

    // 3. The consent page: the person clicks Allow.
    const consent = await postJson("/api/auth/oauth2/consent", {
      accept: true, oauth_query: toConsent.search.slice(1),
    }, cookie);
    expect(consent.status, await consent.clone().text()).toBe(200);
    const back = new URL(((await consent.json()) as { url: string }).url);
    expect(`${back.origin}${back.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(back.searchParams.get("state")).toBe("xyz");
    const code = back.searchParams.get("code")!;

    // 4. The client swaps the code for tokens, proving it holds the PKCE verifier.
    const tokenResponse = await call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK,
        client_id, code_verifier: verifier, resource: RESOURCE,
      }),
    });
    const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token?: string };
    expect(tokenResponse.status, JSON.stringify(tokens)).toBe(200);
    expect(tokens.refresh_token).toBeTruthy(); // offline_access

    // 5. The access token is a JWT for /mcp, from us, naming the person's company.
    const claims = decodeJwt(tokens.access_token);
    expect(claims).toMatchObject({ iss: ISSUER, [ORG_CLAIM]: orgId });
    expect([claims.aud].flat()).toContain(RESOURCE);
  });

  it("returns the person to the client with access_denied when they click Deny", async () => {
    const email = unique();
    await postJson("/api/auth/sign-up/email", { name: "Sana", email, password: "correct-horse-3" });
    const { client_id } = await registerClient();
    const { challenge } = await pkce();
    const start = await call(`/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code", client_id, redirect_uri: CLAUDE_CALLBACK, scope: "openid",
      state: "s1", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
    })}`);
    const toSignIn = new URL(start.headers.get("location")!, BASE);
    const signIn = await postJson("/api/auth/sign-in/email", {
      email, password: "correct-horse-3", oauth_query: toSignIn.search.slice(1),
    });
    const toConsent = new URL(((await signIn.json()) as { url: string }).url, BASE);
    const consent = await postJson("/api/auth/oauth2/consent", {
      accept: false, oauth_query: toConsent.search.slice(1),
    }, cookiesFrom(signIn));
    const back = new URL(((await consent.json()) as { url: string }).url);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
  });
});

describe("pages", () => {
  it("serves the sign-in and consent pages, never cached and never framed", async () => {
    for (const path of ["/sign-in", "/consent"]) {
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
  });
});
