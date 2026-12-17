# Step 16 notes: Security Hardening for MCP Servers

**Live server:** not deployed yet.

## Setup: step 16 as its own step

I copied step 15 by following "Copying a step" in AGENTS.md, so step 16 deploys as `learn-mcp-step-16` beside the earlier steps and shares none of their resources. Step 15 was already on the Cloudflare CLI (`cf`), so no `cf migrate` was needed.

- **Copied:** 156 files, including `.dev.vars.example` and `.dev.vars.ai` (git-ignored). Not copied: step 15's README, notes, screenshots, `.dev.vars`, `.dev.vars.step-15`, `node_modules`, `.cloudflare`, `widgets/dist` and the generated files.
- **Renamed:** 107 replacements in 37 files, plus the config header. The Worker and server are now `learn-mcp-step-16`. The D1 is `learn-mcp-step-16-auth`. The queues are `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`, and the Workflow is `learn-mcp-step-16-sales-report`. The scripts are now `:step-16` with `.dev.vars.step-16`. History comments and every file in `db/migrations/` are unchanged.
- **`compatibilityDate`:** 2026-12-14, today in UTC.
- **A third Cloudflare account.** Account `b27bd3a5…` has 10 of 10 Hyperdrive configs, so step 16 goes on a new free account, signed in under its own `cf` profile (`--profile step16`). The default sign-in for steps 11 to 15 stays as it is. `cloudflare.config.ts` pins the new `accountId`, so a command run under the wrong profile fails instead of landing on the old account.
- **Every step 15 ID is a placeholder** until step 16's exist: the account ID, the `workers.dev` subdomain in `BETTER_AUTH_URL`, the D1, KV and both Hyperdrive IDs in `cloudflare.config.ts`, the D1 ID in both `auth:migrate` scripts, and the default URL in `scripts/rate-limit-burst.ts`.
- **The search:** none of these values is left anywhere in step 16, including the git-ignored files. I searched for the old account ID, the old subdomain, the D1, KV, Hyperdrive and four queue IDs, the four step-15 Neon endpoints, the live version, both step-15 companies' org IDs and `learn-mcp-step-15`.
- **One thing found:** `.dev.vars.ai` (the Workers AI token for the local embed scripts) points at an account that isn't `b27bd3a5…`, probably the first one. It isn't a step 15 resource.
- **Env files** (git-ignored): `.dev.vars` with a new 43-character `BETTER_AUTH_SECRET` (never printed), and `.dev.vars.step-16` for the graded branches.
- **Checks:** `npm install` and the typecheck pass (every widget under 512 KB). The offline tests (`user-state`, `imports`, `reports`, `tasks`, `events`, `webhooks`) gave 28 passed and 27 live tests skipped.

## Neon (planned)

- **learn-mcp-2 (shared tier):** `step-16` from `step-15`, then `step-16-dev` from `step-16`.
- **learn-mcp-enterprise-2 (new, Singapore, enterprise tier):** learn-mcp-enterprise has no room for two more branches. The new project's `step-16` and `step-16-dev` start empty and are built with migrations 0001–0017 (0001 loads the demo company, 0006 creates `stockroom_app`, 0011 adds pgvector, 0017 the event outbox). The enterprise seeds run after Company B signs in on the deployed step 16. Steps 7 to 15 keep using learn-mcp-enterprise, untouched.

## Cloudflare: the third account, under its own profile

- **New account:** `e1139bddde18b3535808eb87e70ed2db`, with the `workers.dev` subdomain `kmtmf54mvm`. Both are in `cloudflare.config.ts` (`accountId`, and `BETTER_AUTH_URL = https://learn-mcp-step-16.kmtmf54mvm.workers.dev`), and the URL is also in `scripts/rate-limit-burst.ts`.
- **Signing in:** `cf auth login` doesn't take `--profile`; a named profile is made with `cf auth create step16`.
  - The first two device codes expired before they were approved. The third, approved in an incognito window signed in to the new account, worked ("Successfully logged in").
  - **Check:** `cf auth whoami --profile step16` shows only `e1139bdd…`, and the default profile still shows only `b27bd3a5…`, so steps 11 to 15 are untouched.
  - `cf auth activate step16` was **not** run: every step 16 command passes `--profile step16`, and the pinned `accountId` is a second guard.

## Neon endpoints (read-only check)

