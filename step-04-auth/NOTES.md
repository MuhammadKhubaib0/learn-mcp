# Step 04 notes

**Live MCP URL:** https://learn-mcp-step-04.khubaibxheikh296.workers.dev/mcp

**Project defence video:** _(add the link here after recording, see SUBMITTING.md section 10)_

## Deployment

Deployed on 2026-12-04 as the Worker `learn-mcp-step-04`, with:
- **D1** `learn-mcp-step-04-auth`, migration `0001_better_auth.sql` applied remotely;
- **KV** `learn-mcp-step-04-notes`;
- **`BETTER_AUTH_URL`** set to the workers.dev origin;
- **secret `BETTER_AUTH_SECRET`**: a new random value, different from the local one. It was generated in PowerShell and piped straight into `wrangler secret put`, so it was never shown or saved.

A live smoke test passed, with no users or clients created:
- `/.well-known/oauth-protected-resource/mcp` names the resource and the auth server.
- The authorization-server metadata lists:
  - authorize, token, registration and JWKS endpoints;
  - grant types `authorization_code` and `refresh_token` only;
  - PKCE `S256`;
  - no CIMD.
- `POST /mcp` with no token returns `401` with `WWW-Authenticate: Bearer resource_metadata="…"`, and a fake token also returns `401`.
- `/sign-in` and `/consent` load, and the JWKS has a signing key.

**Redeployed on 2026-12-05 with the security fixes** (version `d11404ad`). The live smoke test passed, again creating no users or clients:
- Discovery is unchanged, and `/mcp` without a token returns `401`.
- `/api/auth/token` now returns `404`.
- The consent page sends `Referrer-Policy: no-referrer` and names the destination.
- Using the clients Claude and ChatGPT had already registered, authorize with each one's real callback still goes to `/sign-in`, and the same client with an unknown callback goes to Better Auth's error page with `invalid_redirect`.

**Two deployment findings.**
1. **The first deploy failed on startup with "ZodLazy is not a constructor"**, though all tests passed.
   - Tests are bundled by Vite and the deploy by esbuild.
   - Better Auth's OAuth provider loads one of its own files with a dynamic `import()`, so esbuild wraps Zod to start it lazily.
   - The MCP SDK imports Zod as `zod/v4`, a second path to the same code, which esbuild didn't start in time.
   - The fix is one Wrangler alias, `"zod/v4": "zod"`, which gives Zod a single path. In Zod 4 both paths are the same API.
   - Lesson: run `wrangler dev` before deploying, since it uses the deploy bundler.
2. **"could not seed `resources` at startup" in the logs is expected.** Better Auth tries to write the `/mcp` resource to D1 while the Worker starts, which Workers forbids (no I/O at module load). It retries on first use, once per Worker copy. This is Better Auth issue #11725, with a fix planned for 1.8.

To rotate the production secret later (it signs everyone out), run this from this folder:

```powershell
$bytes = [byte[]]::new(32); [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [Convert]::ToBase64String($bytes) | npx.cmd wrangler secret put BETTER_AUTH_SECRET; Remove-Variable bytes
```

The notes server from step 03, now with Better Auth as its OAuth server: Claude and ChatGPT register, send the person through sign-in and consent, and get an access token for `/mcp`. Auth data lives in the D1 database `learn-mcp-step-04-auth`. Notes stay in their own KV namespace, `learn-mcp-step-04-notes`.

## Testing in Claude and ChatGPT

Tested on 2026-12-04 and 2026-12-05 with one account.

| | Sign-in and consent | Tools |
|---|---|---|
| Claude (claude.ai) | ✅ Registered itself (DCR), showed our sign-in page, then "Allow Claude?" | ✅ `whoami` showed me as admin of my personal company. `create_note` saved the Karachi Foods note. `list_notes` and `list_company_members` worked |
| ChatGPT | ⚠️ The first attempts failed after **Allow** with "Missing OAuth callback data". ✅ A later retry connected | ✅ Listed the Karachi Foods note created from Claude: same user, same company |

