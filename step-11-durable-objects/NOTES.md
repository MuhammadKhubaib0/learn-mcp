# Step 11 notes: Per-User State with Durable Objects

**Live server:** https://learn-mcp-step-11.khubaibmuhammad464.workers.dev/mcp (version da9ced6e, deployed 2026-12-11, on the second Cloudflare account)

**Defence video:** not needed: step 11 is not a milestone step (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup (prompt 1: copying step 10)

**Copied from step 10 (127 files):**
- source and config only: `src/`, `test/`, `scripts/`, `skills/`, `widgets/` (without `dist/`), `db/` (migrations 0001–0013), `migrations/` (D1), `policies/`, `evals/`;
- the config files: `package.json`, lockfile, `.npmrc`, `.gitignore`, `.dev.vars.example`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `worker-configuration.d.ts`, `auth.schema.ts`.

Not copied: `.dev.vars*`, `node_modules/`, `.wrangler/`, `widgets/dist/`, `*.generated.ts`, and step 10's `NOTES.md`, `README.md` and screenshots. This step's `README.md` is unchanged.

**Renamed from step 10 to step 11:**
- the Worker and package name (`learn-mcp-step-11`), the server name, `server: learn-mcp-step-11` in both skills and in the playbook template;
- the D1 name `learn-mcp-step-11-auth`, the KV name `learn-mcp-step-11-settings`, and the Hyperdrive names;
- every `:step-10` npm script (now `:step-11`, reading `.dev.vars.step-11`), and `step-10-dev` (now `step-11-dev`) in tests and comments.

Comments that record history ("migration 0013, step 10") stay as they are.

**A second Cloudflare account from this step on.** The first account has 9 of 10 Hyperdrive configs (step 10's NOTES.md), and step 11 needs two more. So:
- `wrangler.jsonc` sets `account_id` to the new account (`b27bd3a5b4938633a03e8928a0c6a13d`), so a deploy while Wrangler is logged into the old account fails instead of landing there;
- `BETTER_AUTH_URL` is `https://learn-mcp-step-11.khubaibmuhammad464.workers.dev`;
- `compatibility_date` is `2026-12-10` (today in UTC);
- the D1, KV and Hyperdrive IDs are placeholders (all zeros, marked PLACEHOLDER) until the new account's resources are created, so step 11 can never reach step 10's resources.

Steps 1 to 10 have no `account_id`, so they deploy to whichever account Wrangler is logged into. To redeploy one, log out and back in to the old account, and check with `npx.cmd wrangler whoami` first.

**Workers AI for the scripts.** I'm reusing step 10's `.dev.vars.ai` (the old account's Workers AI token) for the embed scripts, copied by hand. They only call `@cf/baai/bge-m3` to make vectors, and the same model gives the same vectors on either account. The deployed Worker uses the new account's own `AI` binding, which needs no token.

**Checks so far:**
- `npm install` passed, and so did `npm run build` (widgets and 2 skills) and the typecheck (`tsc` and `tsc -p widgets`).
- `server-per-request.test.ts` failed 2 of 2, with `expected 503 to be 200` ("The sales database can't be reached just now"). Step 11 has no `.dev.vars` yet, so `vitest.config.ts` uses its placeholder string, which never connects. I'll rerun it once the `step-11-dev` branches and the env files exist.

**Neon branches** (I created them in the Neon console, auto-delete set to Never):

| Project | Branch | Parent | Endpoint |
| --- | --- | --- | --- |
| learn-mcp | `step-11` (graded) | `step-10` | `ep-proud-hall-bighy00m` |
| learn-mcp | `step-11-dev` (tests) | `step-11` | `ep-cold-snow-bir9l64o` |
| learn-mcp-enterprise | `step-11` (graded) | `step-10` | `ep-solitary-sea-bibp3x0b` |
| learn-mcp-enterprise | `step-11-dev` (tests) | `step-11` | `ep-shiny-mountain-bievl3sv` |

**Endpoint checks** (read-only, before changing anything). All four:
- are owner strings on a direct (not pooled) connection;
- have migrations 0001–0013 and pgvector 0.8.7;
- have `stockroom_app` without `BYPASSRLS` or superuser;
- have the same data as their `step-10` parent (orders/customers/policy passages per company): on the shared branches, step 10's Company A 142/13/16 and its playbook; on the enterprise branches, step 10's Company B 142/13/14.

The shared graded endpoint, `ep-proud-hall-bighy00m`, matched none of the earlier endpoints, with exactly step 10's data. Both graded strings had `sslmode=require`; I changed them to `verify-full`, as `.dev.vars.example` asks (pg treats them the same today, but warns).

**Connector passwords.** A new `stockroom_app` password on all four branches. The scripts wrote the strings into `.dev.vars` and `.dev.vars.step-11` without showing them. Each branch has its own password, so step 10's branches and its deployed Hyperdrive are unchanged.

**New account's resources** (account `b27bd3a5b4938633a03e8928a0c6a13d`):

| Resource | Name | ID |
| --- | --- | --- |
| D1 (sign-in) | `learn-mcp-step-11-auth` (WEUR) | `e2dab90b-2c64-4c51-8098-6a414c8a44e8` |
| KV | `learn-mcp-step-11-settings` | `20694a8807584c24b3fd26a89adc6efb` |
| Hyperdrive, shared tier | `learn-mcp-step-11` | `8ba797c77e8445378c35d8a344dba5e5`, caching off, `stockroom_app` on `ep-proud-hall-bighy00m` |
| Hyperdrive, enterprise tier | `learn-mcp-step-11-enterprise` | `277caa8fa65b4e11b041b585d19c9420`, caching off, `stockroom_app` on `ep-solitary-sea-bibp3x0b` |

- **D1:** the auth migration `0001_better_auth.sql` is applied to the remote database.
- **Hyperdrive:** `wrangler hyperdrive get` confirms each origin, user and `caching.disabled: true`.
- **`wrangler.jsonc`:** now holds these IDs, and no placeholder is left.
- **The new account now uses** 1 of 10 D1 databases, 2 of 10 Hyperdrive configs and 1 KV namespace.

**Neon branch counts:** learn-mcp now has 10 of 10 (production, step-05 to step-11, step-10-dev, step-11-dev). Step 12 will need room: `step-10-dev` can go once step 10 is graded.

**Update:** I'm deleting `step-10-dev` in both Neon projects (no deployed server uses it). After that, learn-mcp has 9 of 10 branches, which leaves room for step 12's branch. Claude didn't check this in Neon.

**Checks after setup:**
- `npm run typecheck` (the build, `wrangler types`, `tsc` and `tsc -p widgets`) passed.
- `worker-configuration.d.ts` holds no value from the env files.
- `server-per-request.test.ts` now passes 2/2 against `step-11-dev`; it failed on 503 before the env files existed.

## Prompts 3 and 4: the UserState Durable Object and the draft-order tools

**Binding.** `wrangler.jsonc` has the `USER_STATE` binding and the new declarative `"exports": { "UserState": { "type": "durable-object", "storage": "sqlite" } }`. There's no `migrations` array.
- **Miniflare accepts `exports`.** A test made a draft through the binding under the Vitest plugin, and it passed. The plugin's code marks a class as SQLite-backed when `storage` is `"sqlite"`, so the tests use the same storage type as the Free plan.
- **Deploy check:** `wrangler types` and `wrangler deploy --dry-run` both show `env.USER_STATE (UserState)`.
- **The class** is exported from `src/index.ts`, the same Worker that serves `/mcp`.

**The object** (`src/user-state.ts`):
- **One object per person per company,** named `org:<orgId>:user:<userId>` with `tenantObjectName`.
- **The only way in** is `userState(env, tenant)`. It takes the tenant context from the verified token, never a string, so no tool input can pick an object.
- **The owner guard:** the first write records the company and user. A call for anyone else is refused, both when the object was reached by name and when it was reached by ID. A refusal throws, because it can only come from a bug of ours.
- **The draft holds only product IDs and quantities.** Names and prices are read from Neon each time.
- **A fixable refusal is returned, not thrown.** "More than 20 lines" comes back as `{ ok: false, message }`, because an error's type doesn't survive the RPC call from the Worker to the object.

**The tools.** None accepts a company, user, draft ID or price.

| Tool | readOnly | destructive | idempotent | Why |
| --- | --- | --- | --- | --- |
| `add_to_draft` | false | false | true | It changes only my unsubmitted draft. A product already in the draft gets the new quantity (set, not added). |
| `view_draft` | true | false | true | Today's list prices, an estimated total, and any customer or product no longer in the company. |
| `clear_draft` | false | true | true | It deletes the draft. The description says to confirm first. |
| `submit_draft` | false | false | true | See below. |

`submit_draft` works like this:
- It calls the same `createOrder()` as `create_order`, so the order is charged the price in the database at that moment.
- The draft's ID is the idempotency key, so a retry returns the same order.
- It clears the draft only after the order is saved, and only if the draft is still the same one.

**Tests:**
- `user-state.test.ts` (no database):
  - the same user ID in two companies gets two objects, and their drafts never mix;
  - the owner guard refuses a wrong company or user, both by name and by ID;
  - quantities are set, not added, and lines keep their order;
  - the line limit refuses without changing anything;
  - clearing by draft ID clears only that draft.
- `drafts.test.ts` (live, step-11-dev):
  - one person in two companies (same user ID, two tokens) has two separate drafts;
  - another company's product gets the same "not found" as an ID nobody has;
  - extra fields (a price, a draft ID, a company, a user) are refused;
  - the order is charged the database price at submit time, even after a price change;
  - submitting the same draft again returns the same order, with no second order.
- `tenant.test.ts`: the four tools are added to its list of every tool.
- **Result:** the three files passed 28/28 with no retry. The log had one `neon_connect_failed` on a first connect, which the code's own connect retry handled.
- **The three "uncaught exception" lines** in that log are the owner-guard refusals the test causes on purpose. The tests catch them with `try/catch`, because `expect(...).rejects` on an RPC call left Vitest an "unhandled rejection".

**Cross-tenant suite, block 8 (approved).** Company B builds a draft from B's own customer and product. Then:
- A's `view_draft` shows nothing;
- each object's stored owner is its own company and user;
- A can't put B's customer or product into A's draft, and gets the same "not found" as for an ID nobody has;
- A submitting and clearing A's own draft changes neither B's draft nor B's orders.

## Prompts 5 and 6: the rate limit and the clean-up alarm

**Rate limit.** At most 20 write-tool calls per person per company in any minute, kept in that person's `UserState`.
- **Which tools:** `WRITE_TOOLS` in `src/server.ts` lists the nine tools whose `readOnlyHint` is false: `create_order`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`, `add_to_draft`, `clear_draft` and `submit_draft`. A test checks the list against every tool's `readOnlyHint`, so a new write tool can't be left out.
- **Where it's checked:** `withTenant` takes a slot before the tool runs, so before any database work.
- **It's a sliding window.** The object keeps the time of each recent call, not a counter that resets every minute, so 20 calls at 0:59 and 20 more at 1:01 can't both pass.
- **It's exact under load.** The check and the insert are one synchronous step, and the object takes one call at a time, so 21 calls that arrive together get exactly 20 slots.
- **A refused call isn't recorded,** so retrying early never makes the wait longer.
- **The error** is recoverable: "Rate limit: you can make at most 20 changes (write-tool calls) a minute… This call did nothing. Try again in N seconds (retry_after_seconds: N). Tools that only read still work now."
- **The log line** for a refused call has the outcome `limited`.

**Clean-up alarm.** One alarm per object, set for when the last thing stored goes stale: 24 hours after the draft's last change, or one minute after the last write call.
- **When it fires,** it clears a draft untouched for 24 hours (logging `draft_expired`) and drops write calls older than a minute.
- **If nothing is left,** it deletes all storage, alarm included (logging `user_state_deleted`).
- **The tables are now created on the first write, not in the constructor.** That way, a `view_draft` on an empty object stores nothing, and after `deleteAll()` the tables come back on the next write.

**What happens to the object when no requests arrive:**
- After about 10 seconds idle, the runtime evicts the object from memory. It uses no CPU and is billed no duration, and its SQLite storage and alarm stay on disk.
- At the alarm time, the runtime starts a fresh instance (constructor, then `alarm()`) even though no request came.
- Once the alarm has deleted everything, there's no storage and no alarm, so the object costs nothing at all. The next request for the same name starts it again, empty.

**Tests:**
- `user-state.test.ts`:
  - 21 truly simultaneous calls (`Promise.all` of RPC calls) give exactly 20 slots and 1 refusal, with remaining counts 19 to 0, each once;
  - the window slides: at 30 s the wait is 30 s, at 59.999 s it's 1 s, and at exactly 60 s one slot opens;
  - refusals aren't stored;
  - the same user in another company, and another user, aren't limited.
- Alarm tests:
  - a draft backdated 24 hours and a minute is cleared, and storage ends with no tables and no alarm;
  - the next write works again;
  - a recent draft is kept, and its alarm is set again for 24 hours after its last change;
  - write calls alone are deleted a minute later;
  - a read on an empty object stores nothing.
- `rate-limit.test.ts` (through `/mcp`, D1 only):
  - `WRITE_TOOLS` equals the tools with `readOnlyHint: false`, and every tool sets the hint;
  - 21 simultaneous `clear_draft` calls give 20 runs and 1 rate-limit error with `retry_after_seconds`, and one `limited` log line;
  - `view_draft` still works at the limit;
  - another user isn't affected.
- **Result:** the two files passed 14/14 with no retry.

**Live re-run on the final code** (cross-tenant with block 8, drafts, tenant): **45/45**, no leak.
- One test failed its first attempt and passed on retry: cross-tenant "no tool accepts a company, tenant or user field naming B". The exact error was `Test timed out in 15000ms.`
- That test makes 5 `list_orders` calls that input checking refuses before the tool runs, so it touches neither Neon nor a Durable Object. I haven't found why the first attempt was slow.
- The log also had one `neon_connect_failed` ("Connection terminated unexpectedly" after 12 s, first attempt).

## CI (`.github/workflows/step-11-checks.yml`)

The workflow runs `npm ci`, `npm run build`, the typecheck (`tsc` and `tsc -p widgets`), the retrieval question set against its baseline, and `test/user-state.test.ts`. It needs no Cloudflare login, no database and no secrets.

- **My first draft was wrong.** It also ran `rate-limit.test.ts`, because I thought `/mcp` tests need only D1. In a copy of the step with no `.dev.vars*`, its two tests failed on every attempt with "expected 503 to be 200": every `/mcp` request looks up the company's tier in Neon (`routeFor`, in `resolveTenant`), even `tools/list`.
- **The fix:** `rate-limit.test.ts` is now a live test (`describe.skipIf(!ownerLive)`), and CI runs only `user-state.test.ts`. That file proves the limit with 21 truly simultaneous calls, and the alarm, with no database.
- **Rechecked** in a fresh copy with no env files: every CI step passed, `user-state.test.ts` passed 12/12 with no retry, and `rate-limit.test.ts` skipped. The copy was then deleted.

## Prompt 7: the full suite and the deploy

**Full suite, once, every log line kept:** 253/254 tests, 26/27 files, about 36 minutes. No leak message. Both failures were in `test/router.test.ts` (not changed in this step), which had no retries:
- "a dedicated company end to end > answers from its own database with the same tools, and leaves nothing in the shared one": `Error: proxy request failed, cannot connect to the specified address`.
- "the tenants catalog" failed in its `afterAll` clean-up: `Error: Hook timed out in 10000ms.` A read-only check found no `rt-%` rows left in `tenants` on step-11-dev, so the clean-up did finish.
- The log had one `neon_connect_failed` ("Connection terminated unexpectedly" after 12 s).

**`router.test.ts` now gets the same treatment as the other live files** (tests only):
- `retry: LIVE_RETRY` on its three describe blocks;
- a 60 s timeout on the catalog block's `afterAll` (the other block's already had one);
- rerun alone: **8/8, no retry**, no leak.

So every live file has passed on this code.

**The deploy** (version `da9ced6e-0a00-4546-92e5-b9cc3f48e7dc`):
- `wrangler whoami` showed only account `b27bd3a5b4938633a03e8928a0c6a13d` before deploying.
- **The secret:** a new random 32-byte `BETTER_AUTH_SECRET`, written to a temporary file, passed with `--secrets-file`, then deleted. It was never printed, and `wrangler secret list` shows it as `secret_text`.
- **The Durable Object:** Wrangler's "exports reconciliation" said **Created: UserState**, from `exports` alone, with no `migrations` array. The bindings include `env.USER_STATE (UserState)`.
- **The 401 check:** `POST /mcp` without a token returns **401**, with `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`. That document (200) names `…/api/auth` as the authorization server.
- **Companies:** the new sign-in database (`learn-mcp-step-11-auth`) starts empty, so Company A (Claude) and Company B (ChatGPT) get new org IDs when they first sign in. Their data is then loaded on the graded `step-11` branches, in the same order as step 10.

## Companies on the deployed server

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `CBLV5FzIHoMbMwwViyWL0zh9jYieUZdq` | `R00a1OYKq3JprBjUPnWXiRIB5LfU7U3d` |
| Client | Claude | ChatGPT |
| Tier | shared (no catalog row) | **dedicated**, catalog row → `HYPERDRIVE_ENTERPRISE` |
| Database | shared `step-11` (ep-proud-hall) | enterprise `step-11` (ep-solitary-sea) |
| Policies | `standard` | `premium` |
| Data loaded | 13 customers, 14 products, 141 orders, 16 rules, 14 searchable products | 13 customers, 14 products, 141 orders, 14 rules, 14 searchable products |

**Membership check** (deployed D1 `learn-mcp-step-11-auth`, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each company has one admin, and each user belongs to exactly one company.

**Order of loading:**
1. A: `db:seed:step-11` and `embed:step-11 --policies standard`, on the shared `step-11` branch.
2. B: `db:seed:enterprise:step-11` and `embed:enterprise:step-11 --policies premium`, on the enterprise `step-11` branch.
3. Only then, B's catalog row: `set-tier --tier dedicated --binding HYPERDRIVE_ENTERPRISE`, with the reason "Enterprise test company, its own database (step 11)". I ran it with `node --env-file=.dev.vars.step-11 scripts/set-tier.ts`, because the quoted reason breaks `npm.cmd run` on Windows (step 10).
4. `set-tier --show`: B is dedicated, and A has no catalog row, so A is on the shared tier.

**Which company's rows are where** (read-only transaction, as the owner, over all 15 tables with `org_id`):
- **Shared `step-11`:** A has 915 rows: 5 categories, 13 customers, 14 products, 141 orders, 368 order items, 3 policy documents, 16 passages and 355 staging rows. B has only its one `tenants` catalog row, which lives in the shared catalog on purpose.
- **Enterprise `step-11`:** B has 913 rows (the same tables, with 14 passages), and A has none.
- **Rows from earlier steps** (the demo company and the step-10 companies) came with the branch copy. Their org IDs don't exist in step 11's sign-in database, so no step 11 user can reach them. I deleted nothing.

## Live tests: does the deployed rate limit trigger? (version da9ced6e)

**Claude, 25 `add_to_draft` calls asked for "in parallel".** All 25 succeeded and none was limited. To find out why, I watched `wrangler tail`, filtered so it kept only tool, orgId, outcome, timestamp and duration from each `tool_call` line (no headers, URLs or tokens):
- **The calls came one at a time.** They ran from 21:44:57 to 21:46:34 UTC (97.5 s), 3.3 to 4.6 s apart, with one 12.3 s pause after call 15. Each call took 2.0 to 2.5 s on the server, mostly checking IDs and reading prices in Neon.
- **At most 15 calls fell inside any 60-second window** (calls 1 to 15), counted both by end time and by start time (end minus duration). The limit allows 20, so it was right not to trigger.
- **Conclusion:** the client spread the calls out. Nothing shows a bug in the limit. At this pace only about 16 calls fit in a minute, so asking for more calls doesn't help: old calls leave the window as fast as new ones arrive.

**My attempt at a simultaneous burst, through the step 11 connector as Company A** (21 `add_to_draft` calls setting P003 to 25, all sent in one message, with the tail running):
- **This tool path also ran them one at a time.** They ran from 21:49:57 to 21:51:22 UTC (85.7 s between first and last start), 3.6 to 9.6 s apart, at most 14 in any 60-second window. All 21 were `ok`, none `limited`, as expected at that pace.
- **So it doesn't prove the deployed limit,** in either direction. The draft didn't change: P003 stayed at 25.
- **A read still worked:** `view_draft` at 21:51:39 was `ok` (1.3 s) and showed the same draft.

**Where the limit is proven so far:**
- **`test/user-state.test.ts`, in the Workers runtime:** 21 truly simultaneous calls give exactly 20 slots and 1 refusal.
- **`test/rate-limit.test.ts`, through `/mcp` locally:** 21 simultaneous `clear_draft` calls give 20 runs and 1 rate-limit error.

The deployed server runs the same code (version da9ced6e), but a live burst against it still needs a client that really sends the calls at the same moment.

**The live proof: `scripts/rate-limit-burst.ts`** (new in this step; run from the step folder with `node scripts/rate-limit-burst.ts`):
- **How it signs in:** it registers a public OAuth client with PKCE and an `http://127.0.0.1:<port>/callback` loopback callback, then opens the sign-in page in the browser, where the person signs in and clicks Allow. The token stays in memory and is never printed or saved.
- **What it sends:** `whoami`, then 21 `add_to_draft` calls at the same moment (P003 to 25), then `view_draft`.
- **First run refused:** `400 {"error":"invalid_redirect_uri","error_description":"web clients require https redirect URIs on non-loopback hosts: http://127.0.0.1:57800/callback"}`. Better Auth treats a client as "web" unless it says otherwise, and web clients need https. The fix was to register as `application_type: "native"` (RFC 8252), which allows an http loopback callback. Nothing reached `/mcp` in that run.

**Result** (2026-12-10, 22:32 UTC, version da9ced6e):
- **Simultaneous:** all 21 requests were sent within **10 ms** of each other.
- **20 `ok` and 1 limited.** The limited call (call 16) was answered first, in about 1.9 s, because it was refused before any database work. The 20 others were answered between 4.4 and 5.0 s after sending.
- **The limited result, exactly as the tool returned it:** `isError: true`, text "Rate limit: you can make at most 20 changes (write-tool calls) a minute, and you've reached it. This call did nothing. Try again in 60 seconds (retry_after_seconds: 60). Tools that only read still work now." The wait is 60 s because all 20 slots were taken in the same instant.
- **A read still worked:** `view_draft` right after the burst was ok, with P003 at 25.
- **It ran as Company B, not Company A.** `whoami` showed `R00a1OYKq3JprBjUPnWXiRIB5LfU7U3d` (khubiiiii's company, dedicated tier), so the browser's sign-in went through as owner-b. The burst therefore set P003 to 25 in **Company B's** draft, not A's.
- **The tail caught only part of the burst:** `whoami` ok; `add_to_draft` 1 `limited` (118 ms) and 9 `ok` (2.6 to 3.8 s), all for B's org. The other 11 `add_to_draft` lines and the `view_draft` line never came through. The script itself received all 21 answers. So the tail is good for spotting a `limited` line, but it can't be used to count a burst.

## Live tests in Claude and ChatGPT (version da9ced6e)

Company A in Claude, Company B in ChatGPT. Screenshots: `claude.png` and `chatgpt.png` in the step folder, and the step-by-step ones in `screenshots/` (`claude-1` to `claude-11`, `chatgpt-0` to `chatgpt-9`).

| | Claude (Company A, shared) | ChatGPT (Company B, dedicated) |
| --- | --- | --- |
| Draft built over several messages | yes | yes |
| Draft seen again in a new chat | yes | yes |
| Submit without a customer | blocked ("no customer yet") | blocked |
| After setting C003, submitted | **SO-0142**, Rs 129,690 | **SO-0142**, Rs 60,810 |
| Submitting again | no second order ("nothing to submit") | no second order (the order list shows SO-0142 once) |
| 25 "parallel" add_to_draft calls | all ok, none limited (calls 3.3 to 4.6 s apart, at most 15 in any minute) | stopped at ChatGPT's own connector execution limit, not ours |

- **The same order number in both companies,** SO-0142, is expected: each company numbers its own orders, and A and B each had 141 demo orders.
- **Why the second submit made no order:** `submit_draft` clears the draft once the order is saved, so the second call found no draft and said there was nothing to submit. The idempotent replay (the same draft submitted twice returns the same order) wasn't reached live. It's covered by `drafts.test.ts` test 5.
- **Neither model asked me to confirm before `submit_draft`,** although its description says to show the draft with `view_draft` and confirm first. A tool description is guidance the model may skip, not a guarantee. Server-side confirmation (elicitation) is step 16's topic.
- **Where the rate limit is proven:** on the deployed server by `scripts/rate-limit-burst.ts` (21 calls sent within 10 ms: 20 ok, 1 limited, `retry_after_seconds: 60`), and in the tests. Neither chat client sent its calls close enough together to reach it.

## Reflection

I learned that Durable Objects give each user their own small, strongly consistent store, named only from the verified company and user, so a draft order survives between messages and across clients while the /mcp handler stays stateless. The hard part was proving the rate limit live, because Claude and ChatGPT run "parallel" calls one after another; I got past it by reading the timing in wrangler tail and then sending 21 truly simultaneous calls with a small script, which gave 20 allowed and 1 limited. Next I want to learn Cloudflare Queues for background bulk imports in step 12.
