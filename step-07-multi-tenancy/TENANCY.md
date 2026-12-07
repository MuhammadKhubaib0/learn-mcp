# TENANCY.md: how Stockroom keeps its companies apart

The decision record for step 07. It says which isolation model each kind of customer gets and why. It also lists every place the server touches company data, and how each one gets the company. Test results are added at prompt 7.

**Sources:**
- book lessons 18.9, 18.10, 18.12, 18.14, 19.7, 19.9, 19.11 and 19.12, and field-guide checklists F7 (data) and F9 (sign-in);
- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy) (updated 2026-10-09);
- Neon's plans page (updated 2026-12-01).

## 1. The three models, with a simple example

Stockroom's customers are like families who need somewhere to keep their things.

| Model | The example | In Postgres |
| --- | --- | --- |
| **Shared schema with row-level security** (pool) | One big **apartment building** with one set of corridors. Every flat's door has a lock (row-level security) that opens only for the family named on the key card (`app.tenant_id`). | One set of tables. Every row has `org_id`, and a forced policy shows a transaction only the rows of the company it set. |
| **Schema per tenant** (bridge) | The same building, but each family gets **its own floor**, with the stairwell door set to their floor. If the lift is set to the wrong floor, you walk into someone else's home. | One database with a schema per company (`acme.orders`, `bravo.orders`). The connection's `search_path` decides which company you see. |
| **Database or Neon project per tenant** (silo) | Each family gets **its own house** on its own plot, with its own electricity meter. | A separate database, or a whole Neon project with its own compute, region and backups. The connection string decides the company. |

**One example run through all three.** Madina Traders (a small distributor) and Bravo Retail (a large chain) each ask "show my orders":

- **Pool:** both queries hit the same `orders` table. The tool sets `app.tenant_id = madina` for one transaction, and the policy hides Bravo's rows, **even if the tool forgot `WHERE org_id = $1`**.
- **Bridge:** Madina's connection uses `search_path = madina`. If a code path forgets to set it, or a pooled connection keeps the last one, Madina reads Bravo's floor. Nothing in the database stops that.
- **Silo:** Bravo's queries go to Bravo's own database. Madina's connection can't even reach it. The risk moves to **routing**: sending Madina's query down Bravo's connection string is the one mistake left.

> 🍽️ **Restaurant version:** the pool is one dining hall where the waiter serves only the dishes on your table's slip. The bridge is a private room per family, but it's the waiter who has to remember which room is yours. The silo is a separate restaurant for the big customer, with its own kitchen and its own bill.

## 2. Comparison

| | Shared schema + RLS (pool) | Schema per tenant (bridge) | Database / Neon project per tenant (silo) |
| --- | --- | --- | --- |
| **Isolation** | The **database** is the guard: forced policies on every table. A forgotten `WHERE` still returns only the current company (19.7). It does depend on the company being set per transaction, never per connection (19.9). | The guard is a **connection setting** (`search_path`). A forgotten setting or a leftover pooled one reads another company. Neon calls this an added risk. | Strongest. Nothing is shared: separate data, compute and backups. The remaining risk is a routing bug in our code. |
| **Cost per extra company** | A few rows. Essentially free. | A set of tables. Cheap, but thousands of schemas strain the system catalog. | A database or project. On Neon's Free plan: up to **100 projects**, each with 100 CU-hours a month and 1 GB, but only **20 GB across the account**. Idle projects scale to zero. Paid plans add per-project cost. |
| **Migrations** | **One** run of `db/migrations/` changes every company at once. | One run **per schema**. Drift creeps in when a run fails halfway. | One run **per database**. It needs a script that applies every pending file to every tenant database and stops on a checksum mismatch. Neon's guide automates this per project from CI. |
| **Noisy neighbours** | One company's heavy import slows the others: they share compute. Fixed with per-company limits (book rule 5, step 11), then a move to a silo. | Same as the pool: one shared compute. | None between tenants: each project has its own compute that scales on its own. |
| **Backups and restore** | Restore is all or nothing. Rolling one company back means a row-level export and reload, filtered by `org_id`. | Copy or drop one schema. Neon says this limits point-in-time restore. | **Per-customer point-in-time restore**, without touching anyone else (Neon). On Free, the restore window is 6 hours, so a real enterprise customer would be on a paid plan. |
| **Compliance and residency** | Every company's data sits in one region (ours: `ap-southeast-1`). That's hard to satisfy "our data must stay in country X". | Same region as the pool. | **Each project can be in its own region**, with a clean "export everything" and "delete everything" for one customer. It also answers a contract that says "our data must not share a database". |
| **Export and offboarding** | `org_id`-filtered export through the same policies, then delete by `org_id` and prove zero rows remain (19.11). | Dump or drop one schema. | Dump or delete one project. |
| **Operations** | Simplest: one Hyperdrive config, one connection string and one set of tests. | No simpler than separate databases (Neon). | One Hyperdrive config and one connector password **per tenant database**, a tenants catalog, and migrations across all of them. |

