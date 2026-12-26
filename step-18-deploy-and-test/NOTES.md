# Step 18 notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

**Live server (production):** https://learn-mcp-step-18.kmtmf54mvm.workers.dev/mcp (version `2f32640c`, CI run 12)

**Staging:** https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev/mcp (version `6bc321ea`, CI run 12)

**Defence video:** not recorded yet, to be added with step-18-done-v2

## Decisions for this step (20 December)

1. **No custom domain.**
   - **The setup:** staging and production are two separate Workers on workers.dev, on the third Cloudflare account (`e1139bdd…`, `cf --profile step16`):
     - production `learn-mcp-step-18` at https://learn-mcp-step-18.kmtmf54mvm.workers.dev
     - staging `learn-mcp-step-18-staging` at https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev
   - **Why:** a custom domain needs a domain I own, set up as a zone on the same Cloudflare account. That's a cost and a setup this bootcamp step doesn't need to prove environments, CI and rollbacks. The two workers.dev URLs give the same separation.
   - **What still holds:** each environment has its own origin, so its own token audience (`BETTER_AUTH_URL`). A token issued by staging is refused by production, and the other way round. If Stockroom later adds a domain, it's one `domains` entry in `cloudflare.config.ts`, and clients reconnect once, because the audience changes with the URL.
2. **No Anthropic API credits.** The CI eval gate (prompt 4) is still written: it runs `npm run evals` against staging, with the API key as a CI secret, and blocks the release if the pass rate drops. It can't run without a key, so each production release uses a **manual eval pass** in claude.ai and ChatGPT instead, as in step 17 (see [The Quratulain Zero-Cost AI Workflow](../docs/quratulain-zero-cost-ai-workflow.md)).
3. **Step 17's tool-set proposals are deferred to the end of the bootcamp** (changed on 25 December). I first planned to build proposals 4 to 7 and 9 to 13 in this step. None was built, so step 18 has the same 30 tools as step 17. They're listed under "Known issues" near the end of these notes, with proposal 8 (time zone).

## Setup: step 18 as its own step (20 December)

**Copied from step 17:**
- source and config, and `ARCHITECTURE.md`, `SECURITY.md`, `OBSERVABILITY.md`;
- `evals/cases.json`, `baseline.json`, `retrieval.json`.

**Left out:** step 17's `README.md`, `NOTES.md`, screenshots, eval results, tallies, `node_modules/`, build output and every `.dev.vars*` file except the example. `compatibilityDate` is `2026-12-20`, and the server version is 0.11.0.

**One config, three modes** (`cloudflare.config.ts`, a switch on `--mode`):

| Mode | Worker | D1 (sign-in) | KV (settings) | Hyperdrive | Queues and Workflow | Rate-limit namespaces |
| --- | --- | --- | --- | --- | --- | --- |
| `production` | `learn-mcp-step-18` | `learn-mcp-step-18-auth` (`c4600fc7…`) | `learn-mcp-step-18-settings` (`dc7adf94…`) | `learn-mcp-step-18` (`4f8477f5…`), `-enterprise` (`451905eb…`) | `learn-mcp-step-18-*` | 1801, 1802 |
| `staging` | `learn-mcp-step-18-staging` | `learn-mcp-step-18-staging-auth` (`1a38e83f…`) | `learn-mcp-step-18-staging-settings` (`e990ffd9…`) | `learn-mcp-step-18-staging` (`5ac7e3f1…`), `-staging-enterprise` (`cf6e696e…`) | `learn-mcp-step-18-staging-*` | 1811, 1812 |
| `development` / `test` | `learn-mcp-step-18-dev` | local only | local only | none (`.dev.vars` strings) | local only | 1821, 1822 |

- **Development mode is local only:** its IDs exist nowhere in the account, so an accidental deploy in that mode fails instead of reaching staging or production data.
- **No mode stops with an error.** A bare `cf deploy` or `cf build` can't pick an environment, so every `cf` command in this folder passes `--mode`, even `d1 create`, because `cf` reads the config for the account. **Corrected in prompt 3:**
  - **The gap:** `cf deploy` and `cf build` go through Vite, which defaults the mode to `"production"`. My first guard only caught a missing mode, so a dry run of a bare `cf deploy` was headed for **production**.
  - **The fix:** production now also needs `--mode` written on the command line, or the config stops with `no --mode given, and Vite defaulted to "production"`.
  - **Tested:** a bare `cf deploy --dry-run` and a bare `cf build` both stop. `--mode staging` and `--mode production` work, and Vitest's `test` mode is unaffected.
- **Scripts (prompt 3):**

  | Script | What it does |
  | --- | --- |
  | `npm run deploy:staging` / `deploy:production` | Build and deploy in one go, from my machine. |
  | `npm run build:staging` / `build:production` | `cf build --mode <env>`, once (CI). |
  | `npm run deploy:staging:prebuilt` / `deploy:production:prebuilt` | Deploy exactly that build with `cf deploy --prebuilt` (CI). |

  - **No plain `deploy`.**
  - **`--provision=false` on every deploy.** `cf deploy` provisions missing resources by default, and step 18's resources are made on purpose, so a missing one should fail, not be created silently.
  - **A build carries its environment.** `cf` refuses to deploy a build in another mode ("The Build Output was created with mode \"production\", but this command requested mode \"staging\""). So a staging build can't reach the production Worker.
  - **Checked:** each mode's build, with a prebuilt dry run, binds its own D1, KV, Hyperdrive, queues, Workflow, rate limits and `BETTER_AUTH_URL`.
- **Offline test list:** `npm run test:offline` runs step 17's CI list (19 files) plus `test/mcp-client.test.ts`, so 20 files. Prompt 4's workflow will call this script, so the list lives in one place.
- **CI (prompt 4, decided now):** the deploy jobs run only when files under `step-18-deploy-and-test/` change (path filters). Every step lives on `main`, so a later step's push must never deploy step 18.
- **The queue consumer** is told only the queue's name, so `src/queue-names.ts` lists every environment's exact names, so it can tell the events queue from the imports queue, and a dead-letter queue from its main queue.

**Created on 20 December** (all with `--profile step16`):
- **D1:** `learn-mcp-step-18-staging-auth` and `learn-mcp-step-18-auth`, with the auth migration applied locally, then to staging, then to production.
- **KV:** `learn-mcp-step-18-staging-settings` and `learn-mcp-step-18-settings`.
- **Queues:** for staging and then production, `-order-imports-dlq`, `-order-imports`, `-events-dlq` and `-events` (each dead-letter queue first).

**Hyperdrive (21 December),** created by me in my own terminal, because each request holds a database password:
- **The four configs:** each connects as `stockroom_app` to its own step 18 branch, with query caching off. I checked each one's host, user and caching with `cf hyperdrive list`.
- **The request files:** each was written by Claude into a git-ignored `hyperdrive-*.json`, with the password copied from the env files and never shown. All four were deleted after use.
- **A PowerShell lesson:**
  - **The problem:** Windows PowerShell 5.1 strips the double quotes when it passes JSON to `npx.cmd`, so `--body (Get-Content f -Raw)` failed with "Invalid JSON in --body".
  - **The fix:** escape them, with `--body ((Get-Content f -Raw) -replace '"','\"')`.
  - **How I knew it would work:** this was first tested with `--dry-run` on a fake request, and the dry run shows the password as `<redacted>`.