| Project | Branch | Endpoint | File and key |
| --- | --- | --- | --- |
| learn-mcp-2 | `step-16` (graded) | `ep-nameless-meadow-bikqlr58` | `.dev.vars.step-16`, `MIGRATION_DATABASE_URL` |
| learn-mcp-2 | `step-16-dev` | `ep-quiet-hall-bis6ada9` | `.dev.vars`, `MIGRATION_DATABASE_URL` |
| learn-mcp-enterprise-2 | `step-16` (graded) | `ep-flat-tooth-bisw8pin` | should be `.dev.vars.step-16`, `ENTERPRISE_MIGRATION_DATABASE_URL` (see below) |
| learn-mcp-enterprise-2 | `step-16-dev` | `ep-hidden-wave-bi80znl5` | `.dev.vars`, `ENTERPRISE_MIGRATION_DATABASE_URL` |

- **All four are direct** (no `-pooler`), owner role, in Singapore.
- **learn-mcp-2's two branches** already have migrations 0001–0017 (copied from `step-15`): 566 orders in 4 companies.
- **learn-mcp-enterprise-2 `step-16-dev`** was empty, with no tables.
- **One mix-up, found by the check:** the learn-mcp-enterprise-2 `step-16` string (`ep-flat-tooth`) was pasted on the **`CONNECTOR_DATABASE_URL`** line of `.dev.vars.step-16`, and `ENTERPRISE_MIGRATION_DATABASE_URL` was empty. The connector script writes that line, so the graded branch's migrations and passwords wait until the string is moved.

**learn-mcp-enterprise-2 `step-16-dev`, built from empty:**
- `db:migrate:all` applied 0001–0017; "Every tenant database (2) has every migration".
- Read-only check afterwards: 17 migrations, the demo company with 141 orders and 368 order items, the `stockroom_app` role, and pgvector.
- `stockroom_app` has new passwords on both `step-16-dev` branches, written to `.dev.vars` only, never shown.

**The fix, then the graded branches:**
- Khubaib moved the `ep-flat-tooth` string to `ENTERPRISE_MIGRATION_DATABASE_URL` and left `CONNECTOR_DATABASE_URL` empty. A recheck showed it's the owner role, direct, with 0 tables.
- **learn-mcp-enterprise-2 `step-16`, built from empty:** `db:migrate:all:step-16` applied 0001–0017. The shared graded branch already had all 17; "Every tenant database (2) has every migration". Read-only check afterwards: 17 migrations, the demo company with 141 orders and 368 order items, `stockroom_app`, and pgvector.
- **Connector passwords:** `stockroom_app` has new passwords on both graded branches (`ep-nameless-meadow`, `ep-flat-tooth`), written to `.dev.vars.step-16` only, never shown. Both connector strings are direct, use `stockroom_app`, and have 43-character base64url passwords, so they need no escaping for the Hyperdrive commands.
- **All four step 16 branches** now have every migration and their own connector password.

## Resources on the new account `e1139bdd…` (made with `cf --profile step16`, approved by Khubaib)

`cf auth whoami --profile step16` showed only `e1139bddde18b3535808eb87e70ed2db` just before.

| Resource | Name | ID |
| --- | --- | --- |
| D1 | `learn-mcp-step-16-auth` | `ce7802f2-ebd2-4afa-aacd-7258a53e141e` |
| KV | `learn-mcp-step-16-settings` | `50446635add14d0b820c431163784751` |
| Queue (dead letters) | `learn-mcp-step-16-order-imports-dlq` | `a06341b676e94d8eb1600d65e2d249f7` |
| Queue | `learn-mcp-step-16-order-imports` | `d235b91122b94b2b88cf899ed9f2ae85` |
| Queue (dead letters) | `learn-mcp-step-16-events-dlq` | `30aeb3682ad54976b6cfa18856a416f4` |
| Queue | `learn-mcp-step-16-events` | `5b3c0ad1527141e1a359d9899981f959` |

- **IDs:** the D1 and KV IDs are in `cloudflare.config.ts`, and the D1 ID is in both `auth:migrate` scripts.
- **One catch, fixed:** `deploy`, `auth:migrate:local` and `auth:migrate:remote` called `cf` with no profile, which would have used the default sign-in (account `b27bd3a5…`). They now pass `--profile step16`. `typecheck` (`cf workers types`) reads only the config and must run in CI with no sign-in, so it has no profile.
- **The auth migration** `0001_better_auth.sql` is applied locally, then remotely.

