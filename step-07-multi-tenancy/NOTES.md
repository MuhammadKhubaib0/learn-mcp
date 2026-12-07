# Step 07 notes: Multi-tenant MCP servers and databases

**Live MCP URL:** https://learn-mcp-step-07.khubaibxheikh296.workers.dev/mcp

## Setup (prompt 1: copying step 06)

**Copied** from `step-06-neon-production/`: the 55 tracked source and config files. Not copied:
- `README.md` and `NOTES.md`;
- the screenshots;
- `node_modules/` and `.wrangler/`;
- `.dev.vars` and `.dev.vars.step-06`, because step 07 gets new secrets of its own.

**Renamed `step-06` to `step-07`:**
- the Worker name (`learn-mcp-step-07`), the `package.json` name and scripts (`db:*:step-07` read `.dev.vars.step-07`), and `BETTER_AUTH_URL`;
- the server name (`learn-mcp-step-07`, version 0.7.0) and the home-page text;
- the server-name test, and the comments that named the old branches and the old D1 database.

`compatibility_date` is 2026-12-06, today in UTC. Neon migrations `0001`–`0008` are copied unchanged, so their checksums still match the branch's history.

**Step 07's own resources:**

| Resource | Name | Status |
| --- | --- | --- |
| Worker | `learn-mcp-step-07` | deployed 2026-12-07 (version `6d22f49e`) |
| D1 sign-in database | `learn-mcp-step-07-auth` (`83889f28-…`) | created; Better Auth migration applied remote and local |
| Neon graded branch | `step-07`, from `step-06`, no auto-delete | made by hand |
| Neon dev branch | `step-07-dev`, from `step-07`, no auto-delete | made by hand |
| `BETTER_AUTH_SECRET` | new random value, only in `.dev.vars` | created, never printed |
| Connector password (`stockroom_app`) | new on `step-07` and `step-07-dev` (Neon roles belong to a branch, so step 06's password is unchanged) | done; written only to the git-ignored env files |
| Hyperdrive config | `learn-mcp-step-07` (`3d6bcd8b…`), origin `step-07` as `stockroom_app`, connection limit 20 | done; `wrangler hyperdrive get` shows `"caching": { "disabled": true }` |
| Enterprise tenant database | a separate Neon project | prompt 4 |
| KV namespace for company settings | `learn-mcp-step-07-settings` (`1e98449f…`), binding `SETTINGS` | done; I created it, and its id is in `wrangler.jsonc` |

**Neon branch budget:** the Free plan allows 10 branches per project, counting the root. I deleted `step-05-dev` and `step-06-dev`, which no graded server uses, so there's room for `step-07` and `step-07-dev`. The step-06 live tests can't run any more without a dev branch, but the step-06 Worker itself uses only `step-06`.

**Why a separate Neon project for the enterprise tier:**
- The Free plan allows 100 projects, each with 100 CU-hours a month, 1 GB of storage and 10 branches. There's also a cap of 20 GB across the whole account.
- Neon's multitenancy guide recommends a project per customer over a branch per customer.
- A project gives the tenant its own compute (no noisy neighbour), its own region and its own point-in-time restore.

> 🍽️ The new branch of the restaurant has the same menu (code), but its own keys (secrets), its own guest register (D1) and its own service hatch (Hyperdrive). The VIP customer will get a separate kitchen of its own (a Neon project).

**Env files** (git-ignored; every connection string is direct, with `sslmode=verify-full`):
- `.dev.vars`: the new `BETTER_AUTH_SECRET`, the owner on `step-07-dev`, and the connector string for local Hyperdrive (written by `npm run db:connector`).
- `.dev.vars.step-07`: the owner on `step-07` and `CONNECTOR_DATABASE_URL`, which was the Hyperdrive origin (written by `npm run db:connector:step-07`).
- **A slip, caught before use:** I pasted the step-07 owner string on the `CONNECTOR_DATABASE_URL` line. A shape check showed the owner's name on the connector's line and `MIGRATION_DATABASE_URL` empty, so it was moved to the right line before any script ran.

**Both branches checked:** `db:status` shows `0001`–`0008` applied on `step-07-dev` (`ep-sweet-voice…`) and on `step-07` (`ep-summer-bread…`), with nothing pending.

**Tests after the copy:** 102 of 102 passed in 12 files (about 12 minutes), live against `step-07-dev` through the connector role. The typecheck is clean.

## One tenant context per request (prompt 3)

### The tenant module ([src/tenant.ts](src/tenant.ts))
It replaces `src/identity.ts`. **`resolveTenant(claims, requestId, resource)`** runs once per request in `src/index.ts`, after `requireMcpAuth` has verified the token. It returns a `TenantContext`:

| Field | Where it comes from |
| --- | --- |
| `orgId` | the token's company claim, chosen when the person connected. A token speaks for that company for its whole life; to work in another, the person reconnects. |
| `userId` | the token's `sub` |
| `role` | the D1 `member` table, read **on this request** |
| `tier` | `"shared"` for now; prompt 4 reads it from the tenants catalog |
| `clientId` | the app (Claude, ChatGPT) |
| `requestId` | a fresh random UUID that ties the request's log lines (and later its background work) together |

**Refusals:**
- **No user or no company in the token: 401.** It comes with the same `WWW-Authenticate … resource_metadata=…` header as any other 401, so the client signs in again (F9 item 4). Step 06 answered 403 here.
- **Not a member (removed): 403.**
- **An unknown role: 403.**

**Membership decides which company, and the role decides what.** Every query runs inside the token's company. The role then decides whether an admin-only tool runs.

> 🍽️ The table number on the slip (the token) decides **which table** gets the food. The manager's list on the wall (the `member` table), checked at **every** order, decides whether this guest may still order at all, and whether they may order from the manager's menu. Take a guest off the list, and their very next order is refused, even though they still hold the slip.

**Every handler gets the context.** Each tool is wrapped in `withTenant("name", async (args, tenant) => …)`, which passes the context as the handler's second argument. `forTenant(tenant, mode, work)` now takes the context itself rather than the SDK's `ctx`, and prompt 4 routes by `tenant.tier` there. There are no resources or prompts on this server; a future one would get the same wrapper. `whoami` now also returns `tier`.

**No company or user as input.** Every tool's input is strict, so `org_id`, `orgId`, `company_id`, `tenant_id`, `user_id` and `userId` are each refused with "Unknown field(s)". Nothing is quietly ignored. A test checks this for all 8 tools, and another checks that no input schema has such a field.

### Helpers for later steps

| Helper | Gives | Used from |
| --- | --- | --- |
| `tenantKey(t, ...parts)` | `org:<orgId>:settings` | KV, from prompt 5 |
| `tenantObjectName(t)` / `(t, "company")` | `org:<orgId>:user:<userId>` / `org:<orgId>` | Durable Objects, step 11 |
| `TenantEnvelope` and `envelopeFor(t)` | `{ orgId, userId, requestId }`, and nothing else | queues, Workflows, tasks, events (steps 12 to 15) |
| `reloadTenant(envelope)` | the person's role **now**, or `null` if they were removed | background handlers, right before each write |

**The helpers refuse empty name parts and parts with ":".** Otherwise a part like `x:org:orgB:settings` could build a key that looks like company B's.

### Gaps from TENANCY.md fixed here
- **The `list_orders` cursor is bound to the company and user** (book rule 4). Its fingerprint now covers `orgId`, `userId` and the filters, and the version went up to 2. Another person's cursor, or one from another company, is refused with "made for a different list", and the caller starts again at page one.
- **One `tool_call` log line per call:** `orgId`, `userId`, `clientId`, `tier`, `requestId`, `tool`, `outcome` (`ok`, `refused`, `error` or `threw`) and `ms`. Never the token, the inputs or any rows. A tool that throws gets a plain error for the model, and a separate `tool_threw` line. Calls refused before a handler runs write no `tool_call` line: no token, a removed member, or an input the schema rejects.
- **Every error log now carries the company:** `database_error`, `storage_error`, `neon_connect_failed` and `neon_client_error`. `storage_error` also stopped logging the raw error text, and goes through `safeErrorForLog` like the others.
- **Also fixed:** the "·" separator in `list_orders` and in answer rows was garbled as "Â·" since step 06, a leftover from the BOM fix. It's mended here; step 06 is unchanged.

### Tests: [test/tenant.test.ts](test/tenant.test.ts) (18 new tests)
- **Unit tests:**
  - `tenantKey` and `tenantObjectName`: the company comes first, two companies never collide, and tricky parts are refused.
  - The envelope's exact shape, and refusal of extra fields such as a `role` to trust.
  - `reloadTenant` sees a demotion, and returns `null` after a removal.
  - `resolveTenant` builds the full context, answers **401** for three kinds of incomplete token, and **403** for a company the user isn't in.
- **Negative tests through `/mcp`:**
  - a removed member's still-valid token gets **403** on the next `tools/call`;
  - a **demoted admin** is refused `list_company_members` on the next call, with the same token;
  - each of the 8 tools refuses 6 company or user field names, without acting on them;
  - no input schema has such a field, and every schema is strict.
- **Logs:** exactly one `tool_call` line per call, with the right company, user and app, `refused` for a member calling the admin tool, a different `requestId` for each request, and **neither the token nor the email** anywhere in the logs.
- **Changed tests:**
  - `whoami` now expects `tier`;
  - the list tests pass a user to `listOrders`;
  - a new test checks the bound cursor: another user in the same company is refused, and so is the same user ID in another company.

**Full suite after prompt 3:** 121 of 121 passed in 13 files (about 7 minutes). That's step 06's 102 tests, plus the 18 new tenant tests and the bound-cursor test. The typecheck is clean.

## The tenant router: shared and dedicated databases (prompt 4)

**The tenants catalog**, migration `0009_tenants_catalog.sql`:
- **Columns:** `org_id` (the key), `tier` (`shared` or `dedicated`), `database_binding` (a Worker binding **name** such as `HYPERDRIVE_ENTERPRISE`, never a connection string), `reason` (required) and `updated_at`.
- **CHECK rules:** a dedicated row must name a binding, a shared row must not, and the binding must look like `HYPERDRIVE_<NAME>`.
- **Policy:** the same forced row-level security as every company table, so each company sees only its own row.
- **Rights:** the connector may only **SELECT** it. Only the operator script writes it.

**No row means the shared tier.** New companies need nothing written. It fails safe: a missing row lands a company in the shared database, where it has no rows (TENANCY.md, rule 5).

> 🍽️ The front desk has a short list: "these VIP families eat in their own private restaurant". If your name isn't on the list, you eat in the main hall. If the list says "private restaurant on Hall Road", the waiter takes your order there, and only there. If that restaurant isn't open, the order is refused; it never quietly goes to the main kitchen.

**The router ([src/router.ts](src/router.ts)):**
- **`routeFor(orgId)`** reads the catalog once per request. It runs inside `resolveTenant`, as the connector, with the company set for one transaction. The route (`tier` and `database`) goes into the `TenantContext`.
- **`databaseUrlFor(route)`** gives the connection string:
  - **Shared:** the `HYPERDRIVE` binding.
  - **Dedicated:** the binding the row names, looked up by name, so a new enterprise customer is a new `wrangler.jsonc` entry plus a catalog row, with **no code change**.
- **No fallback, ever.** An unknown binding, the shared binding named as dedicated, or a binding that isn't Hyperdrive is a clear error. If the catalog can't be read, the request gets **503**.
- **Both tiers get the same protection.** The dedicated database has the same migrations, the same `stockroom_app` connector, forced row-level security, and the company set per transaction. So even a routing mistake finds no rows from another company.

**No tool knows its tier.** `forTenant(tenant, mode, work)` asks the router for the database. Tool code is unchanged from prompt 3, and only `whoami` *displays* the tier. The live test runs the very same `list_orders` and `create_order` against a dedicated company.

**Scripts:**

| Script | Does |
| --- | --- |
| `npm run db:migrate:all` / `:step-07` | Every `*MIGRATION_DATABASE_URL` in the env file (`shared`, `enterprise`, …): checks **all** of them first (an edited or missing migration stops it before anything changes), then applies shared first, one database at a time, stopping at the first failure |
| `npm run db:status:all` / `:step-07` | The same check, changing nothing |
| `npm run db:connector:enterprise` / `:step-07` | A new connector password on the enterprise project's branch (`--from ENTERPRISE_MIGRATION_DATABASE_URL`) |
| `npm run db:seed:enterprise` / `:step-07` | Copies the demo into a company inside the enterprise database (`--from`) |
| `npm run db:tier` / `:step-07` | The operator's catalog tool: `--org <id> --tier dedicated --binding HYPERDRIVE_ENTERPRISE --reason "…"`, `--tier shared`, or `--show`. It warns if a company being made dedicated still has orders in the shared database. |

**The enterprise database is set up.** It is the Neon project `learn-mcp-enterprise`, in AWS Singapore (`ap-southeast-1`), with two branches:
- **production:** graded, endpoint `ep-little-violet…`;
- **dev:** local and tests, `ep-fancy-forest…`.

| Database | Dev | Graded |
| --- | --- | --- |
| Shared (`learn-mcp` project) | `step-07-dev` (`ep-sweet-voice…`) | `step-07` (`ep-summer-bread…`) |
| Enterprise (`learn-mcp-enterprise` project) | `dev` (`ep-fancy-forest…`) | `production` (`ep-little-violet…`) |

- **Shape checks, before anything ran:** all four owner strings are direct, `sslmode=verify-full`, on four different endpoints, and both enterprise databases were empty.
- **Migrations:** `npm run db:migrate:all` and `db:migrate:all:step-07` applied `0001`–`0009` to both enterprise branches and `0009` to `step-07`. Both runs ended with "Every tenant database (2) has every migration".
- **Connector passwords:** `npm run db:connector:enterprise` (and `:step-07`) set a new `stockroom_app` password on each enterprise branch, written only to the git-ignored env files.
- **Hyperdrive `learn-mcp-step-07-enterprise`** (`6a500891…`): origin is the enterprise **production** branch as `stockroom_app`, and `wrangler hyperdrive get` shows `"caching": { "disabled": true }`. It is bound as `HYPERDRIVE_ENTERPRISE` in `wrangler.jsonc`, so the Worker now has two Hyperdrive bindings and still no connection string.
- **The end-to-end test passed against both real databases.** A new company had "no data" on the shared tier. After a catalog row it was `dedicated`, listed its 141 orders from the enterprise database, created SO-0142 there, and the shared database had **0** of its rows. Afterwards both dev databases held only their earlier companies and **0** catalog rows.
- **Nobody is on the enterprise tier in production yet.** The graded catalog is empty, so every company there is shared. Marking a real company dedicated (with `npm run db:tier:step-07` and `db:seed:enterprise:step-07`) belongs with the deploy at prompt 8.

**Tests ([test/router.test.ts](test/router.test.ts), 8 tests):**
- **The router:** shared goes to `HYPERDRIVE` and dedicated to `HYPERDRIVE_ENTERPRISE`. An unknown binding, `HYPERDRIVE` named as dedicated, or `BETTER_AUTH_SECRET` named as a binding are all refused.
- **The catalog (live):**
  - no row means shared;
  - a row routes, and moving back works;
  - company A sees **0** catalog rows, even with B's row present;
  - the connector's insert is refused with "permission denied";
  - rows that break the tier rules are refused by the CHECK constraints.
- **End to end, once the enterprise database is set up:**
  - a new company sees "no data" on the shared tier;
  - after `db:tier` it is `dedicated` in `whoami`;
  - `list_orders` shows its 141 orders from the enterprise database;
  - `create_order` makes SO-0142 there;
  - the shared database has **0** of its rows.
- **Updated:** the connector-role catalog test now expects 11 company tables, and `SELECT` on `tenants`.

**Full suite after prompt 4:** 129 of 129 passed in 14 files (about 13 minutes), with nothing skipped, including the dedicated-company end-to-end test against both real databases. The typecheck is clean.

## Company settings, members and the company picker (prompt 5)

**New tools (13 in all now):**

| Tool | Who | Annotations | What it does |
| --- | --- | --- | --- |
| `list_my_companies` | anyone | read-only | Lists my companies and my role in each, and marks the one this connection acts for. It tells me to **reconnect** to work in another; no tool can switch. |
| `get_company_settings` | anyone | read-only | Currency, fiscal-year start month and large-sale threshold. It says "not set yet" if there's no row, never a default. |
| `update_company_settings` | admin | destructive, idempotent | Changes any of the three (all three the first time). It writes Neon, then clears the KV copy. |
| `invite_member` | admin | not destructive, idempotent | Invites an email as member or admin and returns an accept link (no email is sent). Inviting again renews the same invitation. |
| `remove_member` | admin | destructive, idempotent | Removes a person, by email, from my company. Their next call gets 403. It won't remove me or the last admin. |

A member calling an admin tool gets `Not allowed (403): only company admins can …`, and nothing changes. The log line counts it as `refused`.

**Where things live:**
- Settings are in Neon (`company_settings`, migration 0010, forced RLS; the connector may select, insert and update, never delete). They are cached in KV at `org:<orgId>:settings` for 60 seconds.
- Invitations and members are in D1, written through Better Auth's adapter in my company only.
- Migration 0010 is applied on all four databases: `step-07-dev`, `step-07`, and the enterprise project's dev and production branches (`npm run db:migrate:all` and `db:migrate:all:step-07`).

**New pages:**
- `/select-company`: the company picker, shown between sign-in and consent only to someone in two or more companies.
- `/accept-invitation?id=…`: the invitee signs in and accepts. Better Auth accepts only if their **verified** email matches. TENANCY.md, "Invitations: the limit", explains why an operator must mark the email verified for now.
- The consent page no longer says the app "can't change anything" (it can create orders and, for admins, change settings and people).

**Files:** [src/settings.ts](src/settings.ts), [src/company-admin.ts](src/company-admin.ts), [db/migrations/0010_company_settings.sql](db/migrations/0010_company_settings.sql), picker hooks in [src/auth-options.ts](src/auth-options.ts) and [src/auth.ts](src/auth.ts), and the pages in [src/pages.ts](src/pages.ts).

**Tests:** [test/company-admin.test.ts](test/company-admin.test.ts) (10 new):
- the settings cache key, per-company isolation, cache cleared on update, "not set yet", and a member refused;
- a cached value naming another company is ignored;
- invitations: a member refused, renew instead of duplicate, an existing member refused;
- accept refused when not signed in, unverified, or the wrong person; accepted when verified and matching;
- the picker gives a token for the chosen company only, and can't pick a company I'm not in;
- removal leads to a 403 on the next call, with no self-removal and no last-admin removal.

`test/oauth.ts`'s `connect` now takes the company to pick. The connector-role test now expects the new table and its grants.

**Full suite after prompt 5:** 139 of 139 passed in 15 files (about 12 minutes), with nothing skipped. The typecheck is clean.

> 🍽️ Each restaurant branch now has its own menu card (settings) pinned at the counter (KV) for a minute at a time, and the manager reprints it the moment the menu changes. Only the manager can hire (invite) or let someone go (remove), and a dismissed waiter's key card stops working on the very next door.
>
> Roman Urdu: Har company ki settings apni hain, cache sirf ek minute ka hai, aur nikala gaya member agli call par hi ruk jata hai.

## The cross-tenant suite (prompt 7)

[test/tenancy/](test/tenancy/) holds two companies:
- **A** is on the shared tier (the demo data, on `step-07-dev`).
- **B** is on the dedicated tier ("Bravo Only" data, only in the enterprise project).

18 tests act as A and try to reach B through every door:
- every tool;
- guessed order, customer and product IDs, B's idempotency key and B's cursor;
- resources and prompts, with guessed `notes://` and other URIs;
- KV keys;
- queries with the WHERE clause removed, in both databases;
- switching to B: a token naming B, an edited token, and the picker;
- access after removal.

**All 18 passed, and nothing of B's reached A.** The full table is in TENANCY.md, section 5. It runs with `npm test`, and it skips (not passes) on a machine without the two dev databases.

**Full suite after prompt 7 (`npm test`):** 157 of 157 passed in 16 files (about 17 minutes), with nothing skipped. The typecheck is clean.

> 🍽️ We sent a waiter from branch A to try every door of branch B's kitchen: the front door, the back door, a guessed key, a copied key card, even shouting an order with no table number. Every door stayed shut.
>
> Roman Urdu: Company A ne company B tak pohanchne ki har koshish ki, aur har koshish nakaam rahi.

## Deployment and client tests (prompt 8)

**Deployed** on 2026-12-07 as `learn-mcp-step-07` (version `6d22f49e`), with bindings `SETTINGS` (KV), `DB` (D1), `HYPERDRIVE` (step-07) and `HYPERDRIVE_ENTERPRISE` (enterprise production).
- **Secret:** `BETTER_AUTH_SECRET` is a new random value, made only for production. It went from a temporary file straight into `wrangler deploy --secrets-file`, and the file was deleted. It was never printed and is not the local one.
- **Remote D1:** no migrations pending.
- **Neon:** migrations 0001–0010 are on both graded databases.

**Smoke test:**
- `GET /` answers.
- `POST /mcp` with no token returns 401 with `WWW-Authenticate` pointing at the protected-resource metadata.
- Both discovery documents, `/sign-in`, `/consent`, `/select-company` and `/accept-invitation` return 200.

**Test accounts** (no email is ever sent, so these addresses only need to be unique):

| Account | Company | Tier | Role |
| --- | --- | --- | --- |
| Owner A | Company A (its personal company) | shared (`step-07`) | admin |
| Owner B | Company B (its personal company) | dedicated (enterprise production) | admin |
| Member M | Company A, by invitation; also its own personal company | shared | member in A, admin in its own |

**Client results (2026-12-07):**

| Client | User | What I asked | Result | Screenshot |
| --- | --- | --- | --- | --- |
| ChatGPT | Owner B (Company B) | "Who am I?" | ✅ Owner B, admin of Company B, **dedicated** tier | `chatgpt-whoami.png` |
| ChatGPT | Owner B | "Create an order for C001: 1 of P001" | ✅ SO-0142 created, in the enterprise database (Company B is dedicated) | `chatgpt-create.png` |
| ChatGPT | Owner B | "List my recent orders" | ✅ 142 orders, SO-0142 on top: only Company B's data | `chatgpt.png` |
| ChatGPT | Owner B | "What are our company settings?" | ✅ "not set yet": Owner A's PKR / July / 50,000 are not visible | `chatgpt-settings-isolated.png` |
| ChatGPT | Owner B | Asked for Owner A's company settings | ✅ refused: the model says this connection acts only for Company B, and to reconnect and pick that company to work there | `chatgpt-cross-company-refused.png` |
| Claude | Owner A (Company A) | "Who am I?" | ✅ Owner A, admin of Company A, **shared** tier | `claude-whoami.png` |
| Claude | Owner A | "List my recent orders" | ✅ 141 orders, top is SO-0141: Company B's new SO-0142 does not appear | `claude.png` |
| Claude | Owner A | "Set PKR, fiscal year July, threshold 50,000" | ✅ saved, as admin | `claude-settings.png` |
| Claude | Owner A | "Show me order SO-0142" (Company B's order) | ✅ refused: no such order in Company A | `claude-cross-company-refused.png` |

**What this shows:** two users in two companies, on two databases (shared `step-07` and the enterprise project), each saw only their own data. The same order number, SO-0142, existed for B and not for A. Cross-company requests were refused in **both clients**: Company B's order in Claude, and Company A's settings in ChatGPT.

**Not tested in the clients (skipped for time):**
- **Member M**, so the company picker on the deployed server was **not checked**. That includes picking each company in turn, and whether the picker loops once deployed, as the README warns.
- A **member** being refused a settings change.
- **Removal**.

These are covered only by the automated tests:
- `test/company-admin.test.ts`: the picker gives a token for the chosen company and goes on to consent without looping, a member is refused settings changes, and a removed member gets 403;
- `test/tenancy/cross-tenant.test.ts`.

Those run locally in the Workers runtime, not against the deployed Worker, so the deployed picker remains an open risk.

**Also not done:**
- I didn't take Neon SQL-editor screenshots of `select org_id, count(*) from orders group by org_id` on each database. The tier shown by `whoami` (dedicated for B, shared for A) and the cross-tenant suite are the evidence of which database each company used.

## Reflection

- **What I learned:** How one MCP server can serve many companies safely: shared companies use one database with row-level security, and an enterprise company gets its own Neon database, while the tools don't need to know the difference.
- **What was hard, and how I got past it:** Managing two users and two companies at the same time (signing up, clearing cookies, seeding the right company in the right database). I got past it by doing one step at a time and checking each user with whoami before testing.
- **What I will learn next on my own:** How to invite a member into two companies and test the company picker on the deployed server, since I skipped that test this time.