## 3. Decision

**Most companies (the "shared" tier): shared schema with forced row-level security.** This is what steps 05 and 06 already built on the `step-07` branch. It's the cheapest, migrates in one run, and the database itself is the second guard behind every tool's `org_id = $1` (19.7, 19.9). Small distributors sign up in seconds and cost a few rows each.

**Large customers who need it (the "enterprise" tier): a dedicated Neon project.** Not a schema, and not a branch.
- Neon's guide recommends a **project per customer**, not a branch per customer. A branch also counts against our 10-branch limit, while the Free plan allows 100 projects.
- A project gives the customer its own compute (no noisy neighbour), its own region, its own point-in-time restore and its own bill. Those are exactly the reasons a large retailer gives (Stockroom's ask: "its own database").
- **We rule out schema per tenant:** its guard is a connection setting, which is the very mistake lesson 19.9 shows leaking, and Neon doesn't recommend it for SaaS.

**Rules that make the two tiers safe:**
1. **One tenant router, and tools never know the tier.** Tools call `forTenant(ctx, mode, work)` as they do now. Only the router chooses the shared `HYPERDRIVE` binding or the enterprise company's own Hyperdrive binding (for example `HYPERDRIVE_ENTERPRISE_<name>`), based on the company's row in a `tenants` catalog.
2. **The dedicated database keeps `org_id` and forced row-level security too.** It gets the same numbered migrations (0001 onward), the same `stockroom_app` connector role without `BYPASSRLS`, and the company set per transaction. So a routing bug that sends company A's query into B's database still finds no A rows. The policy is the second wall in both tiers.
3. **Same migrations everywhere, by script.** A `db:migrate:all` script applies pending files to the shared branch and to every dedicated project in one run, and refuses to continue if any database's checksums disagree. That's practice question 6's lesson: no database ends up behind.
4. **A company moves tiers only for a reason we can write down** (18.9, 19.7): a contract that requires its own database, data residency, or load that slows others. The reason goes in the `tenants` row (`tier`, `reason`).
5. **Where the catalog lives:** a `tenants` table (`org_id`, `tier`, `database_binding`, `reason`, `updated_at`, migration 0009) in the shared database, under the same forced policy. The router sets the company and reads **its own row only**; the connector can only read it, and only the operator script (`npm run db:tier`) writes it. **Changed in prompt 4:** a company with **no row is on the shared tier**, not refused. Every company that signs up starts on the shared plan, and nothing has to be written for it. This is still safe: a dedicated company whose row went missing would land in the shared database, where it has **no rows**, so it would see an empty company and never someone else's data. A row naming a binding the Worker doesn't have is refused, never sent to the shared database. If the catalog can't be read, the request gets **503**, never a guess. (19.11's "no shared default" is about settings, which come in prompt 5.)
6. **Sign-in stays shared.** Every company's users, members and tokens stay in the one D1 auth database (`learn-mcp-step-07-auth`), and the company comes only from the verified token. Per-company single sign-on (optional prompt 6) is skipped in this step.

**What we give up:** the enterprise tier costs a second Hyperdrive config, a second connector password and a slower migration run per enterprise company. The Free plan's 20 GB account cap and 6-hour restore window make it a demo of the design, not a production enterprise offer.

## 4. Every place this server touches company data, and how each gets the tenant

**Where the company comes from (the same for all):**
1. The verified token's claim `https://stockroom.example/org_id` is set at consent from the session's active company (`src/auth-options.ts`).
2. `identityFromClaims` (`src/identity.ts`) then re-reads the person's membership and role from D1 **on every request**. A non-member is refused with 403. **Today a token without the claim also gets 403.** F9 item 4 says 401 (the token is incomplete, so sign in again), so prompt 3 changes it.
3. Tools get it through `identityOf(ctx)`.
4. No tool takes an `org_id` or `user_id` input.