## Hyperdrive and the database tests on `step-16-dev`

| Config | ID | Origin | Caching |
| --- | --- | --- | --- |
| `learn-mcp-step-16` | `fbe33c8a086a46abba77b43e4b2db965` | `ep-nameless-meadow` (learn-mcp-2 `step-16`), `stockroom_app`, `neondb` | off |
| `learn-mcp-step-16-enterprise` | `7a307f900e2346868dda4c66b9bd92e6` | `ep-flat-tooth` (learn-mcp-enterprise-2 `step-16`), `stockroom_app`, `neondb` | off |

- **Setup:** Khubaib ran both create commands with `--profile step16`. I turned caching off with `cf hyperdrive edit --caching-disabled`, confirmed it with `cf hyperdrive get`, and put both IDs in `cloudflare.config.ts`. No placeholder is left, and the typecheck passes. The new account has 2 of 10 Hyperdrive configs.
- **The database tests** (9 files) passed **60 of 60** (816 s), with no leak:
  - `connector-role` 9, `db` 4, `router` 8, `server-per-request` 2, `user-state` 12, `drafts` 5, `rate-limit` 3, `reports` 8, `events-live` 9.
  - **One failed attempt, a timeout, not an assertion:** `reports` test 4 ("a member can't approve…") got `Hook timed out in 10000ms` and passed on retry.

## Prompt 2: the threat model

`SECURITY.md` holds the threat model: assets, attackers (A1–A9), entry points, and 14 risks ranked, each with what already protects it and what is missing. It's based on the MCP security best practices, the authorization security considerations and a review of the code. No code was changed.

## Prompt 3: tokens, scopes, 401 and 403

