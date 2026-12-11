# Step 13 notes: Durable Jobs with Cloudflare Workflows

**Live server:** https://learn-mcp-step-13.khubaibmuhammad464.workers.dev/mcp (version `4dfaf693`, second Cloudflare account `b27bd3a5…`).

**Defence video:** not needed, step 13 is not a milestone (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup: step 13 as its own step

Copied from step 12 by following "Copying a step" in AGENTS.md, so step 13 deploys as `learn-mcp-step-13` beside the earlier steps and shares none of their resources.

- **Copied:** 137 files, including `.dev.vars.example` and `.dev.vars.ai` (git-ignored, copied without opening it). Not copied: `README.md`, `NOTES.md`, the screenshots, `.dev.vars`, `.dev.vars.step-12`, `node_modules/`, `.wrangler/`, `widgets/dist/` and `src/*.generated.ts`.
- **Renamed:** 102 replacements in 32 files. These cover the Worker and server name, `package.json` and the lockfile, and the `:step-13` scripts that read `.dev.vars.step-13`. They also cover `step-13-dev`, `BETTER_AUTH_URL`, the skills' `server:` field, the burst script's URL and the queue names. Comments that say a feature came "(step 12)" were kept, because they record history.
- **`compatibility_date`:** 2026-12-11 (UTC).

**Resources on account `b27bd3a5…`** (checked with `wrangler whoami` first):

| Resource | Name | ID |
| --- | --- | --- |
| D1 (auth migration applied locally and remotely) | `learn-mcp-step-13-auth` | `da017cc5-0aa8-445b-9301-cd090840fb72` |
| KV | `learn-mcp-step-13-settings` | `bba544ba5951412b8da06d4885ebbcc7` |
| Queue | `learn-mcp-step-13-order-imports` | |
| Queue (dead letters) | `learn-mcp-step-13-order-imports-dlq` | |
| Hyperdrive, shared tier (caching off) | `learn-mcp-step-13` | `7185bc3c829245d390d37bd1618ff6eb` |
| Hyperdrive, enterprise tier (caching off) | `learn-mcp-step-13-enterprise` | `9d3d0690b87848248f3d63865b51efcf` |

**Queues are per step.** The names end in `step-13` in both `wrangler.jsonc` and `src/imports.ts`, so step 13 never takes step 12's messages. A queue has only one consumer.

## Neon: a second project for the shared tier

The learn-mcp project was full: 10 of 10 branches, counting the graded branches of steps 5 to 12. Deleting a graded branch would take that step's live server offline before it's graded. So, following `docs/costs-and-cleanup.md`, the shared tier moves to a **new project, learn-mcp-2**, from step 13 on. The enterprise tier stays in learn-mcp-enterprise as usual. `step-12-dev` was deleted in both old projects.

| Project | Branch | Endpoint | How it was made | File |
| --- | --- | --- | --- | --- |
| learn-mcp-2 | `step-13` (graded) | `ep-calm-cherry-bi0db9f5` | empty, then built | `.dev.vars.step-13` |
| learn-mcp-2 | `step-13-dev` | `ep-silent-leaf-bi20fgmx` | empty, then built | `.dev.vars` |
| learn-mcp-enterprise | `step-13` (graded) | `ep-silent-fog-bia8ng2p` | from `step-12` | `.dev.vars.step-13` |
| learn-mcp-enterprise | `step-13-dev` | `ep-still-hall-bighxhes` | from `step-13` | `.dev.vars` |

- **Endpoint check** (read-only, no strings shown): all four are direct owner strings (no `-pooler`), and they match the table. Both learn-mcp-2 branches were empty. Both enterprise branches already had migrations 0001–0014.
- **Building learn-mcp-2 from empty:** `db:migrate` ran 0001–0014 on `step-13-dev`, then `db:migrate:step-13` on `step-13`. Each branch now has 18 tables. Migration 0001 brings the demo company's 141 orders, which the seed script copies from. 0006 creates the `stockroom_app` connector role, and 0011 adds pgvector.
- **What the new project doesn't have:** rows left by earlier steps on the old branches (old test companies). That's cleaner, but the full suite on these branches is the real check that no test relied on them.
- **`db:status:all` and `db:status:all:step-13`:** all four databases are up to date.
- **Connector passwords:** `stockroom_app` has a new password on all four branches. Each connector string went straight into its git-ignored file, never shown. Step 12's branches are separate, so they're untouched.
- **Company seeds:** not yet. Step 13's companies get their org IDs when they sign in on the deployed step 13, as in step 12.

## Checks after setup

- **Passing:** `npm install`, the build, `wrangler types`, `tsc` and `tsc -p widgets`.
- **Before the databases existed,** the typecheck had 18 errors like `Property 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE' does not exist on type 'Env'`. `wrangler types` reads `.dev.vars`, and the connector lines weren't there yet. They're gone now.
- **Also before the databases existed,** `server-per-request.test.ts` failed with `expected 503 to be 200`: "The sales database can't be reached just now". It passes now.
- **`user-state.test.ts` and `server-per-request.test.ts`** pass.

**Import test 7 (the dead-letter test, from step 12) has a 240 s timeout now (test only).**
- **First run on the new branches:** it failed on all three attempts. My output filter dropped the error message, so it isn't known.
- **Rerun of `imports.test.ts` alone, with every log line kept:** 10 of 10 passed. Test 7's first attempt failed with `Test timed out in 120000ms.`, and its retry passed. The run took 500 s.
- **Why the timeout went up and nothing else changed:** before its dead-letter part starts, the test writes a full batch of 50 orders one at a time, about 12 round trips each. It also timed out once at 120 s in step 12. Following your decision, I didn't investigate further.
- **What stayed the same:** the test's checks, and every other test's timeout.

## Prompt 2: Cloudflare Workflows in plain words, and the plan

Read from the Workflows docs: overview, Workers API (the page loaded only about two-thirds of the way; the rest was checked against the installed types), rules of Workflows, sleeping and retrying, events and parameters, limits, pricing, triggering. The testing helpers come from the Vitest plugin's test API page, because the Workflows testing page is empty.

- **Durable execution:** a job is a list of named steps, and each finished step's result is saved. After a crash, redeploy or wait, the job resumes at the first unfinished step.
- **`step.do`:** a finished step never runs again; its saved result is returned. Real work must happen inside a step, and step names must never change between runs. A result can be at most 1 MiB.
- **Retries:** a failed step is retried. The default is 5 retries from 10 s with exponential backoff, and 10 minutes per attempt. `NonRetryableError` stops the retries. Every step must give the same result if it runs twice.
- **`step.sleep` / `step.sleepUntil`:** these pause for a time (at most 365 days). A sleeping run uses no CPU and doesn't count against the concurrency limit.
- **`step.waitForEvent`:** pauses until `instance.sendEvent` arrives, for 24 h by default and up to 365 days. A timeout throws. An early event is held until the wait.
- **Free plan:** 10 ms of CPU per step (database waits don't count), 3,000 steps a day, 100 concurrent runs (waiting ones don't count), 1,024 steps per run, and finished runs are kept for 3 days.

**Decisions (approved):** any member of the company can see its reports, and the approval wait is 3 days.

## Prompts 3 to 5: the report Workflow

**Migration 0015, `sales_reports`:** one row per report.
- **Columns:** the company, the report ID (also the Workflow instance's ID), who started it, the year, the status, the current step, the report (small JSON), who approved it and when, when it was published, and the reason.
- **Status** is one of running, awaiting_approval, published, refused, expired or failed.
- **A partial unique index** allows one open report per company and year.
- **Forced row-level security:** `select, insert, update` for `stockroom_app`, and no delete.
- **Applied to:** the dev branches first (learn-mcp-2 `step-13-dev`, enterprise `step-13-dev`), then the graded branches after `connector-role.test.ts` passed.

**The binding** (`wrangler.jsonc`): `workflows: [{ name: "learn-mcp-step-13-sales-report", binding: "SALES_REPORT", class_name: "SalesReportWorkflow" }]`.
- The name carries the step number, like the queues.
- It's a binding, not `exports`, because `introspectWorkflowInstance` needs one.
- The class is exported from `src/index.ts`.
- There's nothing to create by hand; the deploy registers it.

**`src/reports.ts`, the steps of `SalesReportWorkflow`:**

| Step | What it does | What it saves | Why it's safe to run twice |
| --- | --- | --- | --- |
| `check-starter` | `reloadTenant(envelope)`. If the starter has been removed, refuses. It also finds the row (company, report, starter, year, running) | ok or why not | the update is conditional on `status = 'running'` |
| `read-page-1`, `read-page-2`, … | 200 orders a page, keyset by (order_date, order_id), read-only through the tenant router | that page's totals only, and the next key | reads change nothing; fixed names, so a retry asks for the same page |
| `compute-totals` | merges the pages | the summary (12 months, top 5 products, top 5 customers) | a pure function, ties broken by ID |
| `save-report` | saves the summary, then `awaiting_approval` | whether it saved | only `where status = 'running'` |
| `wait-for-approval` | `waitForEvent("report-approval", 3 days)` | the event (a wake-up only) | waiting runs hibernate |
| `check-and-publish` | re-checks the approver (admin) and the starter (member), then publishes | the outcome | it re-checks on every attempt; only `where status = 'awaiting_approval'` |

- **The params** are `{ envelope, reportId, year }`. The envelope comes from `envelopeFor(tenant)`, from the token. They're checked with a strict Zod schema at the top of `run()`.
- **The re-check is in the same step as the publish,** so a retry of the publish can't reuse an old answer.
- **Who approved is read from the report row,** which `approve_report` wrote from the approver's token. The event carries nothing the run trusts.
- **A failed step:** a step that fails after its retries leads to a `mark-failed` step, which records which step failed. Then the run fails, so it shows as errored in the dashboard.
- **A wait that times out** leads to `mark-expired`.
- **While waiting,** the run is saved and hibernates: no CPU, and it doesn't count toward the 100 concurrent runs. `approve_report` wakes it up; after 3 days without approval, the wait throws and the report expires.

**The tools** (`src/server.ts`). Both write tools are in `WRITE_TOOLS`, so the rate limit covers them.
- **`start_sales_report { year }`:**
  - **Who:** any member.
  - **What it does:** commits the row first, then creates the run with `id = report_id`, so the run always finds its row. It returns the open report if the year already has one.
  - **Annotations:** not read-only, not destructive, not idempotent.
- **`get_report_status { report_id? }`:**
  - **What it does:** finds the row in the caller's company first, and only then asks the Workflow for its live status.
  - **What it returns:** the status, current step, reason and summary.
  - **Read-only.**
- **`approve_report { report_id }`:**
  - **Who:** admin-only.
  - **What it does:** records `approved_by` (the first approver is kept) while the report is awaiting approval, then sends the event.
  - **Annotations:** idempotent (a repeat changes nothing).

**Another company's runs are refused:**
- The tools never call `SALES_REPORT.get()` on an ID the model sent until the row has been found in the caller's company.
- Another company's report ID gets the same "No report X found in your company" as a made-up one.

## Tests for prompts 3 to 5

**`test/reports.test.ts`: 8 of 8 passed on the first attempt (no retries, 281 s).**
- **Offline:** (1) the params schema refuses extra or foreign fields; (2) merging pages gives the same report in any order.
- **Live:** each run is watched with `introspectWorkflow`, with retry delays off.
  - (3) End to end through `/mcp`:
    - start, then saved, then a member sees it awaiting approval, with totals matching SQL;
    - a second start for the same year returns the open report;
    - approve, then published;
    - approving again gives "already published", and `published_at` doesn't change.
  - (4) A member can't approve, and nothing is recorded.
  - (5) `mockStepError` makes `read-page-1` fail once. The run retries it, and the report is the same, saved once.
  - (6) **The approver is demoted** after the approval was recorded and before the run publishes. The result is `refused` ("no longer an admin"), and `published_at` stays empty.
  - (7) **The starter is removed** after approval. The result is `refused` ("no longer a member"), not published.
  - (8) **A forced timeout** (`forceEventTimeout`) gives `expired`, not published.
- **One log line to expect:** `uncaught exception … WorkflowTimeoutError: Execution timed out after 259200000ms`. That's the forced 3-day timeout from test 8, which the runtime logs although the Workflow catches it and marks the report expired.
- **Log counts:** 6 `report_saved`, 1 `published`, 2 `refused`, 1 `report_expired`.

**Changed tests: 28 of 28 passed, no failed attempts.**
- `connector-role.test.ts`: `sales_reports` added to select, insert and update (delete stays `policy_passages` only); 18 tables with forced row-level security.
- `tenant.test.ts`: the three tools added to the list of valid calls.
- `rate-limit.test.ts`: unchanged; it checks `WRITE_TOOLS` against every tool's `readOnlyHint`, now including the new tools.
- **Not run yet:** the full suite and the cross-tenant suite. Block 10 is drafted and waiting for review.

## Cross-tenant block 10, CI, and the full suite (not deployed)

**Block 10 (approved, added as drafted)** has 3 tests, and `fixtures.ts` `cleanUp()` now also deletes each company's `sales_reports`:
1. B's report is out of A's reach: `get_report_status` and `approve_report` give the same answer as for an ID nobody has, and B's report is untouched.
2. A run whose envelope names the other company is refused, with no row in either database.
3. A's report holds only A's data.

**Cross-tenant on its own: 28 of 28,** no failed attempts, no leak (432 s).

**CI draft (`step-13-checks.yml`, not added yet):** step 12's workflow with `test/reports.test.ts` added to the offline test step. In a clean copy with no env files, every step passed: `npm ci`, the build, both typechecks, the retrieval set ("Baseline check passed"), and the tests (17 passed, 13 live tests skipped). The copy is deleted.

**Full suite, every log line kept: 277 of 278 tests, 28 of 29 files (3,589 s). Not deployed.**
- **Failed on all three attempts:** `test/tenant.test.ts` › "negative tests through /mcp › every tool refuses an argument naming a company or a user, and never acts on it", with `Test timed out in 300000ms.` each time (900 s in all). This test calls every tool 6 times. Step 13 adds 3 tools, so that's 18 more calls. In the touched-tests run earlier (tenant, connector-role and rate-limit together) it passed.
- **One retry:** cross-tenant "the set-up is real…" failed its first attempt (`Test timed out in 15000ms.`) and passed on retry.
- **No leak line** anywhere in the log.

## The tenant test, split, and the first deploy attempt (refused)

**`tenant.test.ts`: the refusal test is now one test per tool** (approved, tests only). It's an `it.each` over the 27 tools, plus one test that the list covers every tool. Each test makes the same 6 calls with the same checks, has a 60 s timeout and the usual `LIVE_RETRY`, and the two companies are signed up once in a `beforeAll`. Each call logs its time (tool, field and ms only).

**Run alone: 45 of 45 passed in 262 s,** with no failed attempts and no leak. The 162 refusal calls took 1.0 to 4.2 s each (median 1.3 s, 220 s in all), so the old single test needed about 220 s against its 300 s limit when run alone. In the full suite it ran past 300 s on each attempt. Each call is slow even though input checking refuses it, because every `/mcp` request first resolves the tenant (D1 membership, plus the tier in Neon). With every live file now passed on this code, the CI workflow is added as `.github/workflows/step-13-checks.yml`.

**Deploy refused.** `wrangler whoami` showed only `b27bd3a5…`. The build passed and the upload listed the `SALES_REPORT` Workflow binding, but Cloudflare refused the Worker:

```
X [ERROR] Your Worker failed validation because it exceeded startup limits.
X [ERROR] A request to the Cloudflare API (/accounts/b27bd3a5b4938633a03e8928a0c6a13d/workers/scripts/learn-mcp-step-13) failed.
```

- The temporary secrets file was deleted.
- `wrangler check startup` can't profile this Worker locally: it says the Durable Object, Workflow and Hyperdrive bindings can't be reproduced.
- In a dry run, step 13's upload is 6,963 KiB (1,386 KiB gzipped), against step 12's 6,939 KiB (1,381 KiB), which deployed. So step 13 adds only 24 KiB.
- Not deployed.

## Deploy (second attempt: live)

- **Retried once, unchanged, with a new secret from a temporary file** (deleted, never printed). It went through: version `4dfaf693-416f-4b0a-a0ff-673dda73cdc9`.
- **Startup is close to the limit:** the first attempt was refused for exceeding startup limits, and the second passed on the same code. I haven't measured startup time, so this may come back on a later step. If it does, the next move is to make the heaviest top-level work lazy.
- **Checks:**
  - `POST /mcp` without a token gives `401`, with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`. That metadata URL gives `200`.
  - `wrangler workflows list` shows `learn-mcp-step-13-sales-report` (class `SalesReportWorkflow`, script `learn-mcp-step-13`).
  - `learn-mcp-step-13-order-imports` has `learn-mcp-step-13` as its only producer and consumer, so step 12's queue isn't shared.

## The two test companies on the deployed step 13

| Company | Org ID | Owner | Client | Tier and database | Policies |
| --- | --- | --- | --- | --- | --- |
| A, "khubaib's company" | `Q4rXfce3xYMFwLmqOpkYx2xBfyk56udB` | owner-a@example.com | Claude | shared, learn-mcp-2 `step-13` (`ep-calm-cherry`) | standard |
| B, "khubaib's company" | `ZgGXlnlW37nabgfBn0UdZFvbwE4LKrbj` | owner-b@example.com | ChatGPT | dedicated, learn-mcp-enterprise `step-13` (`ep-silent-fog`) | premium |

Both companies have the same name, so tell them apart by org ID and owner.

- **Memberships** (deployed D1, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is admin of their own company only.
- **The loading order:**
  1. Seed and embed A: 355 staging rows, 5 categories, 13 customers, 14 products, 141 orders and 368 order items; then 3 standard documents, 16 passages and 14 searchable products.
  2. Seed and embed B: the same sales data, then 3 premium documents, 14 passages and 14 searchable products.
  3. Set B to `dedicated` on `HYPERDRIVE_ENTERPRISE`, with the reason "Enterprise test company, its own database (step 13)". `npm.cmd run db:tier:step-13` broke the quoted reason apart (`'C:\Program' is not recognized…`), and `--show` confirmed it hadn't written anything. Run directly with `node --env-file=.dev.vars.step-13 scripts/set-tier.ts`, it worked.
- **Row check** (read-only transaction, all 18 tables with `org_id`):
  - **Shared `step-13`:** A has 915 rows. B has 1, its `tenants` catalog row, which belongs in the shared catalog.
  - **Enterprise `step-13`:** A has 0 rows, B has 913.
  - learn-mcp-2 was built from empty, so unlike step 12 it holds no rows from earlier steps' companies, apart from `demo-company`.

## Live tests in Claude and ChatGPT (version `4dfaf693`)

| | Claude, Company A (shared) | ChatGPT, Company B (dedicated) |
| --- | --- | --- |
| Start | `start_sales_report` returned a `report_id` | the same |
| Status | `get_report_status` showed `awaiting_approval`: 129 orders, Rs 3,241,035 | `running`, then `awaiting_approval` with monthly totals and the top 5 products and customers ("approved: no") |
| Approve | `approve_report` published it | approved, then `published` |
| Approve again | `already_published`, with nothing changed | not tried |

- **No approval without being asked:** when only asked to start the report, Claude didn't call `approve_report` on its own. Publishing waits for an admin to ask.
- **Same totals, separate databases:** both companies were seeded from the same demo data, so their totals match. A's report was built from A's rows on learn-mcp-2 `step-13`, and B's from B's rows on the enterprise `step-13`. The row check above shows neither branch holds the other company's business rows.
- **Screenshots:** `claude.png` and `chatgpt.png` in the step folder, with the rest in `screenshots/`.

## Reflection

I learned durable execution with Cloudflare Workflows: the report runs as named steps whose results are saved, so a crash or redeploy resumes it, and it sleeps at no cost while waiting for an admin's approval. The hard part was making publish safe: the approver and starter are re-checked inside the same step as the publish, so a retry never reuses an old answer, and every write is conditional on the status so it can't happen twice. I also hit Neon's branch limit and moved the shared tier to a second project without deleting any graded branch. Next I want to learn the MCP Tasks extension in step 14, which puts a standard task API on top of this Workflow.