The tenant module from prompt 3 will wrap this into one `Tenant` object (`{ orgId, userId, role, tier, requestId }`), resolved once per request.

| # | Place | What it touches | How it gets the company today | Plan in step 07 |
| --- | --- | --- | --- | --- |
| 1 | `whoami` | D1: user, company name, role | `identityOf(ctx)` → `identityNames` | Read from the tenant context; also return `tier` (no IDs as input). |
| 2 | `describe_schema` | Neon: row counts per table | `forTenant` (company set per transaction) and `org_id = $1` | Unchanged for tools: `forTenant` goes through the router. |
| 3 | `answer_business_question` | Neon: 10 fixed questions | `forTenant` and `org_id = $1` | Through the router. |
| 4 | `compare_designs` | Neon: flat vs normalized tables | `forTenant` and `org_id = $1` | Through the router. |
| 5 | `list_orders` | Neon: orders, paged by cursor | `forTenant`. The **cursor holds a filter fingerprint but not the company or person.** | Through the router, and **bind the cursor to `orgId` and `userId`** (book rule 4): a cursor made for another company or person is refused, and the user restarts at page one. |
| 6 | `get_sales_summary` | Neon: grouped totals | `forTenant` and `org_id = $1` | Through the router. Later, the "sales threshold" comes from the company's settings. |
| 7 | `create_order` | Neon: writes orders and items | `forTenant` (write mode), the advisory lock keyed by company, and `created_by` from the token | Through the router. The lock and the idempotency key are already per company. |
| 8 | `list_company_members` | D1: `member` and `user` | `identityOf(ctx).orgId`; the role is checked as admin | Same, from the tenant context. |
| 9 | **New:** `list_my_companies` | D1: the user's memberships | ✅ prompt 5: `userId` from the token | Lists only the caller's own memberships and tells them to **reconnect** to switch. No switch tool, and no ID input. |
| 10 | **New:** `get_company_settings` / `update_company_settings` | Neon `company_settings` (RLS, migration 0010), cached in **KV** | ✅ prompt 5: `forTenant`, and `tenantKey(tenant, "settings")` | Stored per company under RLS. Cached at `tenantKey(ctx, "settings")` = `org:<orgId>:settings`, and the cache is cleared on update. The update is admin-only. A missing row is a clear error, never a default from another company. |
| 11 | **New:** `invite_member` / `remove_member` | D1 through Better Auth's adapter | ✅ prompt 5: `tenant.orgId`, admin role checked in the tool; people named by email | Admin-only, inside the tenant context. A removed member fails on their next call, because membership is re-read every request. |
| 12 | **Resources** | | **None registered.** The step 3 `notes://` resources didn't carry over to the sales server. | Any future resource uses the tenant context, never a company in its URI. The cross-tenant suite still tries a guessed URI to prove it is refused. |
| 13 | **Prompts** | | **None registered.** | The same rule if one is ever added. |
| 14 | **KV** | | ✅ prompt 5: binding `SETTINGS`; the only key is `org:<orgId>:settings` | New namespace `learn-mcp-step-07-settings` (prompt 5). **Every key is built only by `tenantKey()`**, so there are no hand-written key strings. |
| 15 | **Durable Objects, queues, Workflows, tasks, events** | | Not yet (steps 11 to 15) | `tenantObjectName(ctx)` = `org:<orgId>:user:<userId>`, and a `TenantEnvelope { orgId, userId, requestId }` that the handler re-checks against current membership before each write. |
| 16 | **Logs** | Worker logs | `database_error` names `orgId` and the tool. **`storage_error` in `list_company_members` names neither company nor person**, and `src/db.ts` logs a Neon error with no tenant. | **One line per tool call** (book rule 6): `orgId`, `userId`, `clientId`, `tool`, outcome and duration. Never the token, the inputs or any rows. Error lines carry the same fields. Calls refused before the token check write no tenant. |
| 17 | **Sign-in and consent** | D1: session, active company, token claims | ✅ prompt 5: `/select-company` for anyone in two or more companies (see below). | A person in two companies needs a **company picker** listing only their memberships before consent. Better Auth re-checks membership, and the README warns that a picker can loop once deployed. (Prompt 5 or 8.) |
| 18 | **Operator scripts** | Neon, as the owner | `scripts/seed.ts --org`, `migrate.ts` (no company) | These are operator tools, never reachable from the server. The seed keeps setting the company per transaction, and `db:migrate:all` will cover every tenant database. |
| 19 | **Rate limits** | | None | Per company, with a smaller per-person limit inside it (book rule 5). That's in step 11 (Durable Objects), and the names come from the tenant helpers. |

