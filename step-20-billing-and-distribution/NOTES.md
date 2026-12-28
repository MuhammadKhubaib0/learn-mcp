**Live server:** https://learn-mcp-step-20.khubaib-mcp.workers.dev/mcp

# Step 20 notes: Billing and Distribution

> **Test payments stop around 5 January 2027.** The Stripe test sandbox's keys last 7 days. After that, a new test purchase fails. Everything else keeps working, and the two companies below stay on Pro until 4 February 2027.

## Prompt 1: the copy from step 19 (27 December)

**One deployed environment,** `learn-mcp-step-20`, as in step 19. Step 19's dashboard evaluation (prompts, scoring script, its test, results and screenshots) stays in step 19.

### Decision: a new free Cloudflare account and two new Neon projects

**Why room was needed.** Hyperdrive allows 10 configs per free account, and both accounts I checked were full: steps 11 to 15 use 10 of 10, and steps 16 to 19 use 10 of 10. Each step needs two. The Neon project learn-mcp-2 also has 10 of 10 branches. Nothing from an earlier step is deleted, because those steps are graded live.

| Option | Cost | Decision |
| --- | --- | --- |
| A new free Cloudflare account for steps 20 and 21 | $0 | **Chosen.** I don't want to pay, and `docs/costs-and-cleanup.md` suggests a further free account |
| Workers Paid on the account for steps 16 to 19 (100 configs) | $5 a month minimum | Not chosen, because of the cost |
| Deleting graded steps' resources | $0 | Ruled out |

