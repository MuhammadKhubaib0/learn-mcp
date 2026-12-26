// Step 16, prompt 3 (risk R6): where an authorization code may be sent.
// A redirect URI must be one the client registered AND on our allowlist (the
// Claude and ChatGPT callbacks, or loopback); anything else never gets a code.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CLAUDE_CALLBACK, RESOURCE, pkce, postJson } from "./oauth";
import { consentPage } from "../src/pages";

const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";

async function register(redirect: string, applicationType?: "native") {
  const res = await postJson("/api/auth/oauth2/register", {
    client_name: "Redirect Test", redirect_uris: [redirect], token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    // A local tool says it's a native app (RFC 8252); a "web" client (the
    // default) may not register a plain-http loopback callback at all.
    ...(applicationType ? { application_type: applicationType } : {}),
  });
  const text = await res.text();
  return { status: res.status, client_id: (res.status < 300 ? (JSON.parse(text) as { client_id: string }).client_id : "") };
}

/** Starts an authorization; returns the status and where it sends the browser (if anywhere). */
async function authorize(client_id: string, redirect_uri: string) {
  const { challenge } = await pkce();
  const res = await exports.default!.fetch(new Request(`http://localhost:8787/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code", client_id, redirect_uri, scope: "openid stockroom:read", state: "s",
    code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
  })}`, { headers: { host: "localhost:8787" }, redirect: "manual" }));
  await res.text();
  return { status: res.status, location: res.headers.get("location") ?? "" };
}

/** True if the browser would be sent to `redirect` (where a code would go). */
const sendsTo = (r: { location: string }, redirect: string) => r.location.startsWith(redirect);

describe("redirect URIs (offline)", () => {
  it("1. control: a client registered with the Claude callback is sent on to sign in, never straight to the callback with a code", async () => {
    const c = await register(CLAUDE_CALLBACK);
    const r = await authorize(c.client_id, CLAUDE_CALLBACK);
    expect(r.status).toBe(302);
    expect(new URL(r.location, "http://localhost:8787").pathname).toBe("/sign-in");
  });

  it("2. a callback that isn't on our allowlist never gets a code, even when the client registered it", async () => {
    const evil = "https://evil.example/callback";
    const c = await register(evil);
    if (c.status >= 300) return; // refused at registration: also fine
    const r = await authorize(c.client_id, evil);
    expect(sendsTo(r, evil)).toBe(false);
    expect(new URL(r.location || "http://x/", "http://localhost:8787").pathname).not.toBe("/sign-in");
  });

  it("3. a callback the client did NOT register is refused, even if it's on our allowlist", async () => {
    const c = await register(CLAUDE_CALLBACK);
    const r = await authorize(c.client_id, CHATGPT_CALLBACK);
    expect(sendsTo(r, CHATGPT_CALLBACK)).toBe(false);
    expect(new URL(r.location || "http://x/", "http://localhost:8787").pathname).not.toBe("/sign-in");
  });

  it("4. a changed callback (exact match only: a path or query added) is refused", async () => {
    const c = await register(CLAUDE_CALLBACK);
    for (const changed of [`${CLAUDE_CALLBACK}/extra`, `${CLAUDE_CALLBACK}?x=1`, CLAUDE_CALLBACK.replace("claude.ai", "claude.ai.evil.example")]) {
      const r = await authorize(c.client_id, changed);
      expect(sendsTo(r, changed), changed).toBe(false);
      expect(new URL(r.location || "http://x/", "http://localhost:8787").pathname, changed).not.toBe("/sign-in");
    }
  });

  it("5. a loopback callback is allowed for a native app (local tools), which is why the consent page warns about it", async () => {
    const loop = "http://127.0.0.1:5555/callback";
    // As a web client it's refused at registration...
    expect((await register(loop)).status).toBe(400);
    // ...as a native app (what a local tool is), it's accepted.
    const c = await register(loop, "native");
    expect(c.status).toBeLessThan(300);
    const r = await authorize(c.client_id, loop);
    expect(new URL(r.location, "http://localhost:8787").pathname).toBe("/sign-in");
    const html = await consentPage().text();
    expect(html).toContain('id="loopback-warning"');
    expect(html).toMatch(/LOOPBACK_HOSTS = \["localhost", "127\.0\.0\.1", "\[::1\]"\]/);
    expect(html).toMatch(/this computer/);
  });
});