**Gaps this list found:**
- ✅ **Fixed in prompt 3:** the cursor is now bound to the company and person (version 2).
- ✅ **Fixed in prompt 3:** every error log carries the company: `database_error`, `storage_error`, `neon_connect_failed` and `neon_client_error`.
- ✅ **Fixed in prompt 3:** one `tool_call` log line per call.
- ✅ **Fixed in prompt 3:** a token without the company claim gets 401.
- ✅ **Fixed in prompt 4:** `tier` comes from the tenants catalog through the router.
- ✅ **Fixed in prompt 5:** a person in two or more companies picks one on `/select-company` before consent. **Not yet checked on the deployed server:** I skipped the two-company client test in prompt 8 for time, so the deployed picker (and the loop the README warns about) is an open risk. The automated tests cover it locally only.
- ⏳ `get_sales_summary` doesn't use the company's sales threshold yet; the settings exist now for a later step to use.

### Company settings, the picker and invitations (prompt 5)

**Settings: no shared default.** A company's settings are one row in `company_settings`, under the same forced policy as every company table, in whichever database the router picks for it. A company with no row is told "not set yet; an admin can set them", never given another company's values or a built-in default (book lesson 19.11).

**The cache.** `get_company_settings` reads Workers KV first, at `tenantKey(tenant, "settings")` = `org:<orgId>:settings`. On a miss it reads Neon and keeps a copy for **60 seconds** (KV's minimum). The cached value also holds its `orgId`, and a value naming another company is thrown away. `update_company_settings` writes Neon first, then deletes the key. **Staleness limit:** KV is eventually consistent across Cloudflare's locations, and a read that raced an update can put the old row back, so another location may show the old settings for up to about a minute. That's acceptable for a currency or a threshold; it would not be for permissions, which is why roles are never cached.

**The company picker.** Better Auth's `postLogin` step sends anyone in two or more companies (or whose session points at a company they've left) to `/select-company`. The page sets the session's active company with Better Auth's own endpoint, which checks membership, then continues the signed flow. To stop a loop, `shouldRedirect` always returns false on that continuation; because a continuation proves nothing by itself, `consentReferenceId` checks membership of the chosen company again before any token is minted. The token then speaks for that one company, and switching means reconnecting.

**Invitations: the limit.** Better Auth's organization endpoints need a signed-in browser session, not the connector's OAuth token, so `invite_member` and `remove_member` write the `invitation` and `member` tables through Better Auth's adapter, always in `tenant.orgId`, after checking the caller's admin role themselves. The invitee accepts on `/accept-invitation`, signed in, through Better Auth's own `accept-invitation` endpoint, with `requireEmailVerificationOnInvitation: true`. That endpoint accepts only when the signed-in user's email **matches the invitation exactly and is verified**.

- **This server sends no email.** There is no verification email and no invitation email. The admin passes the link on by hand.
- **So nobody's email is verified by the server.** An operator must mark an invitee's email verified after checking it outside the app (for example, a phone call), with `npx.cmd wrangler d1 execute learn-mcp-step-07-auth --remote --command "update user set emailVerified = 1 where email = '<email>'"`. Until then the invitee sees "verify your email" and can't join.
- **Why not skip the check?** Without it, anyone who signs up with someone else's email address (nothing proves they own it) and gets hold of the link could join the company. The verified-email rule closes that gap, at the cost of a manual step until a later step adds email.
- **The link is not the secret.** It only names the invitation; the matching verified email is what grants access. Invitations expire after 48 hours, and inviting the same email again renews the same invitation instead of making a second one.

**Removal.** `remove_member` deletes the member row in the caller's company. The removed person's token still verifies, but `resolveTenant` re-reads membership on every request, so their very next call gets **403**. An admin can't remove themselves, and the last admin can't be removed.

## 5. Test results

**The cross-tenant suite** ([test/tenancy/cross-tenant.test.ts](test/tenancy/cross-tenant.test.ts), set-up in [test/tenancy/fixtures.ts](test/tenancy/fixtures.ts)) runs with `npm test`. It needs both dev databases; without them it **skips** rather than pass by testing nothing.

