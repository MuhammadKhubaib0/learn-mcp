// Security rules, as tests: each fix, and each OAuth
// rule we rely on Better Auth for, is checked so a later change can't quietly
// undo it.

import { describe, expect, it } from "vitest";
import { isTrustedRedirectUri } from "../src/auth-options";
import { requireStrongSecret } from "../src/auth";
import {
  BASE, CLAUDE_CALLBACK, RESOURCE, call, connect, cookiesFrom, pkce, postJson, signUpAndConnect, uniqueEmail,
} from "./oauth";

const authorizeUrl = (params: Record<string, string>) => `/api/auth/oauth2/authorize?${new URLSearchParams(params)}`;

describe("redirect URIs", () => {
  it("trusts only Claude's and ChatGPT's exact callbacks, plus loopback for local tools", () => {
    expect(isTrustedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isTrustedRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(isTrustedRedirectUri("http://localhost:6274/oauth/callback")).toBe(true); // MCP Inspector
    expect(isTrustedRedirectUri("http://127.0.0.1:33418/callback")).toBe(true);
    for (const bad of [
      "https://evil.example/callback",
      "https://claude.ai.evil.example/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback/../../steal",
      "https://chatgpt.com/other_path",
      "http://claude.ai/api/mcp/auth_callback",
      "http://localhost:6274/cb#fragment",
      "javascript:alert(1)",
      "not a url",
    ]) expect(isTrustedRedirectUri(bad), bad).toBe(false);
  });

  it("never sends a code to a callback outside the allowlist, even one the client registered", async () => {
    // Anyone can register (DCR), so an attacker can register a look-alike "Claude"
    // with their own callback. Registering works; using it must not.
    const register = await postJson("/api/auth/oauth2/register", {
      client_name: "Claude", redirect_uris: ["https://evil.example/callback"],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
    });
    expect(register.status).toBeLessThan(300);
    const { client_id } = (await register.json()) as { client_id: string };
    const { challenge } = await pkce();
    const response = await call(authorizeUrl({
      response_type: "code", client_id, redirect_uri: "https://evil.example/callback", scope: "openid",
      state: "s", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
    }));
    // Better Auth shows its own error page instead of going to the callback.
    const location = new URL(response.headers.get("location") ?? "about:blank", BASE);
    expect(location.origin).toBe(BASE);
    expect(location.pathname).toBe("/api/auth/error");
    expect(location.searchParams.get("error")).toBe("invalid_redirect");
    expect(response.headers.get("location") ?? "").not.toContain("evil.example");
    expect(response.status).not.toBe(200);
  });

  it("rejects a redirect URI the client never registered", async () => {
    const { client_id } = (await (await postJson("/api/auth/oauth2/register", {
      client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
    })).json()) as { client_id: string };
    const { challenge } = await pkce();
    const response = await call(authorizeUrl({
      response_type: "code", client_id, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      scope: "openid", state: "s", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
    }));
    expect(response.headers.get("location") ?? "").not.toContain("chatgpt.com");
  });
});

describe("authorization codes and refresh tokens", () => {
  it("requires PKCE: an authorize request without a code challenge gets no sign-in page", async () => {
    const { client_id } = (await (await postJson("/api/auth/oauth2/register", {
      client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
    })).json()) as { client_id: string };
    const response = await call(authorizeUrl({
      response_type: "code", client_id, redirect_uri: CLAUDE_CALLBACK, scope: "openid", state: "s", resource: RESOURCE,
    }));
    const location = response.headers.get("location") ?? "";
    expect(location).not.toContain("/sign-in");
    expect(location).toContain("error=");
  });

  it("accepts each authorization code only once", async () => {
    const email = uniqueEmail();
    await postJson("/api/auth/sign-up/email", { name: "Once", email, password: "correct-horse-6" });
    // Run the flow by hand up to the code, so the test can try to use it twice.
    const { client_id } = (await (await postJson("/api/auth/oauth2/register", {
      client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK],
      token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    })).json()) as { client_id: string };
    const { verifier, challenge } = await pkce();
    const start = await call(authorizeUrl({
      response_type: "code", client_id, redirect_uri: CLAUDE_CALLBACK, scope: "openid",
      state: "s", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
    }));
    const toSignIn = new URL(start.headers.get("location")!, BASE);
    const signIn = await postJson("/api/auth/sign-in/email", { email, password: "correct-horse-6", oauth_query: toSignIn.search.slice(1) });
    const toConsent = new URL(((await signIn.json()) as { url: string }).url, BASE);
    const consent = await postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: toConsent.search.slice(1) }, cookiesFrom(signIn));
    const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get("code")!;

    const exchange = () => call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, client_id, code_verifier: verifier, resource: RESOURCE }),
    });
    expect((await exchange()).status).toBe(200);
    expect((await exchange()).status).toBeGreaterThanOrEqual(400);
  });

  it("rotates refresh tokens: a used refresh token never works again", async () => {
    const me = await signUpAndConnect("Rotate");
    const refresh = () => call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: me.refreshToken!, client_id: me.clientId, resource: RESOURCE }),
    });
    expect((await refresh()).status).toBe(200);
    expect((await refresh()).status).toBeGreaterThanOrEqual(400);
  });
});

describe("secrets and extra endpoints", () => {
  it("refuses to start with a missing, short or example secret", () => {
    for (const bad of [undefined, "", "too-short", "replace-me-with-32-plus-random-characters"]) {
      expect(() => requireStrongSecret(bad), String(bad)).toThrow(/BETTER_AUTH_SECRET/);
    }
    expect(requireStrongSecret("x".repeat(32))).toBe("x".repeat(32));
  });

  it("has the session-JWT endpoint turned off", async () => {
    const email = uniqueEmail();
    const signUp = await postJson("/api/auth/sign-up/email", { name: "NoJwt", email, password: "correct-horse-7" });
    const response = await call("/api/auth/token", { headers: { cookie: cookiesFrom(signUp) } });
    expect(response.status).toBe(404);
  });

  it("has the plugin's own invitation and member endpoints turned off: ours are the only way in", async () => {
    const email = uniqueEmail();
    const cookie = cookiesFrom(await postJson("/api/auth/sign-up/email", { name: "NoPlugin", email, password: "correct-horse-9" }));
    for (const path of ["invite-member", "accept-invitation", "remove-member", "update-member-role"]) {
      expect((await postJson(`/api/auth/organization/${path}`, { email, role: "admin", invitationId: "x", memberIdOrEmail: email, memberId: "x" }, cookie)).status, path).toBe(404);
    }
  });

  it("never lets another site post to the auth endpoints with the user's cookies (origin check)", async () => {
    const response = await call("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "whatever-1234" }),
    });
    expect(response.status).toBe(403);
  });

  it("serves the pages with no Referer and the consent page naming the destination", async () => {
    const response = await call("/consent");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.text()).toContain("you'll be sent back to");
  });
});

// Make sure the helper still covers a normal connection after the allowlist.
describe("normal connections still work", () => {
  it("connects Claude's callback end to end", async () => {
    const email = uniqueEmail();
    await postJson("/api/auth/sign-up/email", { name: "Normal", email, password: "correct-horse-8" });
    expect((await connect(email, "correct-horse-8")).accessToken).toBeTruthy();
  });
});