- **A dry-run deploy in each mode** (nothing deployed) shows staging and production each bound to their own D1, KV and two Hyperdrive configs.

**Checks on the copy:**
- typecheck clean (`cf workers types --mode development`, `tsc`, `tsc -p widgets`);
- architecture check passed (46 source files in `src/`, 18 in `widgets/`);
- CI's offline test list: 19 files, 92 passed, 52 skipped, the same as step 17.

The live tests wait for the Neon strings.

**Limits:**
- **Hyperdrive:** 4 of 10 configs used by steps 16 and 17. Step 18 adds 4 (shared and enterprise, for staging and production), so 8 of 10. Dev needs none.
- **D1:** 4 databases on the account.
- **Neon branches:** learn-mcp-2 goes from 6 to 9, learn-mcp-enterprise-2 from 5 to 8. Both are under the free plan's 10.

**Neon branches (made by hand, auto-delete Never),** in both learn-mcp-2 and learn-mcp-enterprise-2 (checked read-only: the shared strings hold Company A and the tenants catalog, the enterprise strings Company B; all 19 migrations):
- `step-18-production` from `step-17`
- `step-18-staging` from `step-18-production`
- `step-18-dev` from `step-18-staging`

**Env files (git-ignored), each with its own new secrets:**
- `.dev.vars` is for local development, with the `step-18-dev` strings.
- `.dev.vars.staging` and `.dev.vars.production` hold each environment's `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` and Neon strings. Staging and production never share a secret.
- **At deploy time,** only the two secret lines go into a temporary secrets file, which is deleted after the deploy. The Worker never receives a connection string.
- **Connector role:** `stockroom_app` has a new random password on each of the six step 18 branches, written by `npm run db:connector*` into the env files and never shown.

## First staging deploy (22 December)

**How:** `npm run deploy:staging -- --secrets-file .dev.vars.deploy`, with `--mode staging`, `--provision=false` and `--profile step16`.
- **The secrets file** held only the two secret lines, copied from `.dev.vars.staging` and never shown. It was git-ignored and deleted straight after the deploy.
- **Version:** `113eb5b3-f353-4808-9292-9b777f2c7197`.

**Checks:**
- **`POST /mcp` with no token:** **401**, with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-18-staging…/.well-known/oauth-protected-resource/mcp"`.
- **Protected-resource metadata:** `resource` is `https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev/mcp`, and the authorization server is staging's own `/api/auth`, so its tokens are for staging only. Scopes: `stockroom:read`, `stockroom:write`, `stockroom:admin`.
- **Bindings accepted:**
  - the rate limits `AUTH_LIMIT` (10/60 s, namespace 1811) and `REGISTER_LIMIT` (5/60 s, namespace 1812);
  - the Workflow `learn-mcp-step-18-staging-sales-report`;
  - the staging D1, KV and both staging Hyperdrive configs.
- **Durable Objects:** "Created: CompanyEvents, UserState". Both namespaces exist under the script `learn-mcp-step-18-staging`, separate from every other Worker's.
- **Queues:** all four staging queues have `learn-mcp-step-18-staging` as their consumer (and producer for the two main queues). Production's four queues have no consumer or producer yet.
- **Secrets on the Worker (names only):** `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`.

## Staging companies, seeding and scopes (22 December)

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `D4EC0DTzyX3boHtZvWN58b7MXheTDD1j` | `oxObnxgEdK9Q9BzzaD0JVM96rDGDylpo` |
| Owner | owner-a+staging@example.com (admin), Claude (web) | owner-b+staging@example.com (admin), ChatGPT |
| Tier | shared (learn-mcp-2 `step-18-staging`) | dedicated (learn-mcp-enterprise-2 `step-18-staging`) |

**Separate accounts:** staging has its own test accounts (`+staging`), so a client never mixes staging with step 17 or production. `whoami` in each client showed the right email before anything was seeded.

