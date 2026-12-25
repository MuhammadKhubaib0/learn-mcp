# Production plan: Stockroom step 18

> **Written on 25 December 2026, after production version `a32cdf92` was released** (22 December 2026, 22:39 UTC, from commit `d8c5eed`). I approved the plans below in chat, before the work they describe. This file was added later, when the step's README began asking for one.

**What is copied and what is new:**
- **The three plans are copied word for word** from the conversation where I approved them, mistakes included. Only the heading levels changed. Plan B leaves out an unrelated commit message before it and a note about a running test after it.
- **"What changed from the plan"** at the end is new. It says where the work differed.

| Plan | Written (UTC) | Approved by me (UTC) |
| --- | --- | --- |
| A. Copy and setup (README prompt 1) | 20 December, 21:23 | 20 December, 21:29 |
| **B. Production setup (README prompt 2)** | 21 December, 19:13 | 21 December, 19:18 |
| C. CI/CD (README prompt 4) | 22 December, 19:18 | 22 December, 19:26 |

The test plan is in `TEST-PLAN.md`, and the release and rollback procedure is in `RELEASE.md`.

## Plan A: copy and setup

Here's the plan for step 18's copy and setup. I've read AGENTS.md and the step 18 README. Nothing is created, copied or changed yet.

### Limits: everything fits

| Resource on account `e1139bdd…` | Used now (steps 16 + 17) | Step 18 adds | Total |
|---|---|---|---|
| **Hyperdrive** (10 allowed) | 4: `learn-mcp-step-16`, `-16-enterprise`, `-17`, `-17-enterprise` | **4**: shared and enterprise for **staging** and **production** | **8 of 10** |
| D1 (10 allowed) | 2 | 2: `learn-mcp-step-18-staging-auth`, `learn-mcp-step-18-auth` | 4 |
| KV | 2 | 2: `learn-mcp-step-18-staging-settings`, `learn-mcp-step-18-settings` | 4 |
| Queues | 8 | 8: 4 per environment (imports, imports-dlq, events, events-dlq) | 16 |
| Workers | 2 | 2: `learn-mcp-step-18-staging`, `learn-mcp-step-18` (production) | 4 |

**Dev needs no Hyperdrive, D1 or KV in the cloud.** Locally, `cf dev` and the tests use local D1 and KV and connect straight to the Neon `step-18-dev` branches through the `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_*` lines, as in step 17. That leaves 2 Hyperdrive configs free. Nothing used by step 16 or 17 is touched.

### What I'll copy