**The concern, recorded openly.** Claude recommended Workers Paid. [Cloudflare's terms](https://www.cloudflare.com/terms/) forbid using the services in a way "intended to circumvent Service-specific usage limits, quotas". The bootcamp's guide suggests a second free account, and this is at least my fourth. We don't know how Cloudflare would apply that rule here. The risk is that an account is suspended and its graded servers go offline. If that happens, the fallback is Workers Paid.

**Neon:** two new free projects, `learn-mcp-3` (shared) and `learn-mcp-enterprise-3` (dedicated), which Neon's free plan allows. A branch can't cross projects, so this step starts from empty databases and runs all 19 migrations, instead of branching from step 19.

### Resources

| Resource | Step 20's own | Status |
| --- | --- | --- |
| Cloudflare account | `0fdea6bc…`, `cf` profile `step20`, subdomain `khubaib-mcp` | checked read-only: one account, new and empty before anything was created |
| D1 (sign-in) | `learn-mcp-step-20-auth` (`eedea20c…`) | created, auth migration applied |
| KV (settings) | `learn-mcp-step-20-settings` (`4940836a…`) | created |
| Queues | `learn-mcp-step-20-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` | created |
| Neon, deployed (`step-20`) | `ep-quiet-hat` (shared) and `ep-still-flower` (dedicated) | migrations 0001 to 0019 applied, no rows |
| Neon, local (`step-20-dev`) | `ep-fragrant-sound` (shared) and `ep-gentle-darkness` (dedicated) | migrations 0001 to 0019 applied, no rows |
| Hyperdrive | `learn-mcp-step-20` (`84d64d65…`, `ep-quiet-hat`) and `learn-mcp-step-20-enterprise` (`481c9be7…`, `ep-still-flower`) | created by me; each connects as `stockroom_app`, caching off |
| Rate-limit namespaces | 2001, 2002 | set in the config |

**App role:** `stockroom_app` has its own new random password on each of the four branches, never shown. It logs in on all four and doesn't bypass row-level security.

**Checks on the copy:** typecheck clean; architecture check passed; retrieval question set passed (test embedder); offline tests 20 files, 100 passed, 52 skipped. The skipped tests need a database.

**Database tests:** I started the full suite on my computer against the `step-20-dev` branches and stopped it before it finished, so there is no local result for it. The test evidence for this copy is CI (`.github/workflows/step-20-checks.yml`), which runs every test against its own throwaway Postgres and fails if any test is skipped. CI result: run #1 on `7b8f7b2` is green, `offline` and `database` (28 December). The stopped run may have left test companies on the `step-20-dev` branches. The deployed `step-20` branches weren't used.

## Prompt 2: the plans (approved by me on 28 December)

| Plan | Price a month, per company | Tool calls a month | Stripe fees | Worst hosting cost | Left |
| --- | --- | --- | --- | --- | --- |
| Free | $0 | 100 | $0 | $0.22 | -$0.22 |
| Pro | $19 | 2,000 | $0.98 | $4.44 | $13.58 |
| Team | $49 | 10,000 | $2.06 | $19.47 | $27.47 |

**What 1,000 calls cost,** once on paid hosting: at worst $2.21 for Neon, when every call wakes the database for 5 minutes (0.25 CU at $0.106 a CU-hour, [Neon plans](https://neon.com/docs/introduction/plans)); $0.22 when 10 calls come close together; and about $0.01 for Cloudflare beyond the included amounts ([Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)). A database that never sleeps costs at most $19.35 a month. Stripe's fees are its US rates, [2.9% + 30¢](https://stripe.com/pricing) plus 0.7% for Billing; foreign cards may cost more.

**Said plainly:** hosting costs $0 today, but the free hosting plans can't carry real customers. Cloudflare Free allows 10 ms of CPU a request and this server averaged about 34 to 61 ms (steps 11 to 17); Neon Free allows about 400 awake hours a month, shared by every company on the shared database. Selling needs Workers Paid ($5 a month) and Neon Launch. Fixed costs are then at most about $24.35 a month, which two Pro companies or one Team company cover. A dedicated database adds up to $19.35, so it should only be offered on Team.

**My decisions:**
1. Prices and limits as in the table. A report of 12 months or more counts as 20 calls and asks first. That is a pricing choice, not cost recovery: its real cost is about 1 or 2 calls.
2. At the limit, `get_my_plan`, upgrading, `whoami`, the report and import status tools and `remove_member` still work.
3. A failed renewal gets 7 days' grace, then Free.

**Also part of the plan:** no plan row means Free. Months start at 00:00 UTC on the 1st (05:00 in Karachi). An upgrade applies at once and keeps the calls already used. A cancelled plan runs until the paid period ends.

## Prompt 3: Stripe (28 December, built and tested without a real Stripe account)

**How a payment works:**
1. A sealed link, valid for 30 minutes, opens `/upgrade`. The same person must be signed in there and still be an admin of that company.
2. Their click creates a Checkout session on the server. Its ID is recorded against the company before anyone gets Stripe's address. No company is put in Stripe's metadata.
3. Stripe calls `/stripe/webhook`. A missing, wrong or over 5 minutes old signature gets 400.
4. One database function turns the session ID into its company, and returns nothing else. From there on, everything runs as that company.
5. The event only says "look again": the plan is set from the subscription as Stripe has it now. Each event is processed once, and one older than the last applied change is ignored.

The link has no button in the chat yet: the upgrade tool, usage counting and `get_my_plan` are prompt 4.

**Choices worth explaining:**
- **No Stripe library in the server.** It needs four small requests and one signature check. Loading the library made Vitest's workers exit, so the server uses `fetch` and the built-in crypto. A test checks a signature made by Stripe's own library. The setup script still uses the library.
- **Test mode only.** A live key is refused.
- **Nobody pays twice.** A company has one open payment page at a time, and a company with a subscription can't start a second one. So moving between Pro and Team isn't self-service yet.
- **A failed renewal** keeps the plan for 7 days from the start of the unpaid period.

**Migration 0020** adds four tables, two roles that can't log in, and the lookup function. The sales tools' role can read its own company's plan and can't change it.

**Checks before migration 0020 touched any Neon branch:** typecheck clean; architecture check passed; offline tests 21 files, 122 passed, 52 skipped (they need a database). The 14 billing tests that need a database, and the role, audit and router tests, passed on a throwaway Postgres 18.7 on my computer. Three rules were broken on purpose (older events, repeated events, the admin check) and the tests caught each one. The full suite runs in CI.

**On Neon (28 December):** I approved migration 0020 and it was applied to the two `step-20-dev` branches only; the `step-20` branches are still at 0019. All 14 live billing tests passed there, in two runs: the first was cut off by a time limit after 12 passed, and the last 2 passed in a second run. `query-check.test.ts` (8) and `connector-role.test.ts` (9) passed too. The cut-off run couldn't clean up, so it left 34 billing rows for 10 test companies on the shared `step-20-dev` branch. I decided to leave them there.

**CI:** run #2 on `ed1911c` (the rule) and run #3 on `9b30eb5` (the code) are green.

## Prompt 4: usage limits, get_my_plan and upgrading (28 December)

**How a call is checked:**
1. The token gives the company. The tenant lookup, which already reads the database on every request, now reads the plan in the same query. No tool input, screen or Stripe metadata is involved.
2. The per-minute limits run first. Then the company's own Durable Object (`CompanyUsage`, named `org:<orgId>`) checks the limit and counts the call in one step, so calls arriving together can't pass it.
3. If the counter can't be reached, the call is refused.

**What counts:**

| Calls | What |
| --- | --- |
| 1 | A normal call, or one the caller got wrong (an unknown customer). A confirmation's question and answer together. An import, however many rows. A report under 12 months. |
| 20 | A report of 12 months or more, after asking. Asking again for one already in progress counts 1. |
| 0 | `whoami`, `get_my_plan`, `upgrade_plan`, the report and import status tools, refused input, a call over a limit, and our own failures. |

**At the limit** the answer says that nothing was done, when the count starts again and what still works. An admin on Free gets the upgrade link; a member is told to ask an admin and gets no link. `remove_member` still works at the limit, but it is counted.

**Upgrading:** `upgrade_plan` asks with a URL question where the app supports it, and gives the plain link everywhere else. Agreeing to open the page changes nothing: the plan changes only when Stripe's webhook says so. `get_my_plan` opens a small screen built from the step 19 library, with no payment button.

**Large reports:** the question names the 20 calls, their share of the month and how many are left. With fewer than 20 left, the report is refused before asking.

**Queued work:** an import or report remembers the plan it started on. If the company is on a lower plan when a batch or an important step begins, it stops and records why. Moving up doesn't stop it.

**Changes outside the plan, and why:**
- **One question for a long report, not two.** Reports over 12 months already had a size question inside the Workflow (step 14). The tools now ask first, so the Workflow skips its own. It still asks when a run was started without that yes.
- **Screens are stored gzipped** in the generated file and unzipped when served; each page is byte for byte the same. A seventh 450 KB screen brought that file to 3.2 MB, and Vitest's Worker then stopped after the first test file. A tiny screen in its place fixed it, which showed the cause. The file is now 1.2 MB.

**Before the first deploy:** the deployed `step-20` databases need migration 0020, because every request now reads the plan tables.

**Checks (28 December):** typecheck clean; architecture check passed; offline tests 22 files, 130 passed, 65 skipped (they need a database).
- **All 54 test files on a throwaway Postgres on my computer:** 50 passed. The other 4 stopped in set-up, because that Postgres has no pgvector: `cross-tenant`, `query-check`, `policy-admin` and `search`.
- **On the Neon `step-20-dev` branches:** those 4 passed (cross-tenant 35 of 35), and so did the new `usage.test.ts` (21), `reports.test.ts` and `router.test.ts`.
- **One failure, explained:** on a later offline run, test 5 in `limits.test.ts` failed with `expected [ 401, 401 ] to deeply equal [ 429, 429 ]`. The local stand-in for Cloudflare's limiter counts by clock minute, so the test fails when its 12 sign-ins cross into the next minute. It then passed three times in a row. Fixed in its own commit before prompt 5: the test now waits for the next minute when fewer than 20 seconds are left. Started on purpose at second 59, the old test failed with the same error and the new one passed. What it checks is the same.
- CI run #4 (`ed1724a`) is green.

## Prompt 5: billing attack tests (28 December)

Four of the six cases were already fully tested, so I added only what was missing: two tests. For each case the rule was then broken on purpose, the test failed, and the code was put back.

| Case | Test | Rule broken on purpose | What the test then said |
| --- | --- | --- | --- |
| 1. A member tries to upgrade | `billing-live` 2 (the page), `usage` 16 (the tool) | The admin check removed, in each place | Page: `expected 200 to be 403`. Tool: the member's call wasn't refused |
| 2. A session of company A, with metadata naming B | `billing-live` 3 | The company taken from the metadata | A got no plan; the log shows B got it |
| 3. The same event twice | `billing-live` 4 | The "already seen" check removed | `expected [200, 500] to deeply equal [200, 200]`: the table's key refused the second copy |
| 4. An older event after a newer one | `billing-live` 5 | The "older" check removed | The cancelled plan was `active` again |
| 5. Twenty calls at once | `usage` 1 (the counter), **`usage` 22, new** (real tool calls) | A 200 ms wait between the check and the count | With 5 left, 20 were counted, and 17 tool calls ran |
| 6. A cancellation while work is queued | **`billing-live` 15, new** (from Stripe's event to a stopped import and report), `usage` 20 and 21 | The plan check removed in the import, at the report's start and before publishing, one at a time | The import carried on, the report started, the report was published |

**Results on `step-20-dev`:** `billing-live.test.ts` 15 of 15 and `usage.test.ts` 22 of 22 on the restored code. Typecheck and the architecture check pass; offline tests 130 passed, 66 skipped (they need a database). No real bug was found, and nothing in `src/` changed.

**What this doesn't prove:** Stripe is a stand-in here, so the order and shape of its real events are checked only once the sandbox exists.

- CI run #5 (`a4d25b5`) is green.
- **Leftover test rows:** I decided to leave all of them on the `step-20-dev` branches. Nothing was deleted.

## Prompt 6: directory requirements (28 December)

[DISTRIBUTION.md](DISTRIBUTION.md) has the checklists for Claude's and ChatGPT's directories, drafts of a privacy policy and terms, the reviewer account plan, the screenshots needed and what is missing. Stockroom is a practice client, payments are in test mode, and I'm not submitting.

- **It couldn't be submitted today.** Nothing is deployed, and there is no domain of our own, no public privacy, terms, documentation or support page, no reviewer account, and no icon or usable screenshot.
- **Most data has no deletion rule.** Accounts, orders, events and payment records stay until deleted by hand. The privacy draft says so. The audit log's 90 days hold only while the company creates or imports orders, because that is what starts the clean-up.
- **ChatGPT listing:** the setting that keeps the limits and hides plans and upgrade links is a plan only.
- **How it was checked:** I read the code and the directories' current docs, and a temporary local test (deleted afterwards) read the tools' hints, the sign-in metadata and what a session stores. No code changed.

### Known issues, not fixed in this step

I decided to record these, not fix them. [DISTRIBUTION.md](DISTRIBUTION.md), section 7, has the full list.

- Most data has no deletion rule, and the audit log's 90 days depend on the company creating or importing orders.
- Nobody can delete an account or company, export data, reset a password, or change or cancel a paid plan themselves.
- An invitation can't be completed: accepting one needs a verified email, and the server sends none.
- Buttons are about 32 pixels high, where Claude asks for 44 points. The screens' height, narrow width and keyboard use weren't tested.
- The setting that hides plans in a ChatGPT listing isn't built.

### One gap fixed before the first deploy: the upgrade link in the logs

- **The problem:** an upgrade link carries its sealed token in the query string, and Cloudflare's request logs and traces keep page addresses for up to 7 days.
- **The fix:** one line, `redactQueryString: true`, in `cloudflare.config.ts`. [Cloudflare removes the query string](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) from addresses in logs and traces. This also covers the sign-in and invitation pages.
- **What it costs:** the logs no longer show any page's query string when something goes wrong.
- **The link itself is unchanged:** it still works only for the signed-in admin it was made for, for 30 minutes (`billing.test.ts` 13 to 17 and `billing-live.test.ts` 2).
- **The test:** `billing.test.ts` 14 now also checks that our own log lines don't hold the link, that the page sends no Referer, and that the setting is on. With the setting turned off on purpose, it failed.
- **Not proven yet:** that the real logs are clean. A test can only check the setting, so I check a real request's log after the first deploy.
- **Checks (29 December):** typecheck clean, architecture check passed, offline tests 22 files, 130 passed, 66 skipped (they need a database), and the built Worker's settings contain the new line.
- **A mistake while checking:** `npm run test:offline` skips its database tests only when `.dev.vars` is missing, as in CI. Claude ran it with the file present, so some tests ran on the shared `step-20-dev` branch until the local Workers runtime crashed. The last commit crashes in the same place, so this change isn't the cause; the cause wasn't found. The runs left rows for 17 made-up test companies there (202 audit rows, 59 events, 63 import rows, 9 reports and a few others). Nothing was deleted, and the deployed `step-20` branches weren't used.

## Prompt 7: before the first deploy (29 December)

- CI run #7 (`76d3aa2`) is green.
- **Migration 0020** is applied to the `step-20` branch in both Neon projects. Each has the four billing tables, with row-level security forced on the three that hold company data, and no company rows yet.
- **Stripe sandbox:** I created it with the Stripe CLI, without an account and without giving a country. Its key works in test mode only and expires 7 days after I created the sandbox.
- **Created in Stripe:** Pro ($19 a month), Team ($49 a month) and the webhook endpoint for three event types. The price IDs are in the shared database only, because billing lives there.
- **Checkout works in the unclaimed sandbox:** one test payment page per plan opened and was closed again. Nothing was paid. A payment, a subscription and a real webhook event aren't proven yet.

## First deploy (28 December, 19:34 UTC; 29 December in Karachi)

- **Released:** commit `76d3aa2`, after green CI run #7. Version `90818b78-ac41-4063-abab-b5f5474dfcb6`.
- **How:** `cf deploy --provision=false --profile step20 --secrets-file .dev.vars.deploy`. The temporary file held four secrets and was deleted straight after.
- **Secrets on the Worker (names only):** `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
- **Smoke test:** 6 of 6. A bad upgrade link and an unsigned webhook call each get 400. Steps 16 to 19 still answer 401 as before.
- **Resources:** the three Durable Objects and the Workflow were created, and all four queues have their consumer.
- **Upgrade links stay out of the logs, now checked for real:** made-up links were opened from a script and a browser. The stored logs and traces show the visits to `/upgrade`, with no query string and no trace of the links.
- **Reading stored logs from the command line works** when the query names its dataset and filters: `cf o11y telemetry query --view events --parameters-datasets cloudflare-workers --parameters-filters ...`. Without them it answered `400 Bad Request`, as on step 16.
- **`curl` on this computer drops the connection** on `/upgrade` and the webhook. Node gets both answers, and a browser opens `/upgrade`, so the server is fine.

## Test accounts and sample data (29 December)

| | A: Owner A's company | B: Owner B's company |
| --- | --- | --- |
| Signed in from | claude.ai, `owner-a+step20@example.com` | ChatGPT, `owner-b+step20@example.com` |
| Company ID | `1gR5z3vFCu3zIMYgYVuFQ7WN21wXYnOs` | `gnUg1xLKg6yZBkOXv4yPSMsuMbQrmAYk` |
| Tier and database | shared, `learn-mcp-3` | dedicated, `learn-mcp-enterprise-3` |
| Policies | standard, 16 passages | premium, 14 passages |
| Sales rows | 141 orders, 368 order lines, 13 customers, 14 products, 5 categories | the same |

- **Before the load:** both companies had 0 rows in every sales and policy table, in both databases, so the policy load's delete removed 0 rows.
- **After:** A has no rows in the enterprise database. In the shared database B has only its `tenants` row and its audit rows.
- **Permissions:** both connections were granted read, write and admin.
- **Plan at the start:** both on Free. `get_my_plan` as A says 0 of 100. For B, there is no plan row and the audit log shows only `whoami` and `events/list`, which aren't counted. B's later count matches a start from 0.

## Limit test (28 December, 19:48 to 20:06 UTC)

Checked read-only against the audit log, the stored server logs and the counter's code. Screenshots: `claude.png`, `chatgpt.png`.

| | A, in Claude | B, in ChatGPT |
| --- | --- | --- |
| Reports started | 2022 to 2026: 5 x 20 = 100 | 2022 to 2025: 4 x 20 = 80 |
| Other counted calls | none | 1 refused try, then 1 `list_orders` |
| Refused at the limit, not counted | `list_orders`, at 100 of 100 | the 2026 report (needs 20, 19 left) |
| Count now | **100 of 100** (`get_my_plan`) | **82 of 100**, worked out from the logs |

- **No mixing:** each company has its own counter object, and each one's calls match only that company's tool calls.
- **B's extra call:** at 19:54:13 ChatGPT sent the confirmation token it got at 19:48:20, almost 6 minutes earlier. Tokens last 5 minutes, so it was refused and nothing was built. The log says only `tool_error`, so the expired token is my reading of the times. The call was counted because we give calls back only for our question, a plan refusal or a failure of ours. It follows the rule, but the customer paid a call for a slow answer. **Known issue, not changed.**
- **"Remaining this month: 39":** our confirmation question for 2025 said "39 tool calls left now", which was right before the charge (61 used). The message after the report starts gives no count, so ChatGPT repeated the old number. **Known issue, not changed:** the question could also say how many will be left afterwards.
- **Confirmations in Claude:** 5 of 5. Each report has a form sent (`input_required`) and then an accepted answer (`ok`). The code starts a new 12-month report only after the form comes back with yes.
- **Confirmations in ChatGPT:** 4 of 4 used the two-call token. The server can't see whether the person was asked in between. For 2023 to 2025 the second call came 6 to 16 seconds after the first, and my prompt for 2026 already said "Yes, I confirm", so ChatGPT may have used a yes given in advance.
- **Private values in the logs:** all 314 log entries since the deploy and the traces were searched for upgrade links, tokens, Stripe keys, database strings and email addresses: 0 found. Sign-in headers are stored as `REDACTED`.
- **Reports wait 3 days for approval:** they expire late on 31 December UTC. Approving one is a counted call, so A can't approve any while at the limit.

## Test purchases (28 December, 20:13 to 20:23 UTC)

One purchase in each app, with Stripe's test card. No real money moved.

| | A, in Claude | B, in ChatGPT |
| --- | --- | --- |
| How the payment page opened | a URL question (URL-mode elicitation) | the plain link |
| Plan before and after | Free, 100 of 100 → **Pro, 100 of 2,000** | Free, 82 of 100 → **Pro, 82 of 2,000** |
| Afterwards | `list_orders`, refused before, works | the plan card shows Pro |
| Screenshots | `claude.png` (limit), `claude-2.png` (plan) | `chatgpt.png` (limit), `chatgpt-2.png` (plan) |

**Checked read-only in our database, in Stripe and in the logs:**
- **Own plan and payment only:** each company has one Pro plan and one completed Checkout session, started by its own admin. Each session's subscription in Stripe is the one on that company's plan. Billing rows are only in the shared database.
- **Own count only:** A's count then went to 101 with its `list_orders`. B's stayed at 82.
- **Each event handled once:** Stripe sent two `checkout.session.completed` events. Each has one row, marked `applied`, and Stripe has no delivery waiting.
- **Signatures:** both of Stripe's webhook calls passed the check and got 200. The only other POSTs were four unsigned probes sent on purpose after the deploy, all refused with 400.
- **Nothing private stored:** the sessions carry no metadata, and the logs and traces hold no upgrade link, email, key, customer ID or session ID.

**Not tried with real Stripe events:** a cancellation, a failed renewal, and duplicate or late events. The billing tests cover them with a stand-in for Stripe.

## Reflection

- **What I learned:** The Pro plan part and Stripe were new to me.
- **What was hard, and how I got past it:** This step was easier than the others, but I got stuck on the payment gateway. A Stripe account can't be opened from Pakistan, so I used a Stripe test sandbox.
- **What I will learn next on my own:** I am curious to learn how I would implement this in a real business.