**What happened with ChatGPT.**
- **The registrations were never the problem.** The first two attempts each registered a new client (DCR). Both rows in D1's `oauthClient` were correct: a public client (`none`, no secret), redirect URI `https://chatgpt.com/connector_platform_oauth_redirect`, and grants `authorization_code` and `refresh_token`. Claude registered as a confidential client (`client_secret_post`).
- **What the tail showed on the successful retry** (`wrangler tail`, values redacted):
  1. ChatGPT asked to authorize with scopes `openid email offline_access profile`, PKCE `S256`, a `state`, and `resource` = our `/mcp` URL.
  2. `/api/auth/oauth2/authorize` answered with an immediate `302` back to ChatGPT, with no sign-in or consent page. The browser still had a session, and consent was already saved for this app and company from the failed attempt.
  3. Seconds later, ChatGPT's server swapped the code at `/oauth2/token` (`200`), read `/oauth2/userinfo` (`200`) and called `/mcp` (`200`).
  4. A disconnect and reconnect showed `/oauth2/revoke` (`200`), then the same flow again.
  5. No errors or exceptions were logged.
- **What the redirect carries.** Better Auth sends `code`, `state` and `iss` (RFC 9207, advertised as `authorization_response_iss_parameter_supported: true`).
- **Was the first failure a one-off?** Probably on ChatGPT's side, but it isn't proven:
  - the tail wasn't running during the failures;
  - the successful retry skipped our sign-in and consent pages, so it didn't repeat the failing path (consent page → **Allow** → our script sends the browser to ChatGPT);
  - Claude takes that same path and connected fine.
  - To be sure: connect ChatGPT with a **new** account (sign-in and consent run again) while `wrangler tail` is running.

Screenshots in this folder (emails covered):

| File | What it shows |
|---|---|
| `claude-consent.png` | Our consent page: "Allow Claude?" |
| `claude-whoami.png` | `whoami` in Claude: user, personal company, admin |
| `claude-create.png` | Claude saving the Karachi Foods note with `create_note` |
| `claude.png` | Claude listing my notes and the company's members |
| `chatgpt-consent.png` | Our consent page: "Allow ChatGPT?" |
| `chatgpt.png` | ChatGPT listing the Karachi Foods note created from Claude |

## How the auth is set up

| Piece | Choice | Why |
|---|---|---|
| OAuth server | Better Auth's `mcp()` plugin (`@better-auth/mcp`) | It is Better Auth's OAuth 2.1 provider configured for MCP: it binds tokens to `/mcp` and serves the protected-resource metadata. It replaces `oauthProvider()`, so the two are never registered together |
| Sign-in | Email and password | No third-party account or email service needed for testing. SSO can come later |
| Database | Cloudflare D1, `env.DB` passed straight to Better Auth | Auth data only: users, sessions, signing keys, registered apps, companies, members |
| Tokens | JWTs (the `jwt()` plugin), audience = this server's `/mcp` URL, PKCE (S256) required | `/mcp` can check a token with a public key, and a token minted for another server is rejected (RFC 8707) |
| Grant types | `authorization_code` and `refresh_token` only | A self-registered app never gets a token without a person signing in |
| Refresh tokens | Strict rotation (`refreshTokenReuseInterval: 0`) | A used refresh token never works again |
| Companies | `organization({ creatorRole: "admin" })` | Every user belongs to a company. On their first sign-in they get "`<name>`'s company" and are its admin. Only two roles are used: `admin` and `member` |
| Company in the token | `postLogin.consentReferenceId` = the session's active company, copied into the claim `https://stockroom.example/org_id` by `customAccessTokenClaims` | The company comes from the signed token, never from a tool argument. The role is not in the token: prompt 5 looks it up on every request |

Discovery, as a client sees it after a 401:
- `/.well-known/oauth-protected-resource/mcp` names the resource (`…/mcp`) and its authorization server (`…/api/auth`).
- `/.well-known/oauth-authorization-server/api/auth` lists the endpoints: authorize, token, registration, JWKS.

Every link is tested in `test/auth.test.ts`: discovery, registration, the personal company, and the full flow from authorize through sign-in, consent and the code exchange, ending in a token that names the person's company.

## /mcp behind a token