From `step-17-testing-and-observability/` into `step-18-deploy-and-test/`:
- **Code and config:** `src/`, `widgets/`, `test/`, `scripts/`, `db/`, `migrations/`, `policies/`, `skills/`, `auth.schema.ts`, `cloudflare.config.ts`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.mts`, `vitest.config.ts`, `.npmrc`, `.gitignore`, `.dev.vars.example`.
- **Rules and records:** `ARCHITECTURE.md`, `SECURITY.md`, `OBSERVABILITY.md`.
- **Evals:** `evals/cases.json`, `evals/baseline.json`, `evals/retrieval.json`, plus a fresh, empty `evals/results.md` template.

**Skipped:**
- the bootcamp's `README.md`, `NOTES.md`, `claude.png`, `chatgpt.png`, `screenshots/`;
- step 17's eval evidence (`results.md`, both tallies, `evals/screenshots/`);
- `node_modules/`, `.cloudflare/`, `.wrangler/`, `dist/`, every `.dev.vars*` except the example, and the generated `src/*.generated.ts`.

Step 17 is already on `cloudflare.config.ts` and Vite, so there's no `cf migrate`.

### What I'll rename (step 17 → 18)

- **Workers:** `learn-mcp-step-18` (production) and `learn-mcp-step-18-staging`. The server name in `src/server.ts` stays `learn-mcp-step-18`, with version 0.11.0.
- **Sign-in URLs:**
  - production: `BETTER_AUTH_URL` = `https://learn-mcp-step-18.kmtmf54mvm.workers.dev`
  - staging: `BETTER_AUTH_URL` = `https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev`
- **Queues and Workflows:** `learn-mcp-step-18-…` for production and `learn-mcp-step-18-staging-…` for staging. Workflow names are unique per account, so each environment gets its own.
- **Rate-limit namespaces:** `1801`/`1802` (production) and `1811`/`1812` (staging).
- **Scripts:** `package.json` scripts, every `step-17` mention in `scripts/`, `src/`, `test/`, the skills and the three `.md` files, and `compatibilityDate` = today in UTC (`2026-12-20`).
- **IDs:** every step 17 ID (D1 `b0609a45…`, KV `78e76d66…`, Hyperdrive `971560fe…` and `415230f8…`) becomes a `TODO` placeholder.

Afterwards I'll run a search showing no `step-17`, `1701`/`1702` or step 17 ID is left, including in `package.json`. Words that mean step 17 itself, like "from step 17", stay.

**One config with modes:** `defineConfig` can take a function that receives the `--mode` flag, and the copy step only lays that out. The full switch on mode is prompt 3. I'll make it **fail closed**: Vite defaults to `production` when building, and `cf deploy` without `--mode` leaves the mode unset. So a deploy without an explicit `--mode staging` or `--mode production` will stop with an error instead of picking an environment.

### What I'll create, only after your approval for each

- **D1 and KV:** both D1 databases (auth migrations applied with `--local` first, then remote) and both KV namespaces, with `--profile step16`.
- **Queues:** the 8 queues, each environment's DLQs first.
- **Env files** (git-ignored), from `.dev.vars.example`, each with new random `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` values written into the file and never printed:
  - `.dev.vars` for dev;
  - `.dev.vars.staging` and `.dev.vars.production`, holding the Neon strings for migrations, seeding and connector passwords.
- **NOTES.md:** why there's no custom domain, why the release uses a manual eval pass, and proposal 8 as a known issue.

The deploys themselves wait for your "deploy".

### What you do by hand

**1. Neon branches (6 in all).** Auto-delete Never, as before. In **learn-mcp-2** (shared tier) and in **learn-mcp-enterprise-2** (Singapore), make the same three:
- `step-18-production` from `step-17`;
- `step-18-staging` from `step-18-production`;
- `step-18-dev` from `step-18-staging`.

Neon's free plan allows **10 branches per project**. learn-mcp-enterprise-2 has room (main plus 4 for steps 16 and 17, so 8 after this). Please check learn-mcp-2's branch count before creating, and tell me the number if it's over 7.

**2. Connection strings.** Owner role, the DIRECT string (no `-pooler`). Paste each into its file yourself, never in chat:

| File | `MIGRATION_DATABASE_URL` (learn-mcp-2) | `ENTERPRISE_MIGRATION_DATABASE_URL` (enterprise-2) |
|---|---|---|
| `.dev.vars` | `step-18-dev` | `step-18-dev` |
| `.dev.vars.staging` | `step-18-staging` | `step-18-staging` |
| `.dev.vars.production` | `step-18-production` | `step-18-production` |

Leave the connector lines empty: `npm run db:connector…` fills them when I set the `stockroom_app` passwords.

**3. Hyperdrive.** I'll give you 4 `npx cf hyperdrive create … --profile step16` commands to run in your own terminal (they hold a database password). After that I read the IDs and turn caching off.

**4. Secrets for each Worker.** At deploy time, the same `.dev.vars.deploy` file method as before, once for each environment.

### Your three decisions, in the plan

1. **No custom domain.** Staging and production are separate workers.dev Workers on this account. The reason goes in NOTES.md, including practice question 8's point: tokens are bound to the URL, so staging and production tokens can't be swapped.
2. **No API credits.** The CI eval gate is written (prompt 4) but needs a key. Production releases use a manual eval pass, with the reason in NOTES.md.
3. **Proposals 4–7 and 9–13** are built after the copy and the environments, each with its own test, with rules and code in separate commits. Proposal 8 stays a known issue.

One more thing to know: the submission checklist for step 18 includes a **project defence video**, because step 18 is a milestone.

**My approval:**

> The plan is approved.

## Plan B: production setup

**2. Prompt 2: the production setup (plan only; nothing created, deployed or committed)**

### Already done in prompt 1

| Part | Staging | Production | Status |
|---|---|---|---|
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` | **done** in config (`--mode`), not deployed |
| URL (no custom domain, decision 1) | `…-staging.kmtmf54mvm.workers.dev` | `learn-mcp-step-18.kmtmf54mvm.workers.dev` | **done**: `BETTER_AUTH_URL` per mode, so each environment has its own token audience |
| D1 (sign-in) | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` | **done**, auth migration applied |
| KV (settings cache) | `…-staging-settings` | `…-settings` | **done** |
| Neon, shared tier (learn-mcp-2) | `step-18-staging` | `step-18-production` | **done**: migrated to 0019, connector password set |
| Neon, enterprise tier (enterprise-2) | `step-18-staging` | `step-18-production` | **done**, same |
| Hyperdrive (stockroom_app, caching off) | 2 configs | 2 configs | **done** |
| Queues and DLQs | 4 `…-staging-*` | 4 `learn-mcp-step-18-*` | **done**: created, and the consumers attach at deploy |
| Workflow | `…-staging-sales-report` | `learn-mcp-step-18-sales-report` | **in config**, created at first deploy |
| Durable Objects (`UserState`, `CompanyEvents`) | per Worker | per Worker | **in config**: each Worker gets its own namespaces at first deploy, so staging objects can't reach production's |
| Rate limits | 1811, 1812 | 1801, 1802 | **done** |
| Secrets (`BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`) | in `.dev.vars.staging` | in `.dev.vars.production` | **generated**, not yet on the Workers |

### Still missing

1. **Secrets on each Worker.** At the first deploy of each environment, copy only the two secret lines from that environment's file into a temporary `.dev.vars.deploy`, deploy with `--secrets-file`, then delete the file. The Worker never gets a connection string.
2. **First deploys: staging, then production, only on your "deploy".** Then check `/mcp` gives 401, each Worker's protected-resource metadata names **its own** URL, and the rate-limit bindings were accepted.
3. **Companies and data in each environment.** This is the biggest gap.
   - **Why:** each environment's D1 is new, so you sign up and create the companies again. That gives **new company IDs**. The Neon branches still hold step 17's companies under the **old** IDs, which no D1 has.
   - **What to do:** after you sign in, I look up the new IDs, then seed and embed A and B on each branch, and set B to dedicated in each environment's tenants catalog, as in step 17.
   - **Step 17's old rows stay on the branches.** They're unreachable, because no token can name those companies. Deleting them would be destructive SQL, so I'd only propose it if you want it.
4. **Separate test accounts per environment.** Use, for example, `owner-a+staging@example.com` for staging, so a client never mixes the two. This is the step 17 lesson: check `whoami` after every reconnect.
5. **Migrations order for later releases:** expand, then deploy, then contract (practice question 15). Run `db:migrate:all:staging` before a staging deploy and `db:migrate:all:production` before production, with each migration backward-compatible with the running version.
6. **Cross-tenant suite against staging before each production release** (the checklist item).
   - **How:** a `test:staging` script that runs the same suite on this machine with the **staging** connector strings in place of dev's. That's the real staging data and roles, through the same code.
   - **The cost:** it leaves test companies on the staging branch.
   - **Settled in prompt 4.**
7. **CI and the deploy pipeline (prompts 3 and 4):**
   - `cf build --mode X`, then `cf deploy --prebuilt`;
   - a GitHub environment **staging**, deployed automatically on main;
   - a GitHub environment **production** with you as the required reviewer;
   - the eval gate written but needing a key (decision 2).
   - **What you'd do by hand:** create a Cloudflare API token scoped to this account's Workers, D1, KV, Queues, Hyperdrive and Workflows, and add it as a GitHub secret. Never paste it here.
8. **Releases (prompt 6):** versions with a gradual rollout (upload a version, deploy it to a percentage, then 100 % or roll back), a practice rollback, and what to watch in logs and traces.
9. **Then the step 17 proposals** (decision 3), each with a test, released through staging to production.

### Costs and limits to keep in mind

- **Neon:** 3 more branches per project, each with its own compute that scales to zero when idle. Staging and production only wake when used.
- **Cloudflare free plan:** 4 Workers on the account, 4 D1, 8 of 10 Hyperdrive configs. The free plan's 10 ms CPU limit per request is the item NOTES.md already tracks.
- **Two Workers in front of clients** means two connectors in Claude and ChatGPT if you test both. For the submission, the checklist needs **production** passing the cross-client test plan.

**My approval, with one addition:**

> The plan is approved, with one addition for prompt 4: the CI deploy jobs must run only when files under step-18-deploy-and-test/ change (path filters), because every step lives on the same main branch; a later step's push must never deploy step 18.

## Plan C: CI/CD

Here's the prompt 4 plan. It's a plan only: nothing is created, and no workflow file exists yet.

### One workflow: `.github/workflows/step-18-ci.yml`

```text
on: push and pull_request, paths: step-18-deploy-and-test/** and the workflow file itself
     (so no other step's push ever runs or deploys step 18)

offline ──► database ──► deploy-staging ──► eval-gate ──► deploy-production
                         (main only)        (skips with    (environment "production":
                                             no key)        waits for your approval)
```

1. **`offline`** (every push and PR), as in step 17:
   - `npm ci`, then `npm run typecheck`, `npm run check:architecture` and `npm run eval:retrieval:ci`;
   - **`npm run test:offline`**, the single list we made last commit.
2. **`database`** (every push and PR): the same as step 17's job.
   - A throwaway `pgvector/pgvector:pg18` service container, with Neon's roles recreated, both databases migrated, and the connector password set.
   - Then the whole suite, cross-tenant included.
   - It uses no secrets and never touches Neon or Cloudflare.
3. **`deploy-staging`** (only on a push to `main`, after both checks):
   - **Build and deploy:** `npx cf build --mode staging`, then `npx cf deploy --prebuilt --mode staging --provision=false`, in the same job, so it deploys exactly what it built. `cf` itself refuses a build made in another mode.
   - **Smoke test** on staging's `/mcp`:
     - `POST` with no token must give 401, with `WWW-Authenticate` naming staging's metadata;
     - the metadata's `resource` must be the staging URL;
     - its `scopes_supported` must list the three Stockroom scopes.
   - **The `--profile step16` question:** CI has no `cf` profile, so this job won't use the `deploy:*:prebuilt` npm scripts, which pass `--profile step16`. It calls `cf` directly with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from GitHub secrets; `cf` reads both. Your local scripts stay the same.
   - **Secrets:** CI never uploads Worker secrets. The two secrets are already on each Worker, and a new version keeps them. After the first CI deploy, I'll check with `cf workers secrets list` that they're still there (names only).
   - A **concurrency group** stops two deploys of the same environment from overlapping.
4. **`eval-gate`** (after staging; your decision 2):
   - **With no key:** if the `ANTHROPIC_API_KEY` secret isn't set, the job writes a summary line and passes. It doesn't silently disappear. The line says: "Eval gate skipped: no ANTHROPIC_API_KEY. This release uses the manual eval pass (NOTES.md)."
   - **One thing I found:** `npm run evals` can't run in CI as it is, because both its parts open a **browser sign-in** to get a token. I propose a **choice-only** mode for CI that needs no sign-in:
     - a small offline Vitest step reads `tools/list` from the Worker in-process, from the exact build being released, and saves the definitions to `evals/tools.json`;
     - then `npm run evals -- --part choice --tools-file evals/tools.json` scores the 30 prompts against them;
     - it fails if the score drops below a threshold kept in `evals/baseline.json`.
   - The **connector** part, which really calls staging, stays a manual run, like your manual pass. This is new script code, so it would land in its own commit with a test.
5. **`deploy-production`**:
   - It runs in the GitHub environment **`production`**, with **you as the required reviewer**, so it waits after staging (and the eval gate) until you click **Approve**.
   - It does `npx cf build --mode production`, then `cf deploy --prebuilt --mode production --provision=false`, then the same smoke test against the production URL.

### The cross-tenant suite against staging before a production release

- **In CI:** the cross-tenant suite already runs on every push in the `database` job, so CI proves the **code** isolates companies.
- **Staging's real data and roles:** I recommend running the suite **from your machine**, not from GitHub.
  - **Why not GitHub:** the live suite needs staging's owner connection strings, which would mean putting database owner passwords into GitHub secrets. Our incident note says no Worker or CI holds an owner string; let's keep that true.
  - **The script:** a `test:staging` script runs `tenancy/cross-tenant.test.ts` with `.dev.vars.staging`, through Hyperdrive's local string as the connector.
- **The release checklist (prompt 6):** "`npm run test:staging` green, recorded in NOTES.md" becomes the step before you click **Approve** on the production job. Your approval is the gate.
- **The cost:** it adds test companies to the staging branch, as the dev branch already has. They're harmless and can't be reached from staging's sign-in.

### What you do by hand

**1. A Cloudflare API token, on your phone.** Go to **Manage Account → Account API Tokens → Create Token**, start from the **Edit Cloudflare Workers** template, and set:
- **Account resources:** include **only** the account `e1139bddde18b3535808eb87e70ed2db`. **Zone resources:** none (we use workers.dev).
- **Keep these from the template:** Workers Scripts Edit, Workers KV Storage Edit, Account Settings Read, Workers Tail Read. **Remove** Workers R2 Storage and Workers Routes, since we don't use them.
- **Add these,** which the template doesn't include:
  - **Queues: Edit**, because a deploy attaches the consumers;
  - **Workflows: Edit**, because a deploy registers the Workflow;
  - **D1: Read** and **Hyperdrive: Read**, for the bindings.
- **Name and expiry:** a name such as `learn-mcp-step-18-ci`, and an expiry date, for example 90 days.

I can't test the token myself. If the first CI deploy fails with a permission error, its log will name the missing permission; add only that one.

**2. GitHub secrets and environments**, at github.com → your fork → **Settings**:
- **Settings → Environments → New environment** `staging`, with no reviewers. Add **environment secrets**:
  - `CLOUDFLARE_API_TOKEN`: paste the token there, on GitHub, never here;
  - `CLOUDFLARE_ACCOUNT_ID`: `e1139bddde18b3535808eb87e70ed2db`.
- **New environment** `production`:
  - tick **Required reviewers** and add yourself;
  - under **Deployment branches**, choose **Selected branches** → `main`;
  - add the **same two secrets**. They're the same token, but production's copy is only released after your approval.
- **Optional, later:** a repository secret `ANTHROPIC_API_KEY`. Without it, the eval gate skips with its message.

**3. Nothing else.** CI needs no Neon secrets: the database job uses its throwaway container. The Worker secrets stay on the Workers.

### What I'd build after your yes

- the workflow file;
- the smoke-test script, `scripts/smoke.ts`, taking the environment URL as an argument;
- the `test:staging` script;
- a `NOTES.md` section.

If you also say yes to the choice-only eval mode, it lands in a **separate commit** with its own test, as you prefer rule and code changes kept apart. I'll run everything locally that can run here; the first real proof is the first GitHub run after you push.

**My approval:**

> Plan approved, including the choice-only eval mode for CI (in its own commit with its own test, after the workflow commit).

## What changed from the plan

Written on 25 December, from `NOTES.md`.

**Not done as planned**
1. **Step 17's proposals weren't built.** Plans A and B put proposals 4 to 7 and 9 to 13 in this step. On 25 December I deferred them to the end of the bootcamp, so step 18 has the same 30 tools as step 17.
2. **No full manual eval pass was recorded on step 18's server before the release.** Plan A said production releases use one, because there are no API credits. The 30-prompt pass on record is step 17's. For step 18, both clients were checked with a few calls on staging before the release, and `TEST-PLAN.md` was run on production after it.
3. **Production has never had a gradual rollout.** Plan B mentioned one. Production releases went straight to 100%. A 90/10 split was practised on staging only, on 24 December.

**Done differently**

4. **The mode guard needed a second fix.** Plan A said a deploy without `--mode` would stop. The first version didn't catch Vite's default mode, so a dry run of a bare `cf deploy` was headed for production. It was fixed before any deploy: production now needs `--mode` written on the command line.
5. **Production's first deploy was made from my machine, not by CI.** The Worker refuses to start without its secrets, and CI never sends any. Later production deploys came from CI after my approval.
6. **`test:staging` cleans up after itself.** Plans B and C said it would leave test companies on the staging branch. Its clean-up deletes the rows of the companies that run created. A's and B's rows were the same before and after.

**Found along the way**

7. **A fault in the test client, not the server:** overlapping test calls could send another test user's token. It was fixed in the test code, with its own test.
8. **CI run 3 failed once** at deploy-staging with Cloudflare error 10013, while queue triggers were being updated. Re-running the failed jobs passed.
9. **`cf` 1.1.0 refuses `--versions @file`,** so the rollback helper sends the versions as inline JSON.

**Approved after the release**

10. **`invite_member` asks for a confirmation (version 0.12.0).** The review of `d8c5eed` found that it gave access without one. My approval, on 25 December: "Fix it now. I approve this one server change only: invite_member asks for confirmation before it creates an invitation or raises a pending one's role." The code also asks before a plain renewal, because a renewal writes too: it extends how long the person can join.

**Added by the README after the release:** the verification gate (`VERIFICATION.md`), this file and `REVIEW.md`. None of them gated `a32cdf92`.