**What I checked first:**
- **The scopes Claude and ChatGPT ask for today** (step 15's deployed D1, read-only, names only): both registered dynamically and asked for exactly `openid profile email offline_access`, all the server advertised then. Their consents hold the same four.
- **The MCP SDK's `requireScopes`** (v2.4.0) checks only that the token's `authInfo.scopes` contains every named scope. It covers tools, resources and prompts, and answers 403 `insufficient_scope`.
  - **I first said it wouldn't fire behind `agents`' `createMcpHandler`. That was wrong:** a probe with a proper request showed a guarded tool refused with 403, and the same tool unguarded ran.
  - It still isn't used here, because it doesn't cover `tasks/*`, `events/*` or other methods, has no report mode and nothing for an unmapped tool, doesn't cap the body, and its challenge here has no `resource_metadata`.
  - **What stays with us:** the role and membership check in D1 (every request, and inside each admin tool), the company from the token under row-level security, and the run-time re-checks in background work.
- **Tokens:** `requireMcpAuth` (Better Auth MCP 1.7.29) verifies with `jose`'s `jwtVerify`, with the issuer and audience (`MCP_RESOURCE`) set, and refuses an expired token. A handler that throws `createInsufficientScopeError` gets a proper 403 challenge from Better Auth.
- **Client ID Metadata Documents:** the `@better-auth/cimd` plugin, version 1.7.30, needs Better Auth 1.7.30. This step has 1.7.29. Deferred, and recorded as a residual risk in `SECURITY.md`.

**What changed:**
- **`src/scopes.ts` (new):** three scopes, a map from every method and tool to its scopes, fail-closed for anything unmapped, a 512 KiB body cap (413) checked before parsing, and two modes.
- **`src/index.ts`:** the gate runs right after Better Auth has verified the token and before the tenant lookup.
- **`src/auth-options.ts`:** advertises the three scopes next to the OpenID ones. Better Auth copies the non-identity ones into the protected-resource metadata.
- **`cloudflare.config.ts`:** `SCOPE_ENFORCEMENT = "report"`.
- **`src/pages.ts`:** the consent page warns when the callback is a loopback address.
- **Tests only:**
  - `test/oauth.ts` `connect()` asks for the three scopes by default, as a client will after reconnecting, and can ask for fewer;
  - `vitest.config.ts` runs the gate in **enforce** mode.

**Which mode is live, and why: report.** Tokens issued before the scopes existed don't carry them, and Claude and ChatGPT must reconnect to step 16 to get them. The plan: after the deploy, once both clients have connected and their consents in the deployed D1 show all three scopes, with no `scope_missing` in the logs from their calls, switch to `"enforce"` as a separate, shown change.

**New tests (all passing):**
- **`test/scopes.test.ts`:** 12 of 12.
- **`test/tokens.test.ts`:** 9 of 9.
  - The first run's control test got **503** three times, from database connection failures (`neon_connect_failed`, then `route_error`), not from a token decision. It passed on the rerun.
  - Two test bugs were fixed: keeping `Request` objects across Workers contexts, and writing `import.meta.glob` so Vite can replace it.
- **`test/redirects.test.ts`:** 5 of 5. A plain `http://` loopback callback is refused for a web client (400) and allowed for a native one, the step 11 finding again.
- **`auth.test.ts` and `mcp-auth.test.ts`:** 18 of 18 with the new scopes and enforce mode. The full typecheck passes.

**The network:** during these runs `nslookup` showed the resolver as "UnKnown" (no longer `one.one.one.one`) and 1 of 10 pings was lost, so this PC's DNS setting may have reverted.

### The full suite, a scope-map bug, and the reruns

**Full suite (4,572 s): 358 passed, 0 skipped, 16 failed, no leak.** Five files were red:
- **`tenancy/playbook.test.ts` (6) and `skills.test.ts` (5): assertion failures from my bug.** The Skills extension's methods (`skills/list`, `skills/get`, `resources/directory/read`) are registered by the SDK's `SkillsExtension`, not by our code, so my scope map missed them. In enforce mode the fail-closed rule refused them (`-32003 "…isn't permitted on this server"`), as designed.
  - **The fix:** the three methods map to `stockroom:read`, using the SDK's own constants.
  - **New test 4b in `scopes.test.ts`:** every request method the built server actually registers must be in the map.
- **`connector-role.test.ts` (4 timeouts), `search.test.ts` (1 timeout, 3 of 3 attempts),** and **`company-admin.test.ts`,** whose tests all passed but whose clean-up hook timed out (`Hook timed out in 10000ms`).
- **Retries that passed:** 2 connection errors in `imports`, and 1 timeout in `rate-limit`.

**Rerun of those five files plus `scopes`, on the fixed code (746 s): 62 passed, 1 failed, no leak.**
- **Passed in full:** `skills` 11, `tenancy/playbook` 10, `search` 10 and `scopes` 13. **The scope-map bug is fixed.**
- **Still red, both timeouts and no assertion:**
  - `connector-role.test.ts`: "neither the connector nor the owner may TRUNCATE any table" timed out (`Test timed out in 15000ms.`). The file has no retries.
  - `company-admin.test.ts`: all 10 tests passed (two after one timeout each), but its `afterAll` clean-up hook timed out again at 10 s.

### The two remaining timeouts (test config only, approved)

- **`connector-role.test.ts`** now has `retry: LIVE_RETRY`, like the other live files.
- **`company-admin.test.ts`'s `afterAll` clean-up** now has 120 s, like the other live files' clean-up hooks.
- **The rerun (295 s), no leak:**
  - `company-admin`: **10 of 10, green.** The clean-up finished, and one test passed on retry after a timeout.
  - `connector-role`: **8 passed, 1 failed, a timeout on all 3 attempts, not an assertion.** It's my step 15 test, "an event can't be changed once written: on event_outbox only published_at may be updated" (`Test timed out in 15000ms.`). It opens six separate connections (one catalog query, then five refused updates, each in its own write transaction), so at 1–3 s per connect it runs into the default 15 s limit.

## Prompt 4: confirmations for destructive tools

**What the SDK provides** (MCP SDK 2.4.0, checked in its types):
- `inputRequired({ inputRequests, requestState })`, plus `inputRequired.elicit(...)` for a form;
- `ctx.mcpReq.inputResponses`, read with `acceptedContent`;
- `createRequestStateCodec({ key, ttlSeconds, bind })`. Its `verify` goes in `McpServer`'s options, so the SDK refuses a bad state with `-32602 "Invalid or expired requestState"` before any handler runs.
- **One limit:** `bind(ctx)` sees the request's sign-in, but **not the tool's name or arguments**. So those go in the signed payload, and the handler checks them.

**Exactly what's sealed:**
- **The binding** (an HMAC tag, never in clear): `["confirm", orgId, userId, clientId]` from the verified token's tenant.
- **The payload** (signed, not encrypted, so nothing secret): `{ v: 1, tool, argsHash (SHA-256 of the canonical arguments, without the fallback's own fields), summary, expect (typed tools only), nonce }`.
- **Expiry:** 300 s.
- **The key:** the new Worker secret `REQUEST_STATE_SECRET`.

**What changed:**
- **`src/confirm.ts` (new):** the codec, the binding, the arguments' hash, both forms, the elicitation path and the two-call fallback. The Worker refuses to start without a secret of at least 32 characters.
- **`src/user-state.ts`:** `spendConfirmation`, an atomic check-and-record of each nonce, kept until it expires and then removed by the existing alarm.
- **`src/server.ts`:** the codec's `verify` is in the server options. The six tools confirm after their own checks (role, input) and before acting, and each gets the optional `confirmation_token` and `confirm_text` fields. `clear_draft` with no draft, and `add_policy_document` for a new document, need no confirmation.
- **Note:** each round of a confirmation takes a write-call slot, so a confirmed action uses two of the 20 per minute.
- **The secret:** a new random one in `.dev.vars` (never printed), a fixed test-only one in `vitest.config.ts`, and `bindings.secret()` in `cloudflare.config.ts`. The deploy will put it in the same temporary secrets file as `BETTER_AUTH_SECRET`.
- **Tests:**
  - `test/confirm.test.ts` (new) passes **11 of 11**.
  - A new helper, `callConfirmed()` in `test/mcp-client.ts`, confirms the way a client without elicitation does. It returns the first answer unchanged when no confirmation is asked for, so the assertions keep their meaning. It's used in `company-admin`, `drafts`, `events-live`, `imports`, `policy-admin`, `scopes` and `tenancy/playbook`.
  - `rate-limit` keeps plain calls, because it counts single calls taken at the same moment.
  - `connector-role`'s six-connection test has a 60 s limit (approved).
- **Cross-tenant:** 8 of its calls need the same `callConfirmed` swap. It's prepared, shown to Khubaib, and not applied without approval.

### Touched files, cross-tenant swap and the cross-company test

- **Touched files, 12 run together (1,311 s): 144 passed, 0 skipped, 0 failed, no leak, no failed attempts.** That's `company-admin` 10, `connector-role` 9, `drafts` 5, `events-live` 9, `imports` 10, `mcp-auth` 10, `policy-admin` 6, `rate-limit` 3, `scopes` 13, `tenancy/playbook` 10, `tenant` 47 and `user-state` 12.
- **Cross-tenant swap, approved and applied:** 9 lines (the import plus 8 calls), each only `callTool` → `callConfirmed` on the six confirmed tools, with no assertion changed.
- **The cross-company case** is proven in `test/confirm.test.ts`, **test 12**: company A's sealed requestState and A's fallback token, replayed by company B's admin (aimed at A's member and at B's own), are refused: -32602 for the state, "isn't valid for you" for the token. Afterwards neither company's members have changed, and A can still use its own state once.
- **Then `tenancy/cross-tenant.test.ts` and `confirm.test.ts` together (593 s): 45 of 45 passed, no failed attempts, no leak.** Cross-tenant passed **33 of 33** with the swap, and `confirm.test.ts` passed **12 of 12**, including test 12, the cross-company replay. Prompt 4 is green.

## Prompt 5: input, authority at run time, and untrusted text

**What changed:**
- **Names (`src/names.ts`):** display and company names must be 1–80 characters, trimmed, one line, with no control characters or invisible formatting marks (right-to-left overrides, zero-width spaces). They're checked in Better Auth's user create and update hooks (`src/auth.ts`) and organization create and update hooks (`src/auth-options.ts`). A personal company's name ("…'s company") is cut to fit 80 characters.
- **The untrusted-text map** (`UNTRUSTED_TEXT`, `src/server.ts`, 20 tools): `withTenant` adds a fixed notice as the last text, plus `_meta["io.stockroom/untrusted"]` naming the fields. It skips errors, confirmations and task handles.
- **Migration 0018, `stockroom_publisher`:** a role that can't log in and can only read `event_outbox` and update `published_at`. `stockroom_app` may switch to it but doesn't inherit its rights. `asPublisher()` (`src/event-delivery.ts`) runs `SET LOCAL ROLE stockroom_publisher` in the safety net's and the publish step's transactions.
  - **Applied to both `step-16-dev` branches** (`ep-quiet-hall`, `ep-hidden-wave`). Neon accepted the role and the grant. **Not on the graded branches yet.**
  - The first two tries didn't reach Neon (`Connection terminated unexpectedly`): this PC's DNS had reverted again (resolver "UnKnown", pings about 1 s). After Khubaib fixed it, it applied at once.
- **New tests:** `inputs.test.ts`, `names.test.ts`, `injection.test.ts`, `publisher-role.test.ts`, imports 9b and 9c (dead letters after removal or demotion), and events-live 6b (a demoted owner still receives events, by design).
- **A mistake of mine, found by the injection test:** I'd listed `list_orders` as returning product names, but it returns only a line count. The map now says `customer` and `city`, and the test puts the page markup in the customer's city.

**Results:**
- **Without 0018:** `names` 3, `inputs` 2, `scopes` 13. Then, after the fix and a rerun (the first run's `imports` setup hit `Connection terminated unexpectedly`): `injection` 3 and `imports` 12. All passed.
- **With 0018 (997 s): 56 passed, 1 failed, no leak.**
  - `publisher-role` **5 of 5**, `events-live` **10 of 10**, `connector-role` **9 of 9** (its role lists unchanged, as `INHERIT FALSE` intends).
  - `cross-tenant` 32 of 33: "B's idempotency key, sent by A, makes A's own order…" failed all 3 attempts on **timeouts** (no assertion). Two other tests each had one timeout and passed on retry.
- **Cross-tenant on its own, with pings at 16 ms: 33 of 33, no failed attempts, no leak** (533 s).

`SECURITY.md` now has R1, R8, R9 and R10's fixes and tests, the table of every background job and its re-check, and the publisher role's protection and limit: it stops a **bug** writing elsewhere, but it's not a separate login, so code on the same connection could `RESET ROLE`.

## Prompt 6: secrets, limits and the audit log

**Checked against official sources first** (Khubaib asked):

| Claim | Result |
| --- | --- |
| Durable Objects on Workers Free | **Confirmed:** 100,000 requests a day; SQLite-backed objects only |
| Queues on Workers Free | **Confirmed:** 10,000 operations a day; a message costs 3 (write, read, delete) |
| Workers AI | **Confirmed:** 10,000 neurons a day free |
| Neon Free storage | **Different from my plan:** 1 GB per project (I'd said 0.5 GB), 20 GB per account; 100 CU-hours per project a month; out of compute means compute is suspended (connections fail with SQLSTATE 53000), data kept |
| Cloudflare rate-limiting binding on the free plan | **Not found:** the page doesn't mention plans. Periods are 10 or 60 seconds, counted per location, eventually consistent |
| Rate-limiting binding simulated locally | **Not in the docs, but confirmed in practice:** Miniflare implements it, and `limits.test.ts` 5–6 pass against it |
| Better Auth versioned secrets keep the `jwt()` private key readable | **Not in the docs; confirmed in the code** (`better-auth/dist/crypto`): versioned data is decrypted by its version, and the signing key encrypted before versioning by the legacy `BETTER_AUTH_SECRET`, which must therefore stay set during rotation |

**What changed:**
- **Rate limits** (`src/user-state.ts`, `src/server.ts`, `src/index.ts`, `cloudflare.config.ts`):
  - `UserState` gains read buckets, applied to the expensive reads and polling only (`LIMITED_READS`): searches 10 a minute and 200 a day, heavy SQL 30 a minute, polling 12 a minute;
  - two rate-limiting bindings limit sign-up and sign-in (10 a minute) and client registration (5 a minute) per IP. With no `cf-connecting-ip` header (local and tests) nothing is limited; Cloudflare always sets it when deployed.
- **The audit log:**
  - migration 0019 (`audit_log` and `stockroom_auditor`), written but **not applied yet**;
  - `src/audit.ts`: rows are written after the response with `waitUntil`, from `withTenant`, `taskRequest` and `eventRequest`;
  - `get_audit_log`, admin-only, with filters from, to, tool, outcome and `only_mine`, and **no user or company ID input**;
  - a daily clean-up from the `CompanyEvents` alarm.
- **Secrets:** `test/secrets.test.ts`, plus the rotation table in `SECURITY.md`.
- **Tests updated:** `scopes` (`get_audit_log` is read + admin), `tenant` (the new tool), `connector-role` (the audit table, its restrictive delete policy, 20 company tables).
- **New tests:** `limits` (6), `secrets` (2), `inputs` test 3 (no tool takes a company, tenant, organization or user ID), and `audit` (4, needs 0019).

**Results before 0019: 87 of 87 passed, no failed attempts, no leak** (413 s): `inputs` 3, `limits` 6, `rate-limit` 3, `scopes` 13, `secrets` 2, `tenant` 48, `user-state` 12.

### Migration 0019, block 13, and the owner's BYPASSRLS

- **0019 on both `step-16-dev` branches:** applied. Neon accepted the auditor role, the table and both policies.
- **`audit` and `connector-role`:**
  - **First run:** 12 passed, 1 failed. `connector-role`'s view test timed out on all 3 attempts; no assertion failed. `audit` passed 4 of 4, but its clean-up hook hit `Connection terminated unexpectedly`, and one audit row failed to write ("Could not reach the business database").
  - **Rerun:** **13 of 13**, no failed attempts.
- **Checking the clean-up line, as Khubaib asked.** The concern was that the restrictive 90-day policy would make the owner's delete of recent test rows quietly delete nothing. Tested in a rolled-back transaction with a throwaway company: `neondb_owner` has **`BYPASSRLS`** on Neon, so its delete removed the row (deleted 1, left 0) on both dev branches.
  - So **the clean-up works and was kept** in `fixtures.ts` `cleanUp()`.
  - It also shows the 90-day rule binds the **Worker's** roles, not the database owner. `SECURITY.md` R13 now says so.
- **Cross-tenant block 13** (approved): A's and B's audit rows land only in their own databases; `get_audit_log` never shows the other company's user or company ID; B's cursor gets A nothing of B's; and `user_id`, `org_id`, `userId` and `orgId` are refused as unknown fields. **Cross-tenant: 35 of 35, no failed attempts, no leak** (578 s).

### Prompt 7: full suite on step-16-dev (first run, 18 December)

44 files, **414 passed, 0 skipped, 5 failed** (4,008 s), no leak. Not green, so migrations 0018 and 0019 are **not** applied to the graded branches.

| File | Test | Kind | Cause |
| --- | --- | --- | --- |
| `server-per-request.test.ts` | both tests | **assertion** | `whoami` is in the untrusted-text map (prompt 5), so its result now has two content items (the notice plus the data). The test expects exactly one. The server is right; the test's expectation is out of date. |
| `search.test.ts` | "abstains when nothing is close" | **assertion** | `structuredContent` was undefined because the call was refused by the new search limit (10 a minute per user, prompt 6). The file makes 14 searches with one user. |
| `search.test.ts` | "finds a product code by words" | timeout, then the same limit | attempt 3 got the "Rate limit" result |
| `tenancy/cross-tenant.test.ts` | "a message whose envelope names the other company is refused…" | timeout ×3 | 15 s limit; passed in the 35/35 run on its own |

Both assertion failures come from step 16's own new rules meeting older tests, not from a server bug. Fixes proposed, not applied.

### Prompt 7: the two test fixes, the reruns, and the graded branches

**Test-only fixes (approved), no assertion about the server weakened:**
- `server-per-request.test.ts`: still probes with `whoami`, and now expects the data item **plus** the untrusted-text notice and `_meta["io.stockroom/untrusted"] = ["name", "company"]`, so it also proves both protocol versions get the notice.
- `search.test.ts`: each live test searches as its **own new member** of the company (made once per test and company), so the 10-a-minute search limit never decides a test. `limits.test.ts` keeps proving the limit.

**Reruns, one file at a time (DNS on one.one.one.one), no failed attempts, no leak:**

| File | Passed | Skipped | Failed |
| --- | --- | --- | --- |
| `server-per-request.test.ts` | 2 | 0 | 0 |
| `search.test.ts` | 10 | 0 | 0 |
| `tenancy/cross-tenant.test.ts` | 35 | 0 | 0 |

With these, every file of the full suite has passed on this code.

**Graded branches:** `db:migrate:all:step-16` applied **0018 and 0019** to learn-mcp-2 `step-16` (`ep-nameless-meadow`) and learn-mcp-enterprise-2 `step-16` (`ep-flat-tooth`): "Every tenant database (2) has every migration". A read-only check on both: 19 migrations, both roles (`stockroom_publisher`, `stockroom_auditor`), `audit_log` with forced row-level security and its 2 policies.

**Step 16 is ready to deploy** (not deployed).