**Memberships** (staging D1, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is the admin of their own company only.

**Loaded, in order:**
1. **A on shared `step-18-staging`:** 5 categories, 13 customers, 14 products, 141 orders and 368 order items; the standard policies (3 documents, 16 passages) and 14 product embeddings (`bge-m3`).
2. **B on enterprise `step-18-staging`:** the same sales data; the premium policies (3 documents, 14 passages) and 14 product embeddings.
3. **B set to `dedicated`** (`HYPERDRIVE_ENTERPRISE`, "Enterprise test company, its own database (step 18 staging)"), after its data was in. A has no catalog row, so it's on the shared tier (the default).
   - **A Windows lesson:** `npm.cmd run db:tier:staging -- --reason "…"` failed with `'C:\Program' is not recognized`, because cmd split the quoted reason. Nothing was written: `--show` still said shared. Running the script with node directly worked.

**Row check** (read-only, all 15 tables with `org_id`, on both staging branches):
- **Shared:** A has all its data, plus 1 `audit_log` row. B has only its catalog row in `tenants` (by design, the catalog lives here) and **2 `audit_log` rows**: its `whoami` calls, made before it moved to dedicated, were audited in the database it used then.
- **Enterprise:** B's data only. **Nothing of A's.**
- **The demo company and older companies:** the demo company is on both branches (migration 0001). The companies of earlier steps came with the branch copies, under IDs no staging D1 has, so no staging token can reach them. Deleting them would be destructive SQL, so they stay unless I decide otherwise.

**Granted scopes** (staging D1, consent records, names only):
- **Claude** (`client_secret_post`): `stockroom:read`, `stockroom:write`, `stockroom:admin`, `offline_access`.
- **ChatGPT** (public client, `none`): `openid`, `email`, `offline_access`, `profile`, `stockroom:read`, `stockroom:write`, `stockroom:admin`.

These are the same as step 17, so the scope gate in enforce mode lets both clients do their calls.

## Staging read and write calls in both clients (22 December, 00:47 to 00:50 PKT)

Each call was made in a new chat, with only the staging connector on. The screenshots are in `screenshots/staging-*.png`: `whoami`, read and write for each client, plus `staging-chatgpt-whoami-dedicated.png`.

| Client | Account | What happened |
| --- | --- | --- |
| Claude (web) | owner-a+staging, shared | `list_orders` for C003 from 2026-03-01: 16 orders, with the widget. Then `add_to_draft` (C003, P003 ×5, Rs 8,250), after calling `view_draft` first. |
| ChatGPT | owner-b+staging, dedicated | `whoami` shows dedicated. `list_orders`: 16 orders, with the widget. Then `add_to_draft` (Rs 8,250), after `find_products`. |

**Staging logs** (`cf o11y telemetry query`, read-only, the `learn-mcp-step-18-staging` service; tool, company, tier, outcome and time only):

| Time (PKT) | Company | Tool | Tier | Outcome | ms |
| --- | --- | --- | --- | --- | --- |
| 00:37:52 | B | whoami | shared | ok | 174 |
| 00:47:07 | A | list_orders | shared | ok | 1,048 |
| 00:47:58 | A | view_draft | shared | ok | 355 |
| 00:48:05 | A | add_to_draft | shared | ok | 2,249 |
| 00:48:34 | B | whoami | **dedicated** | ok | 174 |
| 00:49:00 | B | list_orders | dedicated | ok | 436 |
| 00:49:46 | B | find_products | dedicated | ok | 1,331 |
| 00:49:49 | B | add_to_draft | dedicated | ok | 1,052 |

- **Every call: `ok`**, with no error type, so the scope gate in enforce mode let both clients read and write.
- **The tier switch is visible:** B's first `whoami` was before the switch and says shared; its `whoami` after `set-tier` says dedicated. Its later calls all ran on dedicated, as `screenshots/staging-chatgpt-whoami-dedicated.png` also shows.
- **A's `whoami`** in Claude was made before 00:37, outside what this query returned (its limit is 500 events, mostly spans). Its screenshot is `staging-claude-whoami.png`.

## Full test suite on the step-18-dev branches (21 to 22 December)

**Result:** 48 of 49 files and 451 of 452 tests passed in 97 minutes. **No test failed on an assertion.** A first run was stopped from outside partway through cross-tenant test 9, and isn't counted.

**The one failure was network:** `company-admin` "won't remove yourself, someone in another company, or the last admin" timed out at 15 s on all three attempts. Rerunning only that file gave **10/10 passed, with no failed attempts** (103 s).

**Failed attempts that a retry then passed:**
- **Timeouts:** 5 in `company-admin`, 2 in `imports`, 2 in `cross-tenant`.
- **Connection errors:** 2 in `imports` ("Connection terminated unexpectedly", "proxy request failed").
- **One assertion message, on a retry:** `company-admin` settings test, attempt 2. Its first attempt had timed out. On attempt 2, the confirmed `update_company_settings` call got "That confirmation_token isn't valid" where the test expected "Missing: …". Attempt 3 passed, and so did the rerun.
  - **Cause found (23 December), in the test client, not the server.**
    - **What the logs show:** attempt 2's first `update_company_settings` call, which mints the token, went out as user `ioUcj1…`. Its confirm call went out as `9vxHJQ…`, a user from the `remove_member` test that kept timing out.
    - **Why:** the test client keeps the bearer in one module-level variable (`currentToken` in `test/mcp-client.ts`). `asUser()` sets it and puts back the previous value when it ends. When Vitest times out an attempt, that attempt keeps running in the background. Its `asUser()` calls overlap the retry's, and whichever ends first puts back a stale token. So the retry's confirm call carried another user's bearer.
    - **The server did the right thing:** the seal is bound to company, user and client, so `codec().verify` refused it (the `bind` check) and nothing changed.
    - **Reproduced** with a throwaway offline test (deleted after): overlapping `asUser("A")` and `asUser("B")` calls, where A ends first, send `Bearer OUTER` instead of `Bearer B`.
    - **Isolation runs:** the settings test 3 times, 3/3 passed; `confirm.test.ts` 13/13, no failed attempts.
  - **Can it happen to a real user?** No. Every real request carries its own bearer, and the server keeps no "current user" between requests. The only place this shared state exists is the test client.
  - **Fixed (23 December), in test code only; no server code changed:**
    - **The fix:** `asUser()` keeps each caller's token in an `AsyncLocalStorage` scope, not a shared variable.
    - **The new offline test**, `test/mcp-client.test.ts`, has 2 cases: overlapping calls, and nested calls. Before the fix, the overlap case failed (`expected 'Bearer OUTER' to be 'Bearer B'`); after it, 2/2 pass.
    - **Then:** typecheck clean; architecture check passed; `npm run test:offline` with no database gave 20 files, 94 passed, 52 skipped; live `company-admin` 10/10 and `confirm.test.ts` 13/13, with no failed attempts.
  - **The opposite is already proven** in `confirm.test.ts`: another user or company (tests 3, 7, 11, 12), another tool or other arguments (9, 11), reuse (6, 10) and expiry (8) are all refused.

## CI/CD (prompt 4, 23 December)

**The workflow:** `.github/workflows/step-18-ci.yml`. It runs only when `step-18-deploy-and-test/**` or the workflow file itself changes. Every step lives on `main`, so this stops a later step's push from running or deploying step 18.

| Job | When | What |
| --- | --- | --- |
| `offline` | every push and PR | typecheck, the architecture check, the retrieval question set, `npm run test:offline` |
| `database` | every push and PR | every test (cross-tenant included) against a throwaway Postgres 18 + pgvector container; fails if any test is skipped; no secrets, never Neon or Cloudflare |
| `deploy-staging` | push to `main`, after both | `npm run build:staging`, then `cf deploy --prebuilt --mode staging --provision=false`, then `npm run smoke:staging` |
| `eval-gate` | after staging | no `ANTHROPIC_API_KEY`: passes with "Eval gate skipped …" in the run summary (decision 2) |
| `deploy-production` | after the eval gate, **only once I approve** in the `production` environment | `npm run build:production`, then `cf deploy --prebuilt --mode production`, then `npm run smoke:production` |

**How the deploys work:**
- **One build per environment.** Each deploy job builds and deploys in the same job, so it ships exactly what it built. `cf` refuses a build made in another mode.
- **No `--profile` in CI.** `cf` reads `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the GitHub environment's secrets instead.
- **CI never uploads Worker secrets.** They're already on each Worker, and a new version keeps them. I'll check this after the first CI deploy (names only).
- **Each version is tagged** with the commit's short SHA, so a rollback (prompt 6) can name it.

**Smoke test** (`scripts/smoke.ts`): no token, no secret, and it changes nothing. It checks:
- `/mcp` without a token gives 401, and `WWW-Authenticate` names this environment's metadata;
- the metadata's resource is this environment's `/mcp`;
- the authorization server is this environment's own `/api/auth`;
- the three Stockroom scopes are listed.

It retries for up to about 30 s, because a fresh version takes a moment to spread.

**The cross-tenant suite against staging** (`npm run test:staging`) runs on my machine only, and it's the step before I approve a production deploy.
- **Why not in CI:** it needs staging's owner strings, and no CI holds an owner string.
- **How:** it runs the same suite locally, with the business database pointed at the `step-18-staging` branches (the connector as `stockroom_app`). `vitest.config.ts` accepts only `.dev.vars` or `.dev.vars.staging`, so the tests can never be pointed at production.
- **What it does to staging:**
  - it adds new test companies, signed up in the local D1, so they can't sign in to staging;
  - its clean-up hooks then **DELETE those test companies' rows**, each one `where org_id = <a company the test created>`;
  - staging's companies A and B are never touched.
- **First run (23 December), after I said yes:**
  - **Checked first, in the code:** every clean-up `DELETE` filters on `where org_id = $1`, with `co.a.orgId` or `co.b.orgId`. That covers `cleanUp` and `setCatalog` in `test/tenancy/fixtures.ts` and `deleteCompany` in `test/owner-db.ts`. Those two companies are signed up by `makeCompanies()` in this run's own throwaway local D1, so they have new random IDs and can't be staging's A or B. The only other owner write, `closeOpenReports`, is filtered the same way.
  - **Result:** 35 of 35 passed in 14 minutes, with **no failed attempts and nothing skipped**. The suite skips when its database strings are missing, so this is proof it ran against staging.
  - **Before and after** (read-only, both staging branches, every table with `org_id` in `public` and `staging`): **identical**.
    - A has 141 orders on shared; B has 141 orders on enterprise. Their customers, products, order items, policies, `staging.flat_sales`, audit rows and B's `tenants` row are all unchanged.
    - The number of companies with orders is still 7 on shared and 4 on enterprise, so the test companies' rows were cleaned up as well.

**Checked locally** (23 December):
- Typecheck clean; architecture check passed.
- `npm run test:offline` with `.dev.vars` moved aside, as in CI: 20 files, 94 passed, 52 skipped.
- `npm run smoke:staging`: all 6 checks ok.
- `npm run smoke:production` fails today, as it should: production isn't deployed.
- `STOCKROOM_TEST_VARS=.dev.vars.production` is refused.
- The default `.dev.vars` still works: `confirm.test.ts` passed 13/13 on step-18-dev.
- The workflow YAML parses: 5 jobs, the path filters, and deploys only on a push to `main`.
- **Not provable here:** the GitHub run itself, and whether the Cloudflare token has every permission a deploy needs. The first GitHub run after the push will show both.

**What I set up by hand,** none of it in this repo:
- a Cloudflare API token scoped to account `e1139bdd…` only;
- the GitHub environments `staging` and `production` (with me as required reviewer, `main` only), each with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as environment secrets.

**The choice-only eval gate** (its own commit, 23 December):
- **Export:** `npm run evals:export-tools` writes `evals/tools.json`, which is git-ignored and made fresh from each build.
  - `test/export-tools.test.ts` connects an MCP client in memory to `createServer()` and asks `tools/list`, so the export is the real wire answer: JSON Schema inputs and annotations, plus the server instructions. It needs no database and no sign-in.
  - The Workers runtime can't write files, so the test hands the export over as Vitest task meta. `scripts/export-tools.ts` reads it back from the JSON reporter and checks it before writing.
- **Scoring:** `npm run evals:ci` runs the export, then `evals.ts --part choice --tools-file evals/tools.json --check-baseline`.
  - It scores the 30 prompts with the Claude API, needing only `ANTHROPIC_API_KEY`. The server's instructions are added to the system prompt, as a client passes them on.
  - `--tools-file` refuses the connector part, which really calls a server and needs a sign-in.
- **The threshold:** `"tool-choice": { "minPasses": 27, "cases": 30 }` in `evals/baseline.json`. The gate fails below it, and also on a partial run: a run that errors halfway can't pass by scoring fewer cases.
  - **27 is provisional.** It's based on the manual pass (Claude 28 passed and 2 partial, ChatGPT 29 passed and 1 partial). Choice-only scoring isn't the same thing, so it should be re-set from the first real run with a key.
- **The rules live in one place:** `scripts/eval-gate.ts`, a pure module. `test/eval-gate.test.ts` checks it offline:
  - a complete export is accepted;
  - nine kinds of broken export are refused, each with its reason;
  - the committed threshold matches `cases.json`;
  - 27 of 30 passes, 26 fails, a partial run fails, and a missing or impossible threshold fails.
- **In the workflow:** with no key, the gate still passes with the "skipped" summary line. With a key, it builds, runs `npm run evals:ci`, and keeps `evals/results/` as a run artifact.
- **Checked here:**
  - the export writes 30 tools and 570 characters of instructions from `learn-mcp-step-18 0.11.0`;
  - with no key, it stops before sending anything;
  - `--tools-file` with the connector part is refused;
  - with a deliberately invalid key, the API refused the first request (401, nothing billed), and the gate **failed** on the partial run, as it should. I deleted that run's result files;
  - typecheck clean, architecture check passed, `test:offline` 22 files, 101 passed, 52 skipped.
- **Not proven:** a real scored run. I have no API credits (decision 2).

## First CI run and the first production deploy (23 December)

**CI run 51159408880** (commit `4e42c7a`, the first push of the workflow):

| Job | Result | Time |
| --- | --- | --- |
| offline | passed | 1 m 15 s |
| database | passed | 5 m 45 s |
| deploy-staging | passed | 35 s |
| eval-gate | passed | 7 s |
| deploy-production | waiting for my approval | |

- **Logs:** not read. Job logs need a GitHub sign-in, and the browser pane had lost it. The database job ends with "Fail if any test was skipped", so passing means nothing was skipped. The eval gate's 7 seconds means it took the "no API key" path. Both are inferences from the job results, not read from the log.
- **The four warnings** (one per job) are all the same: GitHub is deprecating Node.js 20, so `actions/checkout@v4` and `actions/setup-node@v4` are run on Node 24. Harmless; moving to the v5 actions fixes it later.
- **Staging came from CI:** version `6f2ad882`, tag `4e42c7a`, message "CI 4e42c7a", created at 20:24:13 UTC, inside the deploy-staging job's window. Both secrets were still on the staging Worker afterwards, so a CI deploy keeps the secrets already on a Worker.

**Why production's first deploy was local, not CI's:**
- `src/confirm.ts` checks `REQUEST_STATE_SECRET` when the Worker starts ("missing or short means no deploy"), and the CI job sends no secrets. So a first deploy from CI, to a Worker with no secrets, would have been refused. Nothing would have gone live, but the run would have failed.
- I didn't rely on `cf workers secrets update` to create a Worker that doesn't exist yet, because that isn't confirmed.
- So production took staging's path: its first version carried the secrets.
- **Before deploying:** `learn-mcp-step-18` didn't exist (`[10007]`) and its URL answered 404. Production D1 had the auth migrations, and both production Neon branches were migrated (16 tables each). The bundled code (`src`, `widgets`, `skills`, config) was identical to `4e42c7a`.

**The deploy:**
- **First try:** failed before `cf` started. I passed `--message "…"` through `npm.cmd`, and cmd split the quoted text (`'C:\Program' is not recognized`), the same lesson as `db:tier`. Nothing reached Cloudflare. My command then deleted `.dev.vars.deploy` anyway, so I made it again.
- **Second try:** `cf deploy --prebuilt --mode production --provision=false --profile step16 --secrets-file .dev.vars.deploy`, run with node directly and no `--message`, after `npm run build:production`.
  - The file held only the two secret lines from `.dev.vars.production`: no byte-order mark, both at least 32 characters, and both different from staging's. It was deleted right after the command.
- **Version:** `fdff5baa-4f57-4339-ad45-a184f8b316b9`, production's only deployment so far.
  - Durable Objects: "Created: CompanyEvents, UserState".
  - Bindings: production's own D1, KV, two Hyperdrive configs, four queues (as producer and consumer) and the Workflow `learn-mcp-step-18-sales-report`.
  - Rate limits: `AUTH_LIMIT` (10/60 s) and `REGISTER_LIMIT` (5/60 s).
  - `SCOPE_ENFORCEMENT` = `enforce`. Startup time 151 ms.
- **Smoke test:** all 6 checks passed:
  - 401 with no token;
  - `WWW-Authenticate` names production's metadata;
  - the metadata answers 200;
  - its `resource` is production's `/mcp`;
  - its authorization server is production's own `/api/auth`;
  - all three scopes are listed.
- **Secrets on the Worker (names only):** `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`.

**The CI production deploy:** I approved it, and it passed. Version `7d22a3b7-9876-486b-a52b-b4b547e61d41` ("CI 4e42c7a", 21:50:24 UTC) replaced `fdff5baa`, and the job's own smoke test passed. Both secrets were still on the Worker afterwards.

## Production companies, seeding and scopes (23 December)

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `hXAHaLnFZm7owcyTTKfNmmljcxXyZJxQ` | `CzIPHNBamVKstjKvBI3yzTphJujG7nzt` |
| Owner | owner-a+prod@example.com (admin), Claude (web) | owner-b+prod@example.com (admin), ChatGPT |
| Tier | shared (learn-mcp-2 `step-18-production`) | dedicated (learn-mcp-enterprise-2 `step-18-production`) |

- **Separate accounts:** production has its own test accounts (`+prod`), so a client never mixes production with staging or step 17. `whoami` in each client showed the right email before anything was seeded.
- **B's display name** has a typo ("stcokroom b Prod's company"). It's only the name; an admin can rename it.

**Memberships** (production D1, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is the admin of their own company only.

**Loaded, in order:**
1. **Seeded:**
   - A on shared `step-18-production` (`ep-weathered-king`);
   - B on enterprise `step-18-production` (`ep-soft-feather`);
   - each got 5 categories, 13 customers, 14 products, 141 orders, 368 order items and 355 `staging.flat_sales` rows. The seed only inserts (`on conflict do nothing`).
2. **Embedded** (`bge-m3` on Workers AI):
   - A: the standard policies (3 documents, 16 passages) and 14 product embeddings;
   - B: the premium policies (3 documents, 14 passages) and 14 product embeddings.
   - **The scoped delete:** `embed.ts` deletes a document's old passages (`where org_id = $1 and document_id = $2`) before inserting them again. I approved that, since it's limited to one company and one document. It removed 0 rows, because neither company had passages before.
3. **B set to `dedicated`** (`HYPERDRIVE_ENTERPRISE`, "Enterprise test company, its own database (step 18 production)") after its data was in. It ran with node directly, not through `npm.cmd`, because of the Windows quoting lesson. A has no catalog row, so it's on the shared tier.

**Row check** (read-only, all 20 tables with `org_id` on both production branches, before and after):
- **Shared:**
  - A went from 0 rows to all its data;
  - B gained only its catalog row in `tenants` (the catalog lives here);
  - companies with orders went from 6 to 7.
- **Enterprise:**
  - B's data only;
  - **nothing of A's**;
  - companies with orders went from 3 to 4.
- **Unchanged:** every other company's rows in every table on both branches. The `whoami` audit rows (A 1, B 2 on shared) are also unchanged; they were made while B was still shared.

**Granted scopes** (production D1, consent records, names only):
- **Claude** (`client_secret_post`): `stockroom:read`, `stockroom:write`, `stockroom:admin`, `offline_access`.
- **ChatGPT** (public client, `none`): `openid`, `email`, `offline_access`, `profile`, `stockroom:read`, `stockroom:write`, `stockroom:admin`.

These are the same as staging and step 17, so enforce mode lets both clients make their calls.

## CI runs 2 and 3 (23 December)

- **Run 2** (`683e744`, the eval-gate commit):
  - offline, database, deploy-staging and eval-gate passed; staging got `8934ee33`.
  - **I rejected deploy-production on purpose,** because run 3 superseded it. GitHub shows that as "failure" with no step run. Production stayed on `7d22a3b7`.
- **Run 3** (`d8c5eed`, the production notes and screenshots):
  - **First attempt:** deploy-staging failed after the upload, with "Trigger configuration for learn-mcp-step-18-staging was only partially updated". The queue-consumer requests got Cloudflare error **10013** (unknown error), and the trigger changes that had succeeded were rolled back.
  - **What I checked afterwards** (read-only): nothing was broken.
    - Staging served the new version `54aeef17` at 100%.
    - All four staging queues still had `learn-mcp-step-18-staging` as consumer, and the two main queues also as producer.
    - The staging Workflow was still attached, and staging's smoke test passed 6 of 6.
    - Production was untouched on `7d22a3b7`, with its queues and Workflow attached and its smoke test at 6 of 6.
  - **Why a re-run was the fix:** the same token, account and triggers had worked in runs 1 and 2, so it looked like a temporary Cloudflare API error. The commit changed no server code: `src`, `widgets`, `skills` and the config are identical since `4e42c7a`.
  - **"Re-run failed jobs"** (attempt 2) passed:
    - deploy-staging put staging on `2f91a600` at 22:38:08 UTC;
    - eval-gate skipped as expected (no API key);
    - I approved deploy-production.
  - **Production now:** `a32cdf92-ef9b-4f16-9d3a-849271242a6e` ("CI d8c5eed", 22:39:50 UTC), production's third deployment. Both secrets are still on the Worker. Screenshot: `screenshots/ci-full-green-run3.png`.

**Known issue (deferred): the workflow TODO.** Skip the deploy jobs when a push changes only `NOTES.md` or `screenshots/**`. Today the path filter `step-18-deploy-and-test/**` counts notes and screenshots too. So every notes commit redeploys staging (run 3) and asks for a production approval for identical code (runs 2 and 3), and each deploy is another chance for a temporary Cloudflare error.
- A `paths-ignore` on the trigger would also skip the tests for those pushes, which is fine because they change no code.
- The alternative: keep the tests, and let a job that compares the push with the server files decide whether the deploy jobs run.
- Either way, it goes in its own commit.

## Production test plan findings (README prompt 5, 24 December)

I ran `TEST-PLAN.md` on production in claude.ai, Claude Desktop and ChatGPT, from about 01:50 to 03:12 PKT. The full results, with every screenshot, are in the plan's Results section. Summary:
- **claude.ai:** 21 passed, 1 partial.
- **Claude Desktop:** 11 passed.
- **ChatGPT:** 17 passed and 1 partial, plus two first-try failures that passed on rerun.
- **S4 (MCP Inspector, the scope gate): not run.** No client screenshot shows a 403 `insufficient_scope` on production. `test/scopes.test.ts` covers the rule offline.
- **Coverage:** 29 of 30 tools were called in a client, and all 5 widgets were shown.
- **`start_sales_report`: not called from any client.** ChatGPT chose `generate_sales_report` for E4 instead.

**How I checked the claims** (read-only):
- production's audit log, as `stockroom_app` with `app.tenant_id` set: A on the shared branch, B on the enterprise branch;
- A's orders and `order.created` events.

No env file or connection string was printed. claude.ai and Desktop use the same OAuth client, so the audit can't tell them apart.

**Gaps found (no code changed):**
- **No cancel-order tool.** SO-0148 was submitted from a throwaway draft by mistake, and nothing can cancel it. Claude said so itself. It stays as a test order.
- **No cancel-invitation tool** (proposal 6). The H2 invitation stays pending until it expires (26 December, 03:04 PKT).
- **UTC dates** (proposal 8, a known issue). J1's first try in ChatGPT asked for "today" (24 December in Karachi) and got "no changes", because that night's writes are dated 23 December UTC. Orders made between midnight and 05:00 PKT carry the previous day's date. It passed when rerun with "last two days".
- **ChatGPT claimed a settings change it never made** (G2, first pass). It said the alert threshold was Rs 500,000 and "monitoring active" after calling only `get_sales_summary`.
  - Evidence: B's audit has no `update_company_settings` row before 02:52, and ChatGPT's own `get_audit_log` at 02:47 and 02:49 showed none.
  - It passed on rerun with an explicit prompt.
  - A tool description can't stop a model from describing an action it didn't take. Only the audit log, or the tool result, shows what really happened.
- **ChatGPT's wrong arithmetic in the A2 summary.** It said 500 units and Rs 329,855 for C003, but the widget's rows add up to 497 units and Rs 375,855, and its average was wrong too. The server returned the right rows; the mistake was the model adding them up in its reply.
- **The audit log shows who and when, but no details.** There's no invitee email for `invite_member`, no before and after for the playbook or settings, and no document id for `add_policy_document`. It answers "who changed something today", not "what changed". Adding non-personal detail to `subject` (for example a document id or the changed setting names) would help, but an invitee's email is personal data and should stay out.

**Confirmations (checked in the audit log):**

| Write | Client | What the server did | What I saw |
| --- | --- | --- | --- |
| C5 `clear_draft` (A) | Desktop | `input_required`, then `ok`, for each of three clears: 02:30:40→02:30:49, 02:34:30→02:34:54, 02:35:42→02:35:48 | the form; I clicked it each time (not screenshotted) |
| D1 `bulk_import_orders` (A) | web | `input_required` at 02:54:39, `ok` at 02:54:48 | the form; I clicked it (not screenshotted) |
| G3 `update_company_playbook` (A) | web | `input_required` at 03:04:10, `ok` at 03:04:38 | the form; I clicked it (not screenshotted) |
| I2 `add_policy_document` (A) | web | `ok` only, **by design**: `delivery` was a new document | nothing to confirm |
| C5 `clear_draft` (B) | ChatGPT | two-call: `error` (the token) at 02:39:59, `ok` at 02:40:35 after I typed CLEAR | "type CLEAR" in chat |
| G2 rerun `update_company_settings` (B) | ChatGPT | two-call: `error` (the token) at 02:52:29, `ok` at 02:52:35 | a chat confirmation before the first call |
| S3 `remove_member` (B) | ChatGPT | two-call: `error` (the token) at 01:54:35, then `error` "not a member" at 01:54:52 | asked to type the email |

- **The server did its part.** For each Claude write it sent an elicitation (`input_required`), and it acted only after an accepted answer came back. `confirm()` in `src/confirm.ts` returns `{ ok: true }` only after the answer is accepted and its single-use nonce is spent.
- **A person answered them:** I clicked the Claude confirmation form myself in C5 (Desktop), D1 and G3 (claude.ai). I just didn't screenshot it, so those three are passes on the audit rows plus my own confirmation.
- **I2 skipped the confirmation by design** (`src/server.ts`, `add_policy_document`): "replacing an existing document deletes its old rules, and they aren't kept: a yes/no confirmation first. A new document replaces nothing." The code runs `confirm()` only `if (existing.value)`. So the plan's "a confirmation" for I2 was my mistake in writing the plan, not a server fault.
- **The two-call fallback trusts the model to ask.** In the G2 rerun, ChatGPT sent the token back 6 seconds after receiving it, relying on the yes I had given before the first call. That's allowed for a yes/no confirmation (the person had agreed), but it shows the limit: the server can't see whether the person was asked after the token was issued. The typed confirmations (CLEAR, an email) are stronger, because the model must pass on the exact word.

**Other answers from the audit:**
- **E4 used `generate_sales_report`, not `start_sales_report`.**
  - B's audit has `generate_sales_report` at 02:42:37 and no `start_sales_report` row.
  - Report f10156c1… covers 2025-01 to 2025-12 and is waiting for approval.
  - The outcome is right, but `start_sales_report` wasn't exercised in any client. The two tools overlap for a whole year, so this is a candidate for a merge or a sharper description.
- **SO-0144 and SO-0145** (company A) came from **the order form**. Their idempotency keys have the widget's style (`widgets/shared/order-form.ts`, `getRandomValues`), unlike the model's dashed UUIDs on SO-0146 to SO-0148.
  - SO-0144: C012, P003×1, created at 02:17:57 PKT.
  - SO-0145: C013, P002×1, created at 02:21:00 PKT.
  - Both were created by owner-a+prod through Claude's OAuth client. Whether from claude.ai or Desktop is unknown, because both use the same client.

**Tenant isolation:**
- **B's settings change isn't in A's log.** B's G2 rerun `update_company_settings` (02:52) appears only in B's audit, on the enterprise branch. A's `get_audit_log` (J1) said "nobody changed settings", and A's settings are still empty (G1).
- **A sees standard policies, B sees premium.** I1 in claude.ai and Desktop cited A's **standard** discount policy (3% at 100+ units, line 7). ChatGPT cited B's **premium** one (5% above PKR 1,000,000, line 7).
- **Each company saw only its own data:**
  - S2: the cross-tenant question named only each client's own company.
  - F1: A saw its own 10 order events, B saw only its own 2.
  - H1: B's member list is only owner-b+prod.
- **The audit logs don't mix:** A's audit holds only owner-a+prod's rows, and B's only owner-b+prod's.

## CI runs 4, 5 and 6

In all three, offline, database, deploy-staging and eval-gate were green, and I rejected the production approval on purpose, because the commit changed no server code. GitHub shows that as a failed run. **Production stays on `a32cdf92`.**

| Run | Started (UTC) | Commit | What it held | Staging version |
| --- | --- | --- | --- | --- |
| 4 | 22 Dec 22:47 | `91a1985` | notes and screenshots | `bfcc1778` |
| 5 | 23 Dec 22:22 | `b6438f8` | notes, the test plan results and screenshots (`screenshots/ci-run5-rejected.png`) | `1b4e8d45` |
| 6 | 24 Dec 20:07 | `c0aa60c` | the release checklist, rollback helper with its test, and the staging drill | `2eb2131d` |

Eval-gate is green because it skips without an API key (decision 2), not because the evals ran. The workflow TODO would have spared runs 4 and 5 their staging deploy and approval.

## CI runs 7 and 8, and GitHub Actions disabled on my fork (24 to 25 December)

- **GitHub had disabled Actions on my fork.** I found it on 25 December and re-enabled them the same day. The push of `45c80b8` (the oracle) got no CI run, and I didn't start one.

| Run | Started (UTC) | Commit | offline, database, deploy-staging, eval-gate | deploy-production | Staging version |
| --- | --- | --- | --- | --- | --- |
| 7 | 24 Dec 20:27 | `15f25e6` | all passed | "failure", as in the other rejected runs | `d55dd3c4` |
| 8 | 24 Dec 20:42 | `a449e59` (the bootcamp sync) | all passed, the last at 20:51 | **cancelled** at 25 Dec 00:15, still waiting for approval | `4ec753dd` |

- **Run 8 shows as "cancelled" after 3 h 32 min, but only its production job was.** It ran no step. Nearly all of that time was the wait for approval. I don't know what cancelled it, or whether it's connected to Actions being disabled.
- **Staging was deployed by run 8:** version `4ec753dd-5ce0-4fb1-a1f3-311b50e3dd6f` ("CI a449e59"), at 100% since 24 December, 20:51:18 UTC, with its smoke test passed.
- **Staging runs the same server as `45c80b8`:** between `a449e59` and `45c80b8` only `plan.md`, `REVIEW.md`, `verification/oracle.md` and `verification/raw-sales.csv` changed. `src`, `widgets`, `skills`, `policies`, `migrations`, `db`, the configs, `package.json` and the lockfile are identical.
- **Production didn't change:** still `a32cdf92`.

## Verification and review of `d8c5eed` (25 December, after the release)

- **The check:** `VERIFICATION.md`. The server's answers and what the clients showed agree with my oracle, 6 of 6 each. The first ChatGPT run of question 5 was invalid, because it reached production.
- **The review:** `REVIEW.md`, "Review 1": one blocking, three important and four minor findings.
- **Blocking, `invite_member` without a confirmation:** I decided to fix it before the next release. Step 17's server has the same gap. I'm noting it and leaving that folder as submitted.

**The three important findings** (approved by me on 26 December 2026)

1. **No 30-prompt pass on step 18 before the release.** It didn't happen, and nothing here claims it did. The tools and their descriptions were the same as step 17's, which had a full pass. That lowers the risk, but it isn't a check of this server. **Next step:** before 0.12.0 is released, I run the changed tool's case (24) by hand in both clients on staging. A release that changes several tools or the server instructions gets all 30.
2. **UTC dates.** Accepted for now. Orders, reports and filters all use the same UTC day, so the totals agree with each other. Changing it touches every date filter and the rows already stored, so it needs its own plan and tests. **What users will notice:** between midnight and 05:00 in Karachi an order gets the day before, and asking for the Karachi date is refused as a future date. **Next step:** proposal 8, at the end of the bootcamp.
3. **`start_sales_report` and `generate_sales_report` overlap.** Accepted for now. Both build a correct report, and neither publishes one without an admin's approval. The first is for clients without MCP Tasks. **Next step:** with the deferred proposals, decide whether to merge them or make their descriptions clearer, then rerun cases 19 to 21 in both clients.

## cf CLI finding: `--versions @file` doesn't work (24 December)

- **What happens:** in cf 1.1.0, `cf workers deployments create --versions @versions.json` fails with "Invalid JSON in --versions. Expected valid JSON.", with an absolute or a relative path, even though `--help` lists that form.
- **What works:** inline JSON. The dry run showed the right request body.
- **What I did:** `scripts/rollback.ts` passes inline JSON as one argument and starts `node.exe` directly with `shell: false`, so no shell can strip the quotes.
- **How it was caught:** by the dry run, before anything changed on staging.

## Practice rollback on staging (README prompt 6, 24 December UTC)

**Reason:** practice only. Nothing was wrong with the release. The procedure is in `RELEASE.md`, section 6.

**What it proves:** the procedure, not a behaviour change. Both versions have the same server code: between their commits (`91a1985` and `b6438f8`), only `NOTES.md`, `TEST-PLAN.md` and screenshots changed.

- **Newest version:** `1b4e8d45-5f1d-406f-af7f-65ff4d34d8b9` (CI b6438f8)
- **Older version:** `bfcc1778-7fde-458e-a7f2-b306b387f013` (CI 91a1985)

Every change went through `scripts/rollback.ts --mode staging`, without `--bypass-deployment-checks`.

| Step | Time (UTC) | Deployment ID | Traffic after | Smoke |
| --- | --- | --- | --- | --- |
| Before | 23 Dec 22:30:00 | `bc2ee44c-9b3c-4910-807b-e678d7275093` (CI) | `1b4e8d45` 100% | not rerun |
| 1. Roll back | 24 Dec 19:51:12 | `adfb2178-1ea5-460f-bc26-701882597c5b` | `bfcc1778` 100% | 6/6 |
| 2. Roll forward | 24 Dec 20:02:12 | `19a5c5e1-1ecd-445a-b65d-03ea27a2183b` | `1b4e8d45` 100% | 6/6 |
| 3. Gradual split | 24 Dec 20:02:33 | `6842e3a4-0839-48eb-86dc-35b431369d11` | `1b4e8d45` 90%, `bfcc1778` 10% | 6/6 |
| 4. **Final** | 24 Dec 20:02:51 | `be8b5cfc-9524-4497-9991-a0912506482d` | `1b4e8d45` 100% | 6/6 |

**My check in claude.ai, while staging was on `bfcc1778`:**
- `whoami`: owner-a+staging@example.com, admin, shared tier (`screenshots/rollback-staging-whoami.png`).
- `list_orders` for C003 since 2026-03-01: 16 orders, Rs 375,855, in the orders-table widget (`screenshots/rollback-staging-orders-1.png`, `rollback-staging-orders-2.png`).

**Other checks:**
- **Dry runs:** I checked the request body before the rollback and before the split.
- **Queues:** all four staging queues had the same producers and consumers before, after the rollback and at the end.
- **Workflow:** no staging report was running, queued or waiting before the rollback.

**Final `deployments list` (the newest six; author email left out):**

```text
created_on (UTC)      deployment source  message          versions
2026-12-24T20:02:51Z  be8b5cfc   cf_cli  -                1b4e8d45 100%
2026-12-24T20:02:33Z  6842e3a4   cf_cli  -                1b4e8d45 90%, bfcc1778 10%
2026-12-24T20:02:12Z  19a5c5e1   cf_cli  -                1b4e8d45 100%
2026-12-24T19:51:12Z  adfb2178   cf_cli  -                bfcc1778 100%
2026-12-23T22:30:00Z  bc2ee44c   cf_cli  CI b6438f8       1b4e8d45 100%
2026-12-22T22:55:35Z  2c4daf4f   cf_cli  CI 91a1985       bfcc1778 100%
```

**Limits of the drill:**
- The split ran for about 18 seconds, so it proves the command, not a watched gradual rollout. The smoke test can't tell which version answered.
- A deployment made by the helper has no message in the list, so the reason for a rollback has to be written here.
- Production was not part of the drill.

## Incident: an owner connection string pasted into a chat (20–21 December)

**What happened:** while setting up the step 18 branches, I pasted a `neondb_owner` connection string for learn-mcp-2 into the Claude chat by mistake. Claude didn't use it, write it to a file or repeat it, and asked me to reset the password.

**What I did:**
- **Reset `neondb_owner`'s password** on every learn-mcp-2 branch that accepted the pasted one: the graded branches for steps 13 to 17, `production` (the project's root branch), and the three step 18 branches (`step-18-production`, `-staging`, `-dev`).
- **Child branches keep their own copy of a role,** so a reset on one branch doesn't reach the branches made from it. Each branch had to be reset on its own.
- **Read-only check afterwards:** each endpoint got a connect and `select 1` with the pasted password, nothing else. All the graded endpoints for steps 13 to 17 and the six step 18 strings now refuse it. The root branch's endpoint isn't in any of my files, so it was reset but not tested.
- **`stockroom_app` wasn't touched on any older branch.**

**Why the live servers were never affected:**
- Every live Hyperdrive config, for steps 11 to 17 on both accounts, connects as `stockroom_app`, not the owner. Their configs were read to check this.
- No Worker holds a connection string: their secrets are only `BETTER_AUTH_SECRET` (and `REQUEST_STATE_SECRET` from step 16).
- No GitHub workflow uses a database secret: the step 17 CI database job runs on a throwaway Postgres container.

**Left over:** the `MIGRATION_DATABASE_URL` lines in `.dev.vars.step-13` … `.dev.vars.step-17` now hold old owner passwords. They're only for my own migrate and seed scripts on those graded branches, and get a new string if I ever need them.

**Lesson:** connection strings go straight from the Neon console into the git-ignored file in my editor, never into a chat. If one slips, reset the role on that branch **and on every branch made from it or its parent**, then check which endpoints still accept the old password.

## Fix: `invite_member` asks the person first (version 0.12.0, 25 December)

**What changed:** the only server change I approved after Review 1.
- **Before anything is written,** `invite_member` looks up what inviting that email would do, and asks with the existing `confirm()` helper: a form in Claude, two calls with a token in ChatGPT.
- **The question** names the email and the role. For an admin it adds "This gives admin access", and for a pending member invitation it says "Raise the pending invitation … from member to ADMIN".
- **The confirmation is tied to** the company, the user, the client, the email and the role. It works once, for five minutes. A changed email or role needs a new one.
- **Renewing asks too,** even with the same role, because it extends how long the person can join.
- **Also updated:** the tool's description, `destructiveHint: true`, `SECURITY.md` (R2), eval case 24, `TEST-PLAN.md` (H2), and the version in `package.json`, the lockfile and the server.

**Proof that the test catches it:** the same seven tests in `test/invite-confirm.test.ts`, before and after the fix, on `step-18-dev`.
- **Old code:** all 7 failed. The main one: "nothing may be written before the person confirms: expected [ { …(5) } ] to deeply equal []". The offline tool-contract test 5 failed too.
- **New code:** all 7 pass.

**Checks (25 to 26 December):**
- Typecheck and architecture check: pass. Offline list: 117 passed, 52 skipped because they need a database.
- **All 55 test files, live on `step-18-dev`: every one of the 484 tests passed, but not in one clean run.**
  - **An earlier start was cut off from outside** and isn't counted.
  - **The full run:** 409 passed, 50 failed, 25 skipped. Neon dropped hundreds of connections while three test processes ran at once.
  - **I reran the 12 files with failures.** 11 passed. In the cross-tenant file one test, a queue message naming the other company, hit its 15-second limit three times.
  - **That test passed when repeated with a 60-second limit,** set on the command line. No test file or assertion was changed to get a pass.
- **The one clean run still to come is CI's database job,** on a local Postgres.

**What it doesn't fix:** in ChatGPT the server can't see whether the model really asked the person before sending the token back (`SECURITY.md`, "The two-call fallback's limit").

**Status:** released to production on 26 December, as part of 0.12.1 (below).

## Fix: who has to confirm, in ChatGPT (version 0.12.1, 26 December)

- **What I found on staging (0.12.0, commit `d424c0f`):** `invite_member` worked in Claude but couldn't be completed in ChatGPT. It read "Ask the person first" as the invited person's agreement, even after I said I was the admin confirming.
- **The fix is wording only:** it now says the user of this chat must agree, not the person named in the request. The confirmation's rules didn't change.
- **Refresh ChatGPT's connector after any release that changes a tool's inputs.** It still had the old tool list, without `confirmation_token`, until I refreshed it.
- **Left on staging:** company A has a pending invitation for teammate-a@example.com, from the Claude check. It expires after 48 hours.
- **Proven on staging (version `3dc1a370`):** ChatGPT asked me, I said yes, and the invitation was created (`verification/browser/invite-B-chatgpt-0.12.1.png`).

**My decisions for this release (26 December):**
- **Accepted: ChatGPT's wrong wording in question 5.** As B, it called B's own 15% "the other company's". The server returned only B's own rule; the client described it wrongly.
- **One-time exception: eval cases 16, 17, 24, 25, 27, 28 and 29 were not run on 0.12.1.** I don't claim they passed. Only the confirmation text changed, the logic didn't, CI's full suite is green, and `invite_member`, the tool that had failed, was completed in ChatGPT.
- The full evidence is in `VERIFICATION.md` and `REVIEW.md`, "Review 2".

**Released to production (26 December, 18:36 UTC):**
- **Version:** `2f32640c-4dc6-4f3c-9fa3-05a101b87bab` at 100%, from CI run 12 (commit `95ab61a`, the same server code as `51b9344`). I approved it. I rejected run 11 because run 12 replaced it.
- **Checked after the release:**
  - The production smoke test passed 6 of 6.
  - `whoami` was right in both clients, and both calls are in the production logs on this version: owner-a+prod, shared, in claude.ai (18:39:43 UTC), and owner-b+prod, dedicated, in ChatGPT (18:44:29 UTC).
- **Not tried on production after the release:** `invite_member`. It was only tried on staging.
- **Rollback target:** `a32cdf92`.

## Known issues

**Deferred to the end of the bootcamp** (step 17's proposals, not built in step 18):
- **Proposal 4:** no `list_policy_documents` tool, and no confirmation when a new policy document repeats an existing title.
- **Proposal 5:** no `get_company_playbook` tool.
- **Proposal 6:** no `cancel_invitation` tool, so a wrong invitation stays open until it expires.
- **Proposal 7:** the audit log's next-page cursor isn't in the text the model reads.
- **Proposal 9:** `updated_by` shows a user ID, not an email.
- **Proposal 10:** no notice when a draft's customer changes.
- **Proposal 11:** small fixes, such as the sales chart's average shown with one decimal.
- **Proposal 12:** architecture rule 11 isn't written.
- **Proposal 13:** the eval case fixes aren't made.
- **CI skip TODO:** a push with only notes or screenshots still redeploys staging and asks for a production approval.

**Not planned for a date:**
- **Proposal 8 (time zone):** dates are UTC days, not Karachi days. `create_order` stamps today's UTC date, so between midnight and 05:00 in Karachi an order is dated the day before. Carried over from step 17.

## Reflection

1. Seekha: Is step mein waqt bohat laga lekin seekhne ko bhi bohat mila. Step 17 ke evals aur is step ka test plan manually kar ke samajh aaya ke prompt ke baad kaun sa tool call hota hai aur kab hota hai. Ye bhi seekha ke errors ko kam se kam kaise karte hain.
2. Mushkil: Sab se mushkil manual evaluation thi. Lekin ek ek kar ke khud karne se meri skill strong hui.
3. Aage: Main tools ko is tarah behtar design karna seekhunga ke evals mein kam se kam errors aayein.