- **No token, or a bad one → `401`.** The header is `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, the signpost Claude and ChatGPT follow to find our sign-in. Better Auth's `requireMcpAuth` checks the token's signature, issuer, expiry and **audience**: a JWT signed with our own keys but minted for something else (a session JWT from `/api/auth/token`) is still refused.
- **Who is calling.** `src/identity.ts` builds `{ userId, orgId, role, clientId }`:
  - the user is the token's `sub`;
  - the company is the `org_id` claim written when the person connected;
  - the **role is read from D1's `member` table on every request**, never from the token.
- **How tools get it.** The identity travels as the MCP SDK's per-request `authInfo`, and every tool reads it with `identityOf(ctx)`. No tool takes a user or company ID as input.
- **Removed or demoted.** Removed from the company means `403` on the next call, even with an unexpired token. Demoted means the new role on the next call. A role the server doesn't know (anything but `admin` and `member`) also gets `403`.
- **`whoami`.** A read-only tool that shows the name, email, company and current role. It's useful for checking which account a client connected with.

## Per-user notes and the admin-only tool

- **Keys.** Every note key is `org:<orgId>:user:<userId>:note:<noteId>`, built in one place (`notesPrefix` in `src/notes.ts`):
  - the company comes first, then the owner;
  - `list()` uses that prefix, so a listing can't reach past one person's notes in one company;
  - an ID containing `:` is refused, so a crafted ID can't fake another prefix.
- **The owner always comes from the token.** Every notes function takes the owner from `identityOf(ctx)`, never from input. A note ID that belongs to someone else is simply "not found" under the caller's own prefix, for `get_note`, `delete_note` and `resources/read` alike.
- **Private caching.** Note resources (`resources/list` and `resources/read`) return `cacheScope: "private"` and `ttlMs: 0`, so no shared cache hands one person's notes to another.
- **`list_company_members`** is visible to everyone but runs only for admins:
  - it checks the role read from D1 for that very request;
  - a member gets `isError` with "Not allowed (403): only company admins can list the company's members…", and nothing is listed;
  - an admin gets name, email, role and join date, up to 100, for their own company only. No tool input can name another company.
- **Tests** (`test/isolation.test.ts`):
  - another user, both in **another company** and in **the same company**, tries the owner's note through `list_notes`, `get_note`, `delete_note`, `resources/list` and `resources/read`. Each one fails, and the owner's note is untouched;
  - a member is refused `list_company_members`, and the error doesn't show the admin's email;
  - an admin sees both people;
  - nobody sees another company's people.
- **Old KV notes.** Notes saved before this change (keys `note:<id>`) are no longer listed. Step 04 has its own fresh namespace, so there are none to move.

## Security review

Reviewed on 2026-12-05: token validation, redirect URIs, secret handling and CORS, plus the dependencies. Each fix has a test in `test/security.test.ts` (or `test/mcp-auth.test.ts`).

**Fixed**

| # | Area | Finding | Fix |
|---|---|---|---|
| 1 | Secrets | **High.** If `BETTER_AUTH_SECRET` were ever missing, Better Auth would fall back to its built-in default secret, which is public in its source. It refuses that default only when it thinks it runs in "production", and on Workers it can't tell | `requireStrongSecret()` in `src/auth.ts` refuses a missing secret, one under 32 characters, or the `.dev.vars.example` placeholder. The Worker then won't start, so a deploy is rejected instead of running unsafely |
| 2 | Redirect URIs | **Medium.** Anyone can register a client (unauthenticated DCR) with any name and any https callback. An attacker could register "Claude" with a callback on their own site and phish a user into clicking **Allow** | `validateRedirectUri` now also requires the callback to be on an allowlist: Claude's and ChatGPT's exact callbacks, plus loopback for local tools such as the MCP Inspector. A look-alike client can still register, but authorize sends it to Better Auth's error page (`invalid_redirect`) and never issues a code |
| 3 | Consent page | **Medium.** The page showed only the app's self-chosen name | It now also says where the browser goes after you choose ("you'll be sent back to **chatgpt.com**"), which a person can actually check |
| 4 | Token surface | **Low.** The jwt() plugin's `/api/auth/token` gave any signed-in browser session a signed JWT. `/mcp` already rejected it (wrong audience), but nothing needs it | Turned off with `disabledPaths: ["/token"]`. The wrong-audience test now uses the ID token from a real sign-in, which `/mcp` must refuse |
| 5 | Pages | **Low.** The sign-in and consent URLs hold the signed OAuth request | `Referrer-Policy: no-referrer` on both pages, alongside `no-store` and no framing |

**Checked and already OK**

- **Token validation.** `/mcp` checks signature, issuer, expiry and audience (`requireMcpAuth`). Tests cover a missing token, a made-up token and a token for another audience. The role is re-read on every request, so a removed user is refused with a still-valid token.
- **OAuth rules.**
  - PKCE `S256` is required: an authorize request without a challenge gets an error, never the sign-in page.
  - A redirect URI the client never registered is refused.
  - Each authorization code works once.
  - Refresh tokens rotate, so a used one fails.
  - Only the `authorization_code` and `refresh_token` grants are allowed.
- **Secrets.**
  - The production secret is random, different from the local one, and was piped into Wrangler without being shown.
  - `.dev.vars` is git-ignored, and tests use a test-only secret.
  - Better Auth stores refresh and access tokens hashed, client secrets hashed, and the JWT private key encrypted with the secret.
  - Error results and logs never include tokens.
- **CORS** (tested live):
  - `/mcp` refuses a browser preflight from a foreign site (`403`). It uses Bearer tokens, not cookies, so `Access-Control-Allow-Origin: *` there doesn't expose anything.
  - Better Auth sends no CORS headers, and refuses a cookie-carrying POST from another origin with `INVALID_ORIGIN`, which also protects against cross-site request forgery.
- **Dependencies.**
  - `npm audit` finds 0 vulnerabilities, both overall and in the deployed dependencies only (`--omit=dev`).
  - With `legacy-peer-deps`, npm no longer warns about missing peers, so I checked `npm ls --all`: the only unmet peers are optional (other platforms' binaries, integrations we don't use). Every peer we need is pinned in `package.json`.

**Accepted for now, with a plan**

- **Access tokens can't be revoked early.** They are JWTs valid for 1 hour. Disconnecting revokes the refresh token, and removal from the company takes effect on the next call (role re-check), but a stolen access token works until it expires.
- **No rate limit** on sign-in or client registration yet. Better Auth's built-in limiter keeps counts in one Worker copy's memory, which is weak across copies. Planned for step 11 (rate limits in Durable Objects).
- **No email verification.** Anyone can sign up with any email address, but that only creates their own empty personal company. It must be turned on before invitations exist, so an invite can't be claimed by an unverified account.
- **The token endpoint has no CORS**, so a purely browser-based MCP client can't finish the flow. Claude and ChatGPT exchange codes from their servers, so they aren't affected.

## Client registration: CIMD and DCR

**What the spec says.** The 2026-07-28 spec prefers **Client ID Metadata Documents (CIMD)**: the client's ID is an HTTPS URL to a JSON file describing it, which the server fetches. **Dynamic Client Registration (DCR)** is deprecated in this version, but still allowed for clients that need it.

**What Better Auth offers.** Better Auth supports CIMD through a separate plugin, `@better-auth/cimd`, used with `metadataProfile: "mcp-2026-07-28"`. Turning it on would advertise `client_id_metadata_document_supported: true` in the discovery document.

**Why this step uses DCR instead.**
- To read a client's metadata document, the server must fetch a URL the client chose. That is a classic opening for server-side request forgery (SSRF): pointing the server at internal addresses.
- So the CIMD plugin requires a fetch "transport" that:
  - resolves the hostname once and rejects private and special-use addresses;
  - connects to exactly that address while still checking TLS for the original name;
  - refuses redirects.
- Better Auth ships such a transport only for Node.js. On Workers, plain `fetch()` can't pin the address it connects to, and the docs warn that "check DNS, then fetch" is open to DNS rebinding.
- Writing that transport ourselves is security-critical code. So this step turns on only the fallback the spec allows: DCR (`allowDynamicClientRegistration` and `allowUnauthenticatedClientRegistration`).
- A registration on its own grants nothing. A token still needs a person to sign in and click **Allow**.

**Which one Claude and ChatGPT use here.**
- A client picks registration in this order: a pre-registered client ID, then CIMD **if the server advertises it**, then DCR **if the server has a registration endpoint**.
- Our server doesn't advertise CIMD, so **both Claude and ChatGPT use DCR** with this server. Claude's documentation lists both `oauth_dcr` and `oauth_cimd`, and its callback is `https://claude.ai/api/mcp/auth_callback`.
- To confirm after deploying, check D1's `oauthClient` table:
  - each client that registered appears there with a random `clientId` and its own `name` and `redirectUris`;
  - a CIMD client would instead have an HTTPS URL as its `clientId`.

**Moving to CIMD later.** Add `cimd()` with a Workers-safe transport (or a pre-vetted list of client metadata URLs) once Better Auth or Cloudflare provides one, and keep DCR on for older clients.

## Before you start

Run every command from this folder (`step-04-auth`). On this machine, use `npm.cmd` and `npx.cmd` instead of `npm` and `npx`, and the npm cache `D:\npm-cache`.

```powershell
npm.cmd install --cache D:\npm-cache
npm.cmd run db:migrate:local
npm.cmd run typecheck
npm.cmd test
```

- **Local settings.** `wrangler dev` needs a `.dev.vars` file with `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`. Copy `.dev.vars.example` and put a fresh random secret in it.
- **`.npmrc`.** It sets `legacy-peer-deps=true`, because npm 11 fails on Better Auth's optional Prisma peer. The peers we really need are listed in `package.json`.
- **Tests (72).** They run in the Workers runtime with their own throwaway D1 and KV and a test-only secret, never the real ones.
