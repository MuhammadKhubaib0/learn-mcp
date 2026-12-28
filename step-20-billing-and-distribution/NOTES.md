# Step 20 notes: Billing and Distribution

**Live server:** not deployed yet (the address is added after the first deploy)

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