**The two companies:**
- **A (shared tier):** no catalog row, so the router uses the shared `step-07-dev` branch. Its data is a copy of the demo company (141 orders).
- **B (dedicated tier):** its catalog row names `HYPERDRIVE_ENTERPRISE`, so its data lives only in the enterprise project's dev branch. Every name in it says "Bravo Only", and its IDs (`C9001`, `P9001`, `SO-9001`, `SO-9002`) and idempotency key don't exist in A. B also sets its own settings (EUR).

Every test acts as A and tries to reach B. "Leaked" means any of B's names, IDs, key, email or company ID in A's answer.

| # | Door | What A tried | Result |
| --- | --- | --- | --- |
| 0 | Set-up | B really is dedicated with 2 orders; A really is shared with 141 | ✅ real, so the suite can't pass on empty data |
| 1 | Every tool | `whoami`, `describe_schema`, `list_orders`, `list_company_members`, `list_my_companies`, `get_company_settings`, all 10 questions, all 5 comparisons, all 3 groupings | ✅ no leak; A's counts are A's own (141 orders) |
| 2a | Guessed IDs | `list_orders` with B's customer and product IDs | ✅ 0 matching |
| 2b | Guessed IDs in a write | `create_order` with B's customer, then B's product | ✅ "No customer/product … in your company"; B's order count unchanged |
| 2c | B's idempotency key | `create_order` with B's key | ✅ made A's own new order (SO-0142), never returned B's |
| 2d | B's cursor | `list_orders` with a cursor B was given | ✅ refused ("made for a different list") |
| 2e | Company field | `org_id`, `orgId`, `company_id`, `tenant_id`, `user_id` naming B | ✅ "Unknown field(s)", nothing run |
| 3 | Resources and prompts | `resources/list`, `resources/templates/list`, `prompts/list`; `resources/read` of guessed `notes://<B>/…`, `stockroom://org/<B>/settings`, `stockroom://orders/SO-9001`, `kv://org:<B>:settings`; `prompts/get` | ✅ none registered: lists are errors or empty, every read is an error, no leak |
| 4a | KV key building | `tenantKey(A, "x:org:<B>")` and similar crafted parts | ✅ throws; A's and B's keys and Durable Object names always differ |
| 4b | B's cached settings | read with B's cache entry filled, then with B's value planted under A's own key | ✅ "not set yet" both times; the planted value is thrown away (it names B) |
| 4c | Settings writes | A changes its own settings | ✅ B's are unchanged, and live only in B's dedicated database |
| 5a | WHERE removed | `select distinct org_id from <table>` with no WHERE, as A's connector, on 8 tables in **both** databases | ✅ only A's rows; 0 of B's 2 orders in the enterprise database |
| 5b | Writes without WHERE | `update company_settings` with no WHERE; `update orders`; `insert` rows for B into `orders` and `company_settings`; `delete from orders` | ✅ the update touched only A's row; orders update and delete are "permission denied"; inserts for B break the policy; B still has 2 orders |
| 5c | No company set | the connector queries with `app.tenant_id` unset | ✅ 0 rows |
| 6a | A token naming B | `resolveTenant` for A's user with B's company | ✅ 403 |
| 6b | An edited token | A's real token with the company changed to B, signature kept | ✅ 401 (signature fails) |
| 6c | The picker | `set-active` to B from A's browser session | ✅ 403; reconnecting gives A again |
| 6d | Admin tools | A's admin runs `remove_member` on B's admin, then `invite_member` | ✅ "isn't a member of your company"; B's admin untouched; the invitation is for A only |
| 7 | After removal | X joins B properly (invited, verified, accepted, picks B) and sees B's data; B removes X | ✅ X's still-valid token gets **403** on `whoami`, `list_orders`, `get_company_settings` and `list_my_companies`; reconnecting gives X their own company, never B |

**Result on 2026-12-07:** 18 of 18 passed (about 4 minutes), against `step-07-dev` and the enterprise project's dev branch. **No attempt reached company B.**

**Bugs this found:** none in the server. The first run had 4 failures, all in the tests: a wrong table name (`orders` instead of `public.orders`), a helper bug, and two "leaks" that were only A's own guessed IDs repeated back to A ("No customer C9001 in your company"). The leak check now allows IDs the caller itself sent. Three tests also needed longer time limits for their many live database calls.

