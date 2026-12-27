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

**On Neon (28 December):** I approved migration 0020 and it was applied to the two `step-20-dev` branches only; the `step-20` branches are still at 0019. All 14 live billing tests passed there, in two runs: the first was cut off by a time limit after 12 passed, and the last 2 passed in a second run. `query-check.test.ts` (8) and `connector-role.test.ts` (9) passed too. The cut-off run couldn't clean up, so it left billing rows for 10 test companies on the shared `step-20-dev` branch.
