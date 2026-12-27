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

**Database tests:** I started the full suite on my computer against the `step-20-dev` branches and stopped it before it finished, so there is no local result for it. The test evidence for this copy is CI (`.github/workflows/step-20-checks.yml`), which runs every test against its own throwaway Postgres and fails if any test is skipped. CI result: to be added after the first push. The stopped run may have left test companies on the `step-20-dev` branches. The deployed `step-20` branches weren't used.
