// Test helpers for the OAuth flow, the way Claude runs it: register, authorize,
// sign in, allow, swap the code for a token. Every /mcp test needs a real token
// now, so this lives in one place.

import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

export const BASE = "http://localhost:8787"; // BETTER_AUTH_URL in vitest.config.ts
export const RESOURCE = `${BASE}/mcp`;
export const ISSUER = `${BASE}/api/auth`;
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

// Same-origin browser requests carry Origin; Better Auth checks it on POSTs.
export const call = (path: string, init: RequestInit = {}) =>
  exports.default!.fetch(new Request(BASE + path, {
    redirect: "manual",
    ...init,
    headers: { origin: BASE, ...(init.headers as Record<string, string>) },
  }));

export const postJson = (path: string, body: unknown, cookie = "") =>
  call(path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });

// "name=value; Path=/; HttpOnly, other=..." -> "name=value; other=..."
export const cookiesFrom = (response: Response) =>
  response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

export const decodeJwt = (jwt: string) =>
  JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;

export const uniqueEmail = () => `${crypto.randomUUID().slice(0, 8)}@example.com`;

export async function pkce() {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

export async function registerClient(name = "Claude") {
  const response = await postJson("/api/auth/oauth2/register", {
    client_name: name,
    redirect_uris: [CLAUDE_CALLBACK],
    token_endpoint_auth_method: "none", // a public client: no secret, PKCE instead
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  const text = await response.text();
  expect(response.status, text).toBeLessThan(300);
  return JSON.parse(text) as { client_id: string; client_secret?: string };
}

export interface Connected {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  clientId: string;
  userId: string;
  orgId: string;
  email: string;
}

// Creates a user (and so their personal company), then connects a fresh
// "Claude" client for them and returns the access token for /mcp.
export async function signUpAndConnect(name = "Test User", password = "correct-horse-battery"): Promise<Connected> {
  const email = uniqueEmail();
  const signUp = await postJson("/api/auth/sign-up/email", { name, email, password });
  expect(signUp.status, await signUp.clone().text()).toBe(200);
  const tokens = await connect(email, password);
  const claims = decodeJwt(tokens.accessToken);
  const member = await env.DB
    .prepare("select m.organizationId as orgId from member m join user u on u.id = m.userId where u.email = ?")
    .bind(email)
    .first<{ orgId: string }>();
  return { ...tokens, userId: String(claims.sub), orgId: member!.orgId, email };
}

// The OAuth flow for an existing user: authorize -> sign in -> (pick a
// company, only for someone in two or more) -> allow -> token. `pick` is the
// company to choose on /select-company; the flow fails if the picker shows and
// no company was given, or if it was expected and didn't show.
// Step 16: what a client asks for once it knows this server's scopes (src/scopes.ts).
export const ALL_SCOPES = "openid offline_access stockroom:read stockroom:write stockroom:admin";

export async function connect(email: string, password: string, pick?: string, scope: string = ALL_SCOPES) {
  const { client_id } = await registerClient();
  const { verifier, challenge } = await pkce();
  const start = await call(`/api/auth/oauth2/authorize?${new URLSearchParams({
    response_type: "code", client_id, redirect_uri: CLAUDE_CALLBACK, scope,
    state: "test", code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
  })}`);
  expect(start.status).toBe(302);
  const toSignIn = new URL(start.headers.get("location")!, BASE);

  const signIn = await postJson("/api/auth/sign-in/email", { email, password, oauth_query: toSignIn.search.slice(1) });
  expect(signIn.status, await signIn.clone().text()).toBe(200);
  const cookie = cookiesFrom(signIn);
  let next = new URL(((await signIn.json()) as { url: string }).url, BASE);

  expect(next.pathname, "the company picker should show only for someone in two or more companies").toBe(pick ? "/select-company" : "/consent");
  if (pick) {
    // What the picker page does: set the session's company, then continue.
    const active = await postJson("/api/auth/organization/set-active", { organizationId: pick }, cookie);
    expect(active.status, await active.clone().text()).toBe(200);
    const cont = await postJson("/api/auth/oauth2/continue", { postLogin: true, oauth_query: next.search.slice(1) }, cookie);
    expect(cont.status, await cont.clone().text()).toBe(200);
    next = new URL(((await cont.json()) as { url: string }).url, BASE);
    expect(next.pathname, "after picking, the flow goes on to consent, never back to the picker").toBe("/consent");
  }

  const consent = await postJson("/api/auth/oauth2/consent", { accept: true, oauth_query: next.search.slice(1) }, cookie);
  expect(consent.status, await consent.clone().text()).toBe(200);
  const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get("code")!;

  const tokenResponse = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK,
      client_id, code_verifier: verifier, resource: RESOURCE,
    }),
  });
  const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token?: string; id_token?: string };
  expect(tokenResponse.status, JSON.stringify(tokens)).toBe(200);
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, idToken: tokens.id_token, clientId: client_id };
}

// One signed-in test user per test file, made on first use, for tests that
// only need "someone" calling /mcp.
let defaultUser: Promise<Connected> | undefined;
export async function defaultConnection(): Promise<Connected> {
  defaultUser ??= signUpAndConnect("Default Tester");
  return freshen(await defaultUser);
}

// Access tokens live one hour (Better Auth's default, 3,600 s). A file that
// signs in once and then runs slowly (retries, a slow database) can outlive
// its token, and every later call is refused with 401 "token expired" before
// it reaches the check the test is about. So, before a token is used, one
// with less than FRESH_FOR_MS left is replaced by a new one for the SAME user
// (the same OAuth flow as connect()). The object is updated in place, so every
// test holding it gets the new token. Tests only: the server is unchanged.
const FRESH_FOR_MS = 15 * 60 * 1000;
export async function freshen(c: Connected, password = "correct-horse-battery"): Promise<Connected> {
  const exp = decodeJwt(c.accessToken).exp;
  if (typeof exp === "number" && exp * 1000 - Date.now() > FRESH_FOR_MS) return c;
  const tokens = await connect(c.email, password);
  Object.assign(c, { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, idToken: tokens.idToken, clientId: tokens.clientId });
  return c;
}
