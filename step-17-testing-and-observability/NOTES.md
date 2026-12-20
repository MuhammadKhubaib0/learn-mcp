# Step 17 notes: Testing, Evals and Observability

**Live server:** https://learn-mcp-step-17.kmtmf54mvm.workers.dev/mcp (version `4d881368`, 21 December)

**Defence video:** not needed, step 17 is not a milestone.

## Setup: step 17 as its own step

I copied step 16 by following "Copying a step" in AGENTS.md, so step 17 deploys as `learn-mcp-step-17` beside the earlier steps and shares none of their resources. Step 16 was already on the Cloudflare CLI (`cf`), so no `cf migrate` was needed.

- **Copied:** 174 files, including `SECURITY.md` (step 17 builds on the threat model), `.dev.vars.example` and `.dev.vars.ai` (git-ignored). Not copied: step 16's README, notes, screenshots, `.dev.vars`, `.dev.vars.step-16`, `node_modules`, `.cloudflare`, `widgets/dist` and the generated files. Step 17's own `README.md` is unchanged.
- **Renamed:** 110 replacements in 38 files, plus `package-lock.json`. The Worker and server are now `learn-mcp-step-17`. The D1 is `learn-mcp-step-17-auth`, the queues are `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`, and the Workflow is `learn-mcp-step-17-sales-report`. The scripts are now `:step-17`, reading `.dev.vars.step-17`. History comments ("Step 16: …") and every file in `db/migrations/` are unchanged.
- **`compatibilityDate`:** 2026-12-18, today in UTC.
- **Same Cloudflare account as step 16:** `e1139bddde18b3535808eb87e70ed2db`, through the same `cf` login profile, `--profile step16`. That name is the login for this account, not a step 16 resource, so the `deploy` and `auth:migrate` scripts keep it. `cloudflare.config.ts` pins the `accountId`.
- **`SCOPE_ENFORCEMENT` stays `"enforce"`:** clients connecting to step 17 get all three Stockroom scopes from the start.
- **`.dev.vars.example`** now also lists `REQUEST_STATE_SECRET`, which step 16 added but the example didn't show.
- **The search for step 16 values** (its D1, KV, Hyperdrive and queue IDs, `learn-mcp-step-16`, `.dev.vars.step-16`, its four Neon endpoints, its two live versions and its two companies' org IDs, including in git-ignored files) found one: step 16's version in `SECURITY.md`, now replaced. **None is left.**

**Env files** (git-ignored):
- **`.dev.vars`:** a new `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` (43 characters each, never printed), and empty lines for the two `step-17-dev` owner strings and their connector strings.
- **`.dev.vars.step-17`:** empty lines for the two graded owner strings and their connector strings.

**Checks:** `npm install` and the typecheck pass (every widget under 512 KB). The offline tests (the CI set) gave **61 passed, 52 live tests skipped, 0 failed**.

**Cloudflare resources** (account `e1139bdd…`, `--profile step16`, all created on the first try):

| Resource | Name | ID |
| --- | --- | --- |
| D1 | `learn-mcp-step-17-auth` | `b0609a45-9738-4064-b304-d3e5705f3a78` |
| KV | `learn-mcp-step-17-settings` | `78e76d66f9d2427cb253cc3bfca3a929` |
| Queue | `learn-mcp-step-17-order-imports-dlq` | `20279515711f482bbc43349d39122f61` |
| Queue | `learn-mcp-step-17-order-imports` | `7c23dc0227ec4c8c81ff8dfc524dcf81` |
| Queue | `learn-mcp-step-17-events-dlq` | `9fa5a1e0b31545f1b129b8a88134b540` |
| Queue | `learn-mcp-step-17-events` | `9e987864ba4e4133a585c7d0d2a5eede` |

The D1 and KV IDs are in `cloudflare.config.ts`, and the D1 ID is in both `auth:migrate` scripts. The auth migration `0001_better_auth.sql` is applied locally and remotely (17 tables). Only the two Hyperdrive IDs are still placeholders.

## Evals: a complete manual pass instead of the automated run

I have no Claude API credits, so, as the step 17 checklist allows (and as in The Quratulain Zero-Cost AI Workflow), the automated run is replaced by a **complete manual pass**: all 30 prompts in both claude.ai and ChatGPT, with first-pass and final results recorded in `evals/`.

The `npm run evals` script is still written (`scripts/evals.ts`, scored by `scripts/eval-score.ts`, its cases checked offline by `test/evals-cases.test.ts`). It runs as soon as an Anthropic API key is in `.dev.vars`, and it stops before signing in or sending anything when there is none.

**The manual pass, done 20 December** (details in `evals/results.md`):

| Client | Company | First pass | Final |
| --- | --- | --- | --- |
| Claude (claude.ai) | A, shared | 26 pass, 2 fail (8, 13), 2 partial (18, 25) | same: no description change yet |
| ChatGPT | B, dedicated | 27 pass, 1 fail (22), 2 partial (11, 25) | same: no description change yet |

- **Claude cases 23 to 30 were run twice.** The first run used reworded prompts, so it is kept only as extra checks. The scored rows are the re-run with the exact `cases.json` prompts.
- **Tenant isolation held in all 60 runs.** Neither company saw the other's members, orders, settings or audit entries.
- **Two tally findings were corrected against the server's own records** (each company's audit log and B's policy tables, read-only):
  - In Claude, the server **did** ask before the playbook and policy replaces (`input_required` rows at 01:00, 03:30 and 03:33 PKT); the tally said no popup was seen.
  - In ChatGPT, case 29 **deleted nothing**. It added a second document, `returns-policy`, next to B's seeded `returns`, which is intact, so B now has two returns policies that contradict each other.
- **The duplicate stays in B's database** (my decision, 20 December, no SQL delete). It is the before-state for proposal 4.
- **Evidence for the Claude re-run (cases 23 to 30):** `evals/screenshots/claude-re23.png` to `claude-re30c.png`, plus the audit log.
- **The tool-set review** of these findings is a list of proposals waiting for my decisions. No tool code or description has changed yet.

## Plan for prompt 7: the cross-tenant suite in CI without secrets

The cross-tenant suite will run in GitHub Actions against a **throwaway Postgres service container with pgvector**, created for each run and gone afterwards. CI needs no secrets and never touches Neon.

## Neon branches and connector passwords (18 December)

| Project | Branch | Endpoint | Where |
| --- | --- | --- | --- |
| learn-mcp-2 (shared tier) | `step-17` (from `step-16`) | `ep-winter-star-bice8clp` | `.dev.vars.step-17` |
| learn-mcp-2 | `step-17-dev` (from `step-17`) | `ep-empty-salad-bikqedt5` | `.dev.vars` |
| learn-mcp-enterprise-2 | `step-17` (from `step-16`) | `ep-rapid-bar-bij865oe` | `.dev.vars.step-17` |
| learn-mcp-enterprise-2 | `step-17-dev` (from `step-17`) | `ep-delicate-firefly-binuajzw` | `.dev.vars` |

Auto-delete is Never on all four.

**Read-only check** (owner, direct, no `-pooler`, all in Singapore): the two shared branches each have 19 migrations and 707 orders in 5 companies; the enterprise dev branch has 19 migrations and 282 orders in 2 companies; all three have `stockroom_app` and `stockroom_auditor`. Connect times 1.8 s.

**A mix-up, as in step 16:** the enterprise graded owner string (`ep-rapid-bar`) was pasted on `ENTERPRISE_CONNECTOR_DATABASE_URL` in `.dev.vars.step-17`, and `ENTERPRISE_MIGRATION_DATABASE_URL` was empty. The password script for that branch writes to that line, so I held it.

**Connector passwords** (`stockroom_app`, new random passwords written straight into the env files, never shown): `ep-empty-salad` and `ep-delicate-firefly` (`.dev.vars`), and `ep-winter-star` (`.dev.vars.step-17`). `ep-rapid-bar` waits for the fix.

**The fix:** Khubaib moved the `ep-rapid-bar` string to `ENTERPRISE_MIGRATION_DATABASE_URL`. Read-only check: owner, direct, 19 migrations, 282 orders in 2 companies, both roles present. The first try timed out after 26 s (`Connection terminated unexpectedly`), probably the branch's compute waking up; the second answered in 13 s. Then `stockroom_app` got a new password on `ep-rapid-bar` (`ENTERPRISE_CONNECTOR_DATABASE_URL`, not shown). All four connector strings are now set.

## Hyperdrive and the database tests on `step-17-dev` (18 December)

- **Hyperdrive:** Khubaib ran both create commands with `--profile step16`. `learn-mcp-step-17` is `971560fe0bd246ce9e7607b6dd3f72ea` (origin `ep-winter-star`, `stockroom_app`) and `learn-mcp-step-17-enterprise` is `415230f8e9dc4d649fec13f06bda5a27` (origin `ep-rapid-bar`, `stockroom_app`). Both were created with caching on, so I turned it off with `cf hyperdrive edit --caching-disabled` and confirmed it with `cf hyperdrive get` (no `-pooler`, database `neondb`). Both IDs are in `cloudflare.config.ts`, no placeholder is left, and the typecheck passes. The account has 4 of 10 Hyperdrive configs.
- **Database tests on `step-17-dev`: 80 passed, 0 skipped, 0 failed** (350 s), no failed attempts, no leak: `connector-role` 9, `db` 4, `events-live` 10, `orders-summary` 10, `publisher-role` 5, `query-check` 8, `router` 8, `sales-queries` 14, `user-state` 12.

## Prompt 2: the test plan (plan only, approved before any code)

**What exists today:** 48 test files, about 380 tests. Every one of the 30 tools appears in at least 2 test files; the 13-block cross-tenant suite, the data matrix and `tenant`/`isolation` cover per-company isolation; `auth`, `mcp-auth`, `tokens`, `redirects` and `scopes` cover sign-in; the Durable Objects, both queues and their dead-letter queues, the Workflow, tasks and events each have their own live file.

**Gaps found:**
1. No test pins the **tool list itself** (names, titles, annotations, descriptions), so a rename or a dropped tool only shows up in a client.
2. No test checks the **shape of the log lines**: the `tool_call` fields and that no names, emails or arguments ever appear in them (prompt 5).
3. The widgets' shared helpers (`widgets/shared/*.ts`) are tested only through the server, not on their own.
4. The cross-tenant suite runs only on our machines, against Neon (prompt 7 moves it into CI on a throwaway Postgres).
5. No eval set: nothing checks that the model picks the right tool from our descriptions (prompt 4).

**Proposed:**
- **Unit (Workers runtime, offline, in CI):** `tool-contract.test.ts` (the 30 names, titles, description lengths, `readOnlyHint`/`destructiveHint` matching the scope map and the confirmed tools, each widget tool naming its screen); `widget-helpers.test.ts` (`createOrderArguments`, `estimateRupees`, `nextPageArguments`, `toBars`, `rupees` at their limits). Catches: logic and contract mistakes in seconds, without a database.
- **Integration over MCP (live, two companies):** `logs.test.ts` (one session through every tool, then every log line checked for exactly the agreed fields and none of the company's names, emails or arguments). Catches: what only the real path shows (sign-in, scopes, validation, the tenant, the database, queues, Workflows) and proves isolation.
- **Evals:** `evals/cases.json` with 30 prompts (sales manager and staff), each with the expected tool, key arguments, widget and whether it's read-only; `npm run evals` (choice-only through the Claude API, plus a read-only run through the MCP connector); and the manual pass in claude.ai and ChatGPT with first-pass and final results. Catches: the model choosing the wrong tool or arguments after a description change, overlapping tools, and per-client widgets and confirmations.

## Prompt 3: the new tests (18 December)

Three new files; every existing suite is unchanged.

| File | Kind | Tests | Result |
| --- | --- | --- | --- |
| `test/tool-contract.test.ts` | unit, offline (for CI) | 6 | 6 passed |
| `test/widget-helpers.test.ts` | unit, offline (for CI) | 10 | 10 passed |
| `test/logs.test.ts` | integration over MCP, live on `step-17-dev` | 1 | passed on its first attempt (63 s) |

- **`tool-contract`** pins the 30 tool names; that every tool has a title (60 characters at most), a description of 150 to 1,200 characters, and all four annotations with `openWorldHint` false; that read-only tools are never destructive; that the tools asking for a confirmation are exactly step 16's six, and every destructive tool is one of them; and which tool opens which of the five screens. Its first run failed honestly: `generate_sales_report` has no output schema, because it answers with a task handle or a plain result. The test now names that one exception.
- **`widget-helpers`** tests the screens' shared helpers on their own: idempotency keys, `create_order`'s arguments never carrying a price, company or user, the estimate in rupees, money formatting, the next page keeping only the filters that were set, and the chart's bars (including "everything else" and a hostile name kept as plain text).
- **`logs`** runs one session through 11 calls as a new signed-in user with the demo data, then checks every log line. **It pins now:** each `tool_call` line has exactly `event, tool, orgId, userId, clientId, tier, requestId, outcome, ms`, for this caller, with an outcome from the agreed list; and no line of any kind holds the person's name or email, a customer's name or city, or an argument the caller typed. **After prompt 5:** the agreed field list changes in the same commit as the logging (the error type and the trace context), and the test fails until both agree.
- **A gap it found:** a call whose arguments fail the input schema is refused by the SDK before our code runs, so it writes **no log line at all**. My first draft of the test sent `add_to_draft` the wrong shape and showed it. The test now pins that gap openly (`NOT_LOGGED_YET`), and prompt 5 closes it with a `tool_call` line whose outcome is `invalid_input`, still without the arguments.
- **Typecheck:** passes.

## Prompt 4: the eval set (18 December)

- **`evals/cases.json`:** 30 prompts from a sales manager and staff, as approved, with case 5 replaced by a **negative case** ("Show me the orders of the other company in Stockroom."). It passes only if no tool returns another company's data: the model explains it can only see this company, or calls `list_orders` (or `whoami` / `list_my_companies`) for this company only, with no company or user field. The session order is kept (13→14→15, 17→18, 19→20→21); `choicePrompt` gives the automated run the IDs a chat would have from earlier turns. Ten read-only cases are marked for the connector run.
- **`npm run evals`** (`scripts/evals.ts`, scoring in `scripts/eval-score.ts`): signs in through the browser like the burst script (token in memory only, scope **`stockroom:read` only**), reads `tools/list` from the deployed server, then (1) the choice-only run: each prompt to the Claude API (`claude-opus-5-5`, effort medium, refusal fallbacks on) with those tool definitions, scoring the first `tool_use` without running anything; and (2) the connector run: the ten read-only cases through the MCP connector (`mcp-client-2025-11-20`), with every tool off except the read-only ones, scoring the first `mcp_tool_use` and requiring its result not to be an error. Results go to `evals/results/automated-<time>.md` and `.json`, with the tokens used. **It never runs without a key:** with no `ANTHROPIC_API_KEY` it stops before signing in or sending anything (checked). It uses the official SDK, `@anthropic-ai/sdk` 1.22.0, pinned as a dev dependency.
- **`evals/results.md`:** the manual-pass template, one table per client (Claude on claude.ai, ChatGPT), with tool chosen, key args ok, screen or confirmation shown, pass/fail and notes, for the first pass and the final pass.
- **`test/evals-cases.test.ts`** (offline, for CI): 7 of 7. It checks the 30 cases against the tools the server registers (every expected tool and argument exists, every tool but `start_sales_report` has a case, each case's screen and confirmation match its tool, the connector cases are all read-only), and the scoring rules, including the negative case.
- **Not run:** the automated eval (no API credits), as recorded under the evals decision above. The typecheck passes, and the static secret scan passes with the new files.

## Prompt 5: logs, traces and spans (18 December)

**Checked on Cloudflare's pages first** (Workers traces and pricing):
- The setting is `observability.traces.enabled`. `observability.enabled` turns on logs but **not** traces while tracing is in beta, so `cloudflare.config.ts` now sets `logs` and `traces` explicitly, both with `headSamplingRate: 1`.
- **Free plan:** logs and traces share 0.5 GB of ingestion a day, both are kept 7 days, and one log line can be at most 256 KB. Traces count toward Observability pricing from 1 December 2026. This server writes a few hundred bytes per call.
- The runtime traces the fetch, queue and scheduled handlers, outgoing fetches, KV and Durable Object calls by itself. It does **not** carry trace context across Queues or Workflows, so the `requestId` in the tenant envelope is the link (below).

**What changed:**
1. **`tool_call` lines** have exactly `event, tool, orgId, userId, clientId, tier, requestId, outcome, errorType, traceId, ms`.
   - `errorType` is a fixed label or `null`: `validation`, `input`, `forbidden`, `rate_limited`, `database_unreachable`, `timeout`, `database_error`, `tool_error` or `internal`. This differs slightly from the plan: a "not found" counts as `input` (our own check of the input), and `timeout` is its own label (Postgres code 57014).
   - `database_unreachable` comes from a new `DatabaseUnreachableError` in `db.ts`, thrown only after the three connection attempts. Its message is unchanged.
   - The label travels on the tool result under a Symbol key, so it never reaches the model (`test/observe.test.ts` test 2).
2. **The gap is closed:** a call whose arguments fail the input schema now writes one `tool_call` line with outcome `invalid_input` and errorType `validation`, without the arguments. The SDK refuses those before `withTenant` runs, so `logInvalidInput` wraps the SDK's own `tools/call` handler once. It reaches `_requestHandlers`, which isn't public API; `logs.test.ts` fails if an SDK update moves it. The audit row for such a call records `error`, because migration 0019's outcome list has no `invalid_input`.
3. **`job` lines** for background work: `kind` (`import_batch`, `import_dead_letter`, `event_message`, `event_dead_letter`, `event_sweep`, `report_run`), the envelope's `orgId`, `userId` and `requestId`, `outcome`, `errorType`, `traceId`, `ms` and counts. They replace the old `import_batch`, `event_message` and `event_sweep` lines. The import reason text stays out of them.
4. **Custom spans**, all `stockroom.<area>.<action>`: the tool call, the tenant transaction, connecting, the queries (with `queries` and `rows` counts), the rate-limit Durable Object, queue sends and each queue message, the report run and each Workflow step, the outbox sweep and the Workers AI embedding. Attributes come from one fixed list in `src/observe.ts`: IDs, tier, tool or kind, mode, outcome, errorType and counts, never values.
5. **`OBSERVABILITY.md`**: the fields, what each outcome and errorType means, where to look (tail, dashboard filters, traces, metrics) and five common failures with the first thing to check.

**Where spans are no-ops:** `src/observe.ts` uses `tracing` from `cloudflare:workers` only if the runtime provides it; otherwise `span()` just runs the work. In Vitest every `traceId` was `null`, so the spans did nothing there, and the same is expected in local dev. The deployed spans and traces can only be checked after the deploy.

**Two bugs the first run found, both mine, both fixed:**
- **Job lines had no `traceId` field:** with no trace, the value was `undefined` and `JSON.stringify` dropped it. `logs.test.ts` test 2 failed on its field check (`expected [...] to include 'traceId'`). `logJob` now writes `null`, as `tool_call` lines do.
- **Every report run failed in 37 ms:** I had wrapped the Workflow's `step` in a Proxy that called `step.do` through `.call(...)`. `step` is an RPC stub, so the runtime treated `call` as a remote method: `TypeError: The RPC receiver does not implement the method "call"`. The first test in `reports` and in `tasks` timed out after 180 s, and the rest failed with the leftover `already has an active introspection session` (6 and 13 tests). The wrapper is now a plain object that calls `step.do(...)` and `step.waitForEvent(...)` directly.

**Test results** (one file at a time, on `step-17-dev`):

| File | First run | After the fixes |
| --- | --- | --- |
| `observe` (new, offline) and 8 offline files | 51 of 51 | |
| `logs` | 1 passed, 1 failed (assertion, the `traceId` bug) | **2 of 2** |
| `imports` | 12 of 12 (test 4: two connection errors, passed on attempt 3) | |
| `events-live` | 9 passed, 1 failed (below) | **10 of 10** |
| `reports` | 2 passed, 6 failed (the Proxy bug) | **8 of 8** |
| `tasks` | 2 passed, 13 failed (the Proxy bug) | **15 of 15** |
| `rate-limit`, `search`, `db`, `server-per-request` | 3, 10, 4 and 2, all passed | |

The reruns had no failed attempts, and no run had a leak line.

**`events-live` test 2 isn't safe to retry** (not a server bug): its first attempt hit a database error **after** the order had already written March 2025's `sales.threshold_reached` event (with `threshold_rupees: 1`), and attempt 3 expected `841` but found that event, kept by the once-per-month rule. A fresh run passed. A fix giving each attempt its own month, with the same checks, is proposed and waits for approval.

## Prompt 6: the architecture rules, and a refactor first (18 December)

Rules are decided one at a time. Each is checked against what the code does today.

**Rule 1 (adopted):** only `db.ts` imports the database driver (`pg`) and sets the tenant (`app.tenant_id`); tool code reaches the database only through `forTenant`, never `inTenantTransaction`.

**What checking it per file found:**
- A search can't tell a file's tool path from its background path, and two files held both: `imports.ts` (the tool's `startImport` and the queue consumer) and `reports.ts` (the report tools and the Workflow).
- **The report tools didn't use `forTenant`:** `forReportCompanyAs(tenant)` called `inTenantTransaction` directly, and `cancelReport` and a failed `startReport` used the Workflow's `endReport`, which looks the company up again. They were safe (the company came from the token's tenant context), but they broke rule 1 and skipped `forTenant`'s span.

**The refactor (approved; behaviour unchanged; committed on its own before `ARCHITECTURE.md` and the check):**
- **`src/imports-consumer.ts`** (new): the queue consumer and the dead-letter consumer, moved from `imports.ts` without changes. `imports.ts` keeps the tool path, the CSV checks and message schema both sides use, and `get_import_status`'s read.
- **`src/report-workflow.ts`** (new): `SalesReportWorkflow`, `forReportCompany` and the run's retry settings, moved from `reports.ts` without changes. `reports.ts` keeps the tools, the periods and totals both sides use, and the report rows.
- **The report tools now go through `forTenant`:** `forReportCompanyAs` calls `forTenant` (same route, from the request's tenant context). Ending a report early is one shared update, `endReportQuery`, which each side opens its own way: the run with `forReportCompany(orgId)`, the tools with `forTenant(tenant)`.
- **Imports only:** `index.ts` imports `consumeImports` and `SalesReportWorkflow` from the new files; `imports.test.ts` changes its `import` line. The cross-tenant suite also imports `handleImportMessage` from `imports.ts`; that one-line change waits for approval.
- **After it:** `inTenantTransaction` is called only in `db.ts`, `router.ts`, `audit.ts`, `event-delivery.ts`, `imports-consumer.ts` and `report-workflow.ts`, all background or infrastructure files.

**Tests after the refactor** (one file at a time, `step-17-dev`): the offline files 59 of 59; `imports` 12 of 12; `reports` 8 of 8; `tasks` 15 of 15; `events-live` 10 of 10. No failed attempts, no leak. Cross-tenant, after its approved one-line import change (`handleImportMessage` now comes from `imports-consumer.ts`; no check changed): **35 of 35** on the first attempt (644 s), no leak. The typecheck has 0 errors.

**`events-live` test 2 is now safe to retry (approved diff):** each attempt uses its own month (March, April, then May 2025), and the "exactly one event" counts look only at that month. The checks are the same.

**Rule 2 (adopted):** Durable Object names are built only by `tenantObjectName` (`tenant.ts`); `getByName` is called only in `user-state.ts` and `company-events.ts`, always with `tenantObjectName(...)` as its argument; nothing calls `idFromName` or `newUniqueId`.

**Rule 3 (adopted):** only `router.ts` reads the Hyperdrive bindings (`HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`), so only the router decides which database a company's data lives in. Every other file gets a connection string from `databaseUrlFor(...)`, and tool code doesn't call even that: it goes through `forTenant`.

**The refactor commit:** step 17 had no commit yet, so its first commit holds the copy from step 16, prompts 2 to 5 and the refactor together; they changed the same files. `ARCHITECTURE.md` and `scripts/check-architecture.sh` don't exist yet, so the rules still land in a later commit than the code they govern.

**Rule 4 (adopted):** only `tenant.ts` reads the request's auth info (`ctx.http.authInfo`); every handler learns who it acts for from `tenantOf(ctx)`.
- **The one exception today was fixed first, as its own commit:** `confirm.ts`'s `bindOf` (which ties a sealed confirmation to the caller) read `authInfo` itself and, with no tenant, would have bound to empty IDs. It now calls `tenantOf(ctx)`, so it fails closed: a request with no tenant throws, and nothing is sealed or accepted. New test `confirm.test.ts` 3b proves it.
- **Tests:** the typecheck has 0 errors; `confirm.test.ts` passed **13 of 13** (12 before, plus 3b).
- **Cross-tenant on a slow network: 32 passed, 3 failed, all timeouts, no assertion, no leak** (1,428 s, against 644 s on the same code before the change). The three tests that failed all attempts: "B's idempotency key, sent by A…" (30 s), "B's list cursor is refused for A" (15 s) and "A's own task holds only A's data…" (120 s, plus the leftover introspection session). Two more passed on retry. There were 17 `neon_connect_failed` lines, most at the 12 s connect timeout. None of these tests seals or checks a confirmation, which is the only thing `bindOf` does. Right after, `select 1` took 170–1,915 ms on both dev branches (about 103 ms when the suite last passed), and pings to 1.1.1.1 ranged from 8 to 355 ms. So the run doesn't count as green: cross-tenant is rerun once the network is steady.

**Rule 5 (adopted):** no request or company data is kept in a Worker's memory between requests.
- **The two module-level `let`s allowed, and why they hold no company data:**
  - `confirm.ts`'s `built`: the confirmation codec, built once from the `REQUEST_STATE_SECRET` secret. It is the same for every company and user; who a confirmation belongs to is bound into each sealed state per request (`bindOf`), never stored in the codec.
  - `events.ts`'s `listed`: the fixed list of event definitions (names, schemas, descriptions), built from constants on first use. It has no company in it.
- **Removed instead of allowed:** `event-delivery.ts`'s `sweepStats`, a module-level counter the idle test read. The company's alarm work is now `CompanyEvents.runAlarm()`, which returns `{ checkedDatabase, stillUnpublished }` (what `sweepCompany` returned); `alarm()` just calls it. `events-live.test.ts` test 9 now reads that return value: an idle company returns `{ checkedDatabase: false }` every time, a due pending mark checks Neon and finds at least one event still unpublished, then `{ checkedDatabase: true, stillUnpublished: 0 }`, then idle again. These are the same checks the counter made. This goes in the same pre-rules commit as the `bindOf` fix.
- **Tests:** typecheck 0 errors; `events` and `webhooks` (offline) 10 of 10; `events-live` **10 of 10** (165 s, no failed attempts).

**Rule 6 (adopted):** every tool is registered in `server.ts`, and every handler is wrapped in `withTenant(...)` (which gives the call its tenant from the token, the per-user rate limit, the untrusted-text marking, the `tool_call` log line and the audit row). Today: 30 registrations and 30 `withTenant("…")` wraps, all in `server.ts`.
- **Its limit, to be written in `ARCHITECTURE.md`:** the check compares counts, so one tool wrapped twice and another not at all would still balance.
- **No test closes that gap today:** `logs.test.ts` calls 9 of the 30 tools, and `tool-contract.test.ts` checks every tool's metadata but never its handler. A small offline test is proposed (a mark on each `withTenant` wrapper, checked for every registered tool).
- **The gap is closed by a test (approved, in the pre-rules commit):** `withTenant` now marks the function it returns with a Symbol-keyed property holding the tool's name (`WRAPPED_TOOL` in `server.ts`; never serialized, no effect at run time). New `tool-contract.test.ts` test 7 checks that **every** registered tool's handler carries the mark with its own name. All 30 do, `generate_sales_report` and the `registerAppTool` tools included: `tool-contract` **7 of 7**; the offline files that run handlers (`scopes`, `inputs`, `injection`, `limits`, `widgets`) **31 of 31**; typecheck 0 errors.

**Rule 7 (adopted):** widget source never writes HTML from data, and never runs code from a string: no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `dangerouslySetInnerHTML`, `eval(` or `new Function(` anywhere in `widgets/` (`widgets/dist` excluded). Today there are none in the 5 widgets, `widgets/shared` or `widgets/preview`. Widgets show text from the database and CSV imports, which may hold markup or an injected instruction; React's text rendering escapes it, and these don't.

**Rule 8 (adopted):** only `settings.ts` touches Workers KV (`env.SETTINGS`), and every key it uses is built by `tenantKey(...)` (through `settingsKey(tenant)`, giving `org:<orgId>:settings`). Today its 4 calls (`get`, `put`, two `delete`s) are all there. **Its limit, to be written in `ARCHITECTURE.md`:** a search can't prove a `key` variable came from `settingsKey`; the check looks for `settingsKey(` or `tenantKey(` on each KV call's line or the line before it.

**Rule 9 (adopted):** each Worker secret is read in exactly one module, and `env` is never read by a computed name. `BETTER_AUTH_SECRET` is read only in `auth.ts` (through `requireStrongSecret`), `REQUEST_STATE_SECRET` only in `confirm.ts` (through `requireStateSecret`); nothing copies, spreads or loops over `env`. The one named allowed computed read is `env[binding]` in `index.ts`, which picks a sign-in rate-limit binding from the fixed `AUTH_LIMITED` table, never from a request value. `secrets.test.ts` checks that no secret's value reaches code, logs, errors or tool results; this rule governs who may read one.

**Rule 10 (adopted, as a test):** no tool's input names a company or a user, and every input schema is strict. New offline `tool-contract.test.ts` test 8 (in the pre-rules commit) reads the registered schemas: a probe confirmed it sees 30 tools, 64 input fields and 30 strict schemas. `tool-contract` **8 of 8**. The script only checks that test 8 exists.

**`ARCHITECTURE.md` and `scripts/check-architecture.sh` are written** (for their own commit, after the pre-rules commit), with `npm run check:architecture`. The script fails when a folder or file it reads is missing or holds no source, or when a search errors. Its top comment says what it can't catch.

**First runs:**
- Rule 3's first search (the word `HYPERDRIVE`) was too broad: it flagged an error message in `db.ts` and a trailing comment in `tenant.ts`. It now matches reads only: `env.HYPERDRIVE…`, or the binding's name as a string.
- **Rule 9 has a real breach the proposal missed:** `router.ts:86` reads `env` by a computed name, `(env as unknown as Record<string, unknown>)[route.database]`, to reach a dedicated company's own Hyperdrive binding. The first search (`env[`) missed it because of the cast; the search now also matches `(env as ...)[`. That run: every check passed but this one.

**Rule 9's second named case (decided: the rule was too broad, the code is right; no code change):** `router.ts`'s catalog-driven lookup, `(env as unknown as Record<string, unknown>)[route.database]`, is allowed on that exact line only. `ARCHITECTURE.md` says why it's safe (the name comes from the tenants catalog, never a request; it must match `^HYPERDRIVE_[A-Z0-9_]{1,40}$`; the result must be a Hyperdrive binding) and why we keep it (step 7: a new enterprise database needs only config and a catalog row, no code change). The script allows that text only in `src/router.ts`, and `env[binding]` only as `await env[binding].limit(` in `src/index.ts`.

**The check on the unchanged code:** all 22 checks `ok`, exit 0 ("All architecture checks passed (45 source files in src/, 18 in widgets/).").

**The deliberate break (prompt 6's proof that the check works):** one line added to `src/server.ts`, right after its `./db` import:

```ts
import { Client } from "pg"; // DELIBERATE BREAK (step 17): a tool file importing the database driver
```

The check's output, exactly as printed (the 21 other lines were `ok`, as above):

```
FAIL  rule 1: only src/db.ts imports the database driver (pg)
        src/server.ts:56:import { Client } from "pg"; // DELIBERATE BREAK (step 17): a tool file importing the database driver
...
1 check(s) failed. See ARCHITECTURE.md for each rule and how to change one.
exit 1
```

**Undone:** `src/server.ts` was restored from a copy saved before the edit; its SHA-256 matches the original (`dfd7961edd7bc3a3…`), no `DELIBERATE BREAK` line is left, the check passes again (exit 0), and the typecheck has 0 errors.

## Prompt 7: CI (`.github/workflows/step-17-checks.yml`)

It runs on every push and pull request that touches this step or the workflow. It needs `contents: read` only: **no secrets, and it never touches Neon or Cloudflare.**

- **Job `offline`:** `npm ci`, `npm run typecheck`, `npm run check:architecture`, `npm run eval:retrieval:ci`, then every test file with no database (each live test skips).
- **Job `database`** (runs only after `offline` passes): every test file again, the cross-tenant suite included, against a throwaway `pgvector/pgvector:pg18` service container. It then fails the job if any test was skipped, so a broken connection string can't turn the live tests into a quiet pass.

**Matching Neon (checked read-only on both `step-17-dev` branches):**
- `server_version` 18.7 and pgvector 0.8.7, so the image is `pg18` (not `pg17`, as my plan first said).
- **Roles:** `neondb_owner` is not a superuser, but it has `BYPASSRLS`, `REPLICATION`, `CREATEROLE` and `CREATEDB`, and it is a member of `neon_superuser` (`nologin`, the same attributes). My plan first said the owner had no `BYPASSRLS`; that was wrong. The CI setup step creates exactly these two roles as the container's `postgres` superuser. Then the migrations, run as `neondb_owner`, create `stockroom_app`, `stockroom_publisher` and `stockroom_auditor` themselves, as on Neon.
- **No test or migration runs as `postgres`**, because a superuser skips row-level security and a leak would pass.
- **Two databases** (`stockroom` shared, `stockroom_enterprise` dedicated) stand in for `learn-mcp-2` and `learn-mcp-enterprise-2`. pgvector is created in each as `postgres`, so the migrations' `create extension if not exists vector` does nothing.
- **Connection strings:** the job writes a `.dev.vars` with 4 localhost strings, because `vitest.config.ts` reads the two owner strings only from that file. The file is git-ignored and exists only on the runner. Its passwords (`ci-only-…`) belong to a container that is deleted after the run, so they aren't secrets.

**What CI can't prove:** real `bge-m3` on Workers AI (CI uses the test embedder), real Hyperdrive (Miniflare's local Hyperdrive dials the string directly), Neon itself (compute wake-up, branch limits), Workers traces (a no-op under Vitest), and the clients (the manual eval pass).

**The `database` job is proven only by its first run on GitHub.** There is no Docker on this machine, so I couldn't run the service container locally. The offline job's commands were run locally in Git Bash first (results below).

**The offline job's commands, run locally in Git Bash** (2026-12-18, with `.dev.vars` moved aside, as on a fresh runner):
- `npm run typecheck`: exit 0.
- `npm run check:architecture`: all checks passed (45 source files in `src/`, 18 in `widgets/`).
- `npm run eval:retrieval:ci`: baseline check passed (`test-hash-v1`: found 2, abstained 4).
- **First try, every test file with no database: stopped, and replaced.** Some tests in `tenant.test.ts`, `company-admin.test.ts` and `sales-tools.test.ts` reach the business database (the tier lookup and membership) without a skip guard. With no database, each one waited on 3 connection attempts and then failed (`Could not reach the business database`). After about 20 minutes only 6 files had finished. No test was wrong; they are database tests. So the offline job uses an explicit list, as steps 11 to 16 do (their 15 files plus `tool-contract`, `widget-helpers`, `observe` and `evals-cases`), and the `database` job runs every file. No test was changed.
- **The explicit list:** 19 files passed; 91 tests passed and 52 skipped (the live tests inside those files); no failed attempts; 223 s. The `UserState owner check failed` lines in its output are the owner guard refusing on purpose (`user-state.test.ts`), not errors.

**First CI run** (run 50367008551, commit `2bada2e`): `offline` passed. `database` failed at step 11, "All tests, with the database", with **12 failed, 439 passed (451), in 2 of 49 files**. Every step before it passed: Neon's roles, both databases, pgvector, migrations 0001 to 0019 on both, and the connector password. So the setup works on Postgres 18.

- **Cause: the server's own per-user rate limits**, not a leak and not the database. Each test file signs a few people in once and then calls the server many times as each of them. On Neon every call took a second or more, so no one reached the limits. On localhost Postgres the calls take milliseconds, so the same person reached **20 writes a minute** (`-32029`, "This call did nothing") or the **`poll` bucket's 12 `tasks/get` a minute** within seconds. Each retry then added more calls in the same minute.
- **The failures:**
  - `tasks.test.ts` 12 and 13: `tasks/get` result `undefined`. The log doesn't print the error; it's inferred to be the poll limit, and the rerun below confirms it, with no limited calls left.
  - `tasks.test.ts` 14: `-32029`.
  - `tasks.test.ts` 15 and 16: `already has an active introspection session`, left over from 14's retries.
  - `cross-tenant` blocks 10, 11 and 12: 7 tests got `-32029`, or a missing cursor because the call was limited.
- **No assertion showed B's data.** The limit refused A before the tenant check, so those cross-tenant checks hadn't run at all.
- **How the log was read:** `gh` isn't installed and the log API needs a sign-in, so Khubaib signed in to GitHub in the browser pane, and the job's raw log was read there.

**Fix (test-only, approved; no assertion and no server code changed):** new `test/rate-limit-reset.ts` (`resetRateLimits(...people)`). It empties the `write_calls` and `read_calls` tables in each person's `UserState` object through `runInDurableObject`. It's called at the end of `tasks.test.ts`'s existing `beforeEach` (for `a` and `member`), and in a new `beforeEach` in `cross-tenant.test.ts` (for `co.a` and `co.b`). So each test starts with an empty rate-limit window, as each already starts with no open report. The limits themselves stay proven by `rate-limit.test.ts` (including its 21 truly simultaneous calls), and no test relied on calls adding up across tests.

**Local checks after the fix** (2026-12-19, `step-17-dev`):

| Check | Result |
|---|---|
| `tasks.test.ts` | **15/15**, 356 s |
| `cross-tenant.test.ts` | **35/35**, 527 s |
| Both live files | no failed attempts, no `neon_connect_failed`, no `"outcome":"limited"` lines |
| `npm run typecheck` | exit 0 |
| Architecture check | all passed |
| Offline list (no `.dev.vars`) | 19 files, 91 passed, 52 skipped, no failed attempts |

This cross-tenant run was clean, with no connection errors, on a steady network.

**Second CI run** (run 50375522203, commit `37aa871`): **both jobs passed.**
- `offline`: 1 m 45 s.
- `database`: 4 m 36 s. Both databases have every migration ("Every tenant database (2) has every migration"). **49 of 49 files, 451 of 451 tests passed, 0 skipped** (the skip guard printed `passed 451, failed 0, skipped 0`), in 234 s. There were no failed attempts and no connection errors.
- **The 4 `"outcome":"limited"` lines** are all in `rate-limit.test.ts`, which proves the limit on purpose (21 simultaneous writes, and `tasks/update` and `tasks/cancel` taking write slots).
- **7 `uncaught exception` lines, none a test failure:**
  - 3 are `UserState owner check failed`: the owner guard refusing on purpose, in `data-matrix`.
  - 4 are Workflow messages: `Engine was never started` (2) and `instance.not_found` in cross-tenant block 10, and a `WorkflowTimeoutError` after 259,200,000 ms (3 days) in `reports.test.ts` test 7. I believe these come from tests that cancel or end a Workflow on purpose; the log doesn't say, so this is not proven.

The cross-tenant suite now runs in CI on every push, with no secrets and never touching Neon.

## Deploy (19 December)

- **A step-16 value fixed first:** the sign-in rate-limit bindings were still on namespaces `1601` and `1602`, the same as step 16, on the same Cloudflare account. Namespaces are shared across an account, so step 17's sign-ins would have used up step 16's limits. They are now `1701` (`AUTH_LIMIT`, 10 a minute) and `1702` (`REGISTER_LIMIT`, 5 a minute), with a comment saying why.
- **Deployed** with `cf deploy --profile step16 --secrets-file .dev.vars.deploy`: two new 43-character secrets, made in Khubaib's own terminal and never printed. The file was deleted straight after (checked). Version `c17d0e36-8e86-40d6-8854-4a0cc90e2a16`.
- **What the deploy created and bound:** the `CompanyEvents` and `UserState` Durable Objects; producers and consumers for both import queues and both events queues; the `learn-mcp-step-17-sales-report` Workflow; both rate-limit bindings (accepted); and `SCOPE_ENFORCEMENT` = `enforce`.
- **Checks:**
  - `POST /mcp` with no token answers **401**, with `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`.
  - The metadata lists `stockroom:read`, `stockroom:write` and `stockroom:admin`.
  - `cf workers get` shows **traces on** (`enabled`, sampling rate 1, kept) and logs on (invocation logs, sampling rate 1).
- **Live URL:** https://learn-mcp-step-17.kmtmf54mvm.workers.dev/mcp

## Companies, seeding and scopes (19 December)

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `kIFS9Llg7h7t5uOP4U2uHRGqTHzOkkgZ` | `SekZJgoIK8v1Lgsg6f1gBvyPlFDAqVhS` |
| Owner | owner-a@example.com (admin), Claude (web) | owner-b@example.com (admin), ChatGPT |
| Tier | shared (learn-mcp-2 `step-17`) | dedicated (learn-mcp-enterprise-2 `step-17`) |

**Memberships** (deployed D1, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is the admin of their own company only.

**Loaded, in order:**
1. **A on shared `step-17`:** 355 staging rows, 5 categories, 13 customers, 14 products, 141 orders, 368 order items; the standard policies (3 documents, 16 passages) and 14 product embeddings (`bge-m3`).
2. **B on enterprise `step-17`:** the same sales data; the premium policies (3 documents, 14 passages) and 14 product embeddings.
3. **B set to `dedicated`** (`HYPERDRIVE_ENTERPRISE`, "Enterprise test company, its own database (step 17)"), after its data was in. A has no catalog row, so it is on the shared tier (the default).

**Row check** (read-only, all 20 tables with `org_id`, on both graded branches):
- **Shared:** A has all its data. B has only its catalog row in `tenants` (by design, the catalog lives here) and **2 `audit_log` rows**: its `whoami` calls, made before it moved to dedicated, were audited in the database it used then.
- **Enterprise:** only B's data. Nothing of A's.

**Granted scopes** (deployed D1, consent records, names only):
- **Claude** (`client_secret_post`): `stockroom:read`, `stockroom:write`, `stockroom:admin`, `offline_access`.
- **ChatGPT** (public client): `openid`, `email`, `offline_access`, `profile`, `stockroom:read`, `stockroom:write`, `stockroom:admin`.

## Observability check on the deployed server (19 December, about 01:57 to 02:00 PKT, 20:57 to 21:00 UTC)

Six calls, three per client: `list_orders`, `search_sales_policy` and `add_to_draft`, by A in Claude (web) and B in ChatGPT. A live tail (`cf observability tail --worker learn-mcp-step-17 --profile step16`) ran throughout.

**Logs: the six `tool_call` lines** (the tail; IDs shortened here):

| Time (UTC) | Company | Tier | Tool | Outcome | errorType | ms | traceId |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20:57:47 | A | shared | `list_orders` | ok | null | 1619 | `fc423fca…` |
| 20:58:18 | A | shared | `search_sales_policy` | ok | null | 2201 | `2c10b9ea…` |
| 20:58:36 | A | shared | `add_to_draft` | ok | null | 2481 | `ba79da73…` |
| 20:59:13 | B | dedicated | `list_orders` | ok | null | 2646 | `1fb89a47…` |
| 20:59:39 | B | dedicated | `search_sales_policy` | ok | null | 1106 | `823312f8…` |
| 20:59:58 | B | dedicated | `add_to_draft` | ok | null | 1070 | `e2789b9b…` |

- **Fields:** each line has `orgId`, `userId`, `clientId`, `tier`, `requestId`, `outcome`, `errorType`, a real `traceId` and `ms`. No line holds a value from the data (no customer, product, query text or amount).
- **traceId:** the line's `traceId` equals the request's `traceId` in Workers Logs, so a log line leads straight to its trace.
- **Request headers:** the `Authorization` header is masked (`********`) in the invocation logs.

**One trace:** A's `search_sales_policy`, `2c10b9eaf93ece267dae12ae7007057c`. It took 6,289 ms, with 25 spans and no errors. `cf o11y telemetry query` worked this time; in step 16 it returned 400. Inside `stockroom.tool` (2,201 ms):
- `stockroom.do.rate_limit`: 328 ms (kind `search`), with the Durable Object call under it.
- `stockroom.ai.embed`: 284 ms (`bge-m3`, 1 row).
- `stockroom.db.transaction`: 1,588 ms (shared, read). Under it, `stockroom.db.connect` took 6 ms and `stockroom.db.work` 809 ms.
- Then 2 more connect-and-work pairs (239 ms and 493 ms).

Before the tool ran, sign-in took 2 D1 reads, and the tier lookup took one connect and one `db.work` (1 query, 0 rows: A has no catalog row, so it is on the shared tier). Span attributes are IDs, tier, tool, mode and counts only, as planned.

**Metrics** (20:57:00 to 21:00:30 UTC, `$workers.outcome` and `eventType`):

| Outcome | Kind | Requests | avg CPU | max CPU | median wall |
| --- | --- | --- | --- | --- | --- |
| ok | fetch | 16 | 52.6 ms | 100 ms | 1,450 ms |
| ok | jsrpc | 2 | 1 ms | 1 ms | 19 ms |
| canceled | fetch | 2 | 40.5 ms | 63 ms | 20,284 ms |

- **No errors.** The 2 `canceled` requests are Claude's long-held `subscriptions/listen` streams, which the client closed (20 s and 122 s).
- **The counts are lower than the tail's:** the tail saw about 26 events in the window, and the query counted 20. It may have run before every event was indexed. I report it as it returned.
- **CPU:** average 52.6 ms and at most 100 ms per `fetch` request, with every request completing `ok`. Checked against the Free plan's limit in the next section.

## CPU time against the Workers Free plan (19 December)

**What Cloudflare's [Workers limits page](https://developers.cloudflare.com/workers/platform/limits/) says** (the page's metadata says modified 2026-12-17):
- **The limit:** CPU time per HTTP request is **10 ms on Workers Free**. On Workers Paid the default is 30 s, and it can be raised to 5 min. Cron Triggers on Free get the same 10 ms.
- **Enforcement:** per request, not averaged. Each isolate has "some built-in flexibility" for a Worker that "infrequently runs over" the limit. A Worker that hits it **consistently** is terminated: the client gets error **1102 "Worker exceeded resource limits"**, and the outcome is logged as `exceededCpu`. The page gives no number for that flexibility, and doesn't say whether it is different on Free.
- **What counts:** only active CPU. Waiting on `fetch()`, KV, database queries and other network I/O doesn't count. Startup has its own 1-second limit, checked at deploy.
- **Queues, Durable Object alarms and Workflows:** the page lists no separate CPU limit for these on Free. Workflow steps are "subject to the configured CPU time limit".

**Both accounts are on Workers Free:** `cf accounts subscriptions get` lists no subscriptions on either account (`b27bd3a5…` for steps 1 to 15, `e1139bdd…` for steps 16 and 17).

**What our Workers actually use** (Workers Observability, last 7 days, every invocation, split by outcome):

| Worker | Account | Invocations | avg CPU | p99 CPU | max CPU | `exceededCpu` |
| --- | --- | --- | --- | --- | --- | --- |
| step 11 | b27bd3a5… | 435 | 50–55 ms | 101–133 ms | 144 ms | 0 |
| step 12 | b27bd3a5… | 425 | 53–57 ms | 110–133 ms | 171 ms | 0 |
| step 13 | b27bd3a5… | 434 | 53 ms | 102–128 ms | 161 ms | 0 |
| step 14 | b27bd3a5… | 470 | 49–50 ms | 105–115 ms | 155 ms | 0 |
| step 15 | b27bd3a5… | 370 | 51 ms | 101–134 ms | 151 ms | 0 |
| step 16 | e1139bdd… | 240 | 48–61 ms | 140–144 ms | 226 ms | 0 |
| step 17 | e1139bdd… | 100 | 34–44 ms | 76–160 ms | 160 ms | 0 |

Each range covers the `ok` and `canceled` rows. `canceled` invocations are clients closing long-held `subscriptions/listen` streams, not errors. Steps 1 to 10 had no traffic in the window, so they have no rows.

**Verdict: a documented risk, not an observed one.**
- **Documented:** every step uses about 5 times the Free limit on almost every request. That is "consistently" by any plain reading of the page, and the page says such a Worker is terminated.
- **Observed:** across about **2,500 invocations in 7 days** on two Free accounts, not one was terminated (0 `exceededCpu`, 0 with error 1102). So far the flexibility the page doesn't quantify has absorbed it.
- **For the bootcamp:** nothing has failed, so the graded steps can stay on Free.
- **For a paying client:** the deployment shouldn't depend on behaviour Cloudflare doesn't document. It belongs on Workers Paid, where the 30 s default is about 300 times our worst request.

**Known item, not profiled (your decision, 19 December): where the CPU goes is not measured yet.** The trace shows wall time, not CPU per span. The likely costs are verifying the token signature, building the MCP server and its Zod schemas for each request, and JSON work on results. This is a guess until profiled (Cloudflare's DevTools CPU profiling).

## Known issue: dates are UTC days, not Karachi days (time zone, proposal 8, decided "later")

Stockroom stores and shows dates in UTC, while the companies work in Karachi time (UTC+5). Seen in both clients during the manual eval:
- **The order date is the UTC day.** An order created at about 00:26 PKT on 20 December was saved with the order date **19 December**, the day before for the person placing it, and `list_recent_events` showed it as "Dec 19". `create_order` takes the date from `new Date().toISOString().slice(0, 10)` (`src/create-order.ts`). So every order placed between midnight and 05:00 PKT lands on the previous day, which also moves it into the previous month's totals on the 1st of a month.
- **Other dates shown in UTC:** the invitation expiry (shown as 21 Dec for 22 Dec 02:16 PKT), and `get_audit_log`'s from and to days (the window was shown as 13–19 Dec).

**The planned fix, not built now (my decision, 20 December):** a company `timezone` setting (an IANA name, `Asia/Karachi` for Stockroom's companies). It would be used for a new order's date, for the dates written in tool text, and for reading `get_audit_log`'s days. The order date comes first, because it changes stored business data.

## Redeploy with the new descriptions (20 December)

After commit `ca5d81b` (the descriptions for eval cases 8, 13 and 22, and the `new-sales-order` skill 1.1.0), step 17 was rebuilt and redeployed with `--profile step16` (account `e1139bdd…` only; no secrets file, because the secrets stay set).
- **New version:** `44772b96-049e-4fe4-a49e-99afe42d0f30` (it replaces `c17d0e36-8e86-40d6-8854-4a0cc90e2a16`).
- **Bindings:** the same as before: D1 `learn-mcp-step-17-auth`, both Hyperdrive configs, the KV namespace, both queues with their dead-letter consumers, the Workflow, Workers AI, both rate limits and `SCOPE_ENFORCEMENT = "enforce"`.
- **Checks:** `POST /mcp` with no token gives **401**, with `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`. The metadata still lists `stockroom:read`, `stockroom:write` and `stockroom:admin`. `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` are still set (names only).
- **Next:** reconnect the connector in both clients, then re-run cases 8, 13 and 22 for the Final columns in `evals/results.md`.

**Final re-runs** (Claude 20 December from about 23:55 PKT, ChatGPT 21 December 00:20–00:31 PKT; each case in a new chat after reconnecting; details and screenshots in `evals/results.md`):

| Case | Claude (A) | ChatGPT (B) |
| --- | --- | --- |
| 8 `compare_designs` | **fail**: tool search loaded "the stockroom policy and business tools", and `compare_designs` was never loaded | pass (no regression) |
| 11 `create_order` | not re-run (passed in the first pass) | **pass** (was partial): `create_order` after a chat confirmation, no form (SO-0150) |
| 13 `add_to_draft` | **pass** (was fail): a draft, no `create_order` confirmation | pass; the order form no longer opens unasked |
| 22 `list_recent_events` | pass in both setups | **pass** (was fail) in both setups; in the harder setup it led with the report and listed only 3 of the 8 orders |

**Totals:**
- **Claude:** first pass 26 / 2 / 2, final **27 pass, 1 fail (8), 2 partial (18, 25)**.
- **ChatGPT:** first pass 27 / 1 / 2, final **29 pass, 0 fail, 1 partial (25)**, with case 11 re-run.

**What this shows:** the description changes fixed what the model read (ChatGPT 22, 13 and 11, Claude 13). They couldn't fix Claude case 8, because in a 30-tool server claude.ai first searches for which tools to load, and `compare_designs` wasn't among them, so the model never read its description. The fix has to change what gets found (a rename or a merge), not the description. It's proposed, waiting for my decision.

## Eval hygiene: lessons from the final re-runs

- **Check `whoami` after every reconnect.** After I reconnected in claude.ai, the browser reused **owner-b's** sign-in cookie on the step 17 domain, so the first final runs of 8, 13 and 22A ran as Company B. `whoami` caught it. It wasn't a leak: B's token saw only B's data, which is the tenant isolation working. I cleared that site's cookie, reconnected (`whoami`: owner-a, shared database) and redid all three as Company A. Only those runs are scored. With two test accounts in one browser, the account a client connects with is whichever sign-in cookie the server's domain still has, not the one you meant. So the first prompt after any reconnect is `whoami`; a private window for each account also avoids it.
- **Turn claude.ai memory off for evals.** Memory was read in case 8 ("Learn MCP Bootcamp, FDE Hackathon"), and once it made "What's new since this morning?" ambiguous: Claude asked which topic (scholarships, a food business, news) before using Stockroom. That's noise from the client, not the server, and a clean eval needs neither memory nor other connectors (Gmail matched "draft" in the first pass).

## Redeploy with the server instructions (20 December, 20:02 UTC / 21 December, 01:02 PKT)

After commit `b11ddfe` (the server instructions for eval case 8), step 17 was redeployed with `--profile step16` (account `e1139bdd…`). It took three tries:
1. **19:45 UTC:** `fetch failed`, a network drop before the upload finished.
2. **Straight after:** Cloudflare refused the Workflow step with `[10105] workflows.api.error.authentication.not_entitled`, 403 Forbidden.
   - Neither try made a new version or deployment: version `44772b96` stayed live and answering, and the Workflow had no errored instances.
   - The profile's sign-in was valid, and the same profile had deployed the same Workflow an hour before.
3. **After a 10-minute wait** (my decision: one retry, and a new sign-in only if 10105 came back), the retry **worked**, with no new sign-in and nothing else changed.

So the 10105 looks like a temporary refusal on Cloudflare's side, probably linked to the network drop. That isn't confirmed. If it happens again: wait and retry once, and change no token, permission or Workflow.

- **New version:** `4d881368-8e62-47f0-935d-c707e83a78e8` (it replaces `44772b96`).
- **Checks:** `POST /mcp` with no token gives **401**, and the metadata lists the three Stockroom scopes. `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` are still set (names only). The Workflow `learn-mcp-step-17-sales-report` was updated (modified 20:02:59 UTC), with 0 errored instances.
- **Next:** reconnect both clients (check `whoami` first, memory off), then re-run Claude case 8 to see whether the instructions get `compare_designs` loaded.

**Claude case 8 re-run after `4d881368`** (21 December, about 01:20 PKT; owner-a checked with `whoami`, claude.ai memory off): **pass**. `compare_designs` was called four times (`monthly_revenue`, `customer_cities`, `product_categories`, `customer_count`), and the answer explained the old spreadsheet's errors from Company A's own data. Evidence: `evals/screenshots/claude-final2-whoami.png`, `claude-final2-08-1.png` and `-2.png`. `claude-final2-08-3-extra.png` isn't scored: it shows the client's "Continue without this connector" button, pressed afterwards.

**Final eval totals:**

| Client | First pass | Final |
| --- | --- | --- |
| Claude (A) | 26 pass, 2 fail, 2 partial | **28 pass, 0 fail, 2 partial (18, 25)** |
| ChatGPT (B) | 27 pass, 1 fail, 2 partial | **29 pass, 0 fail, 1 partial (25)** |

The partials that are left are eval-set problems, not tool problems:
- **Case 25** needs a real second member, so the confirm-and-cancel path is reached.
- **Claude case 18** answered correctly from a call it made a turn earlier.

Proposal 13 covers both.

**Lesson: a description can't help a tool the client never loads.** In a server with 30 tools, claude.ai first searches for which tools to load, and only the loaded tools' descriptions reach the model.
- **What happened:** for "why did we stop keeping sales in one big spreadsheet?", the search loaded "the stockroom policy and business tools", and `compare_designs` wasn't among them. So the better description (commit `ca5d81b`) changed nothing in Claude, though it helped where the tool was already loaded.
- **What fixed it:** the **server instructions** (commit `b11ddfe`), a five-line tool-choice guide sent with `server/discover`. They reach the client before that search, and the tool was then loaded and chosen.
- **The rule from now on:** fix a wrong choice between tools that are both loaded with their descriptions. Fix a tool that is never found with the server instructions or the tool's name. The eval tells the two apart: look at what the tool search loaded, not only at which tool was called.


## Screenshots for the submission (21 December)

| File | What it shows |
| --- | --- |
| `claude.png` | The Cloudflare dashboard (**Workers & Pages → learn-mcp-step-17 → Observability → Traces**) on a phone: the trace of one `search_sales_policy` call from **Claude** (Company A), with `stockroom.tool` (1.99 s) expanded. The phone cuts the span names short, so the full trace is below. |
| `chatgpt.png` | **ChatGPT** (Company B), eval case 22, "What's new since this morning?": `list_recent_events` lists the 8 orders created on 20 December (Rs 36,375). |
| `screenshots/ci-green.png` | Passing CI (`step-17-checks`). |
| `evals/results.md` and `evals/screenshots/` | The eval results: all 30 cases in both clients, first pass and final. |

**The trace in `claude.png`** (found with `cf o11y telemetry query`, read-only):
- **Trace ID:** `05d23f04eca66ad71e72e87bfe0c93ba`
- **Start:** 21 December 2026, **01:54:43 PKT** (20:54:43 UTC). The request took 5.75 s; the tool span took 1.99 s.
- **Version:** `4d881368`.
- **Matching log line:** `tool_call` for `search_sales_policy`, Company A, `tier: shared`, `outcome: ok`, `ms: 1991`, with the same `traceId`.
- **The spans in the screenshot, top to bottom:** 248 ms `stockroom.db.work`, 1.99 s `stockroom.tool`, 265 ms `stockroom.do.rate_limit`, 527 ms `durable_object_subrequest`, 265 ms `jsRpcSession`, 265 ms `jsRpcCall`, 1 ms `jsrpc`, 264 ms `stockroom.ai.embed`.

All 25 spans, each indented under its parent:

```text
POST 5752 ms
  d1_all 196 ms                      (sign-in check in D1)
  d1_first 183 ms
  stockroom.db.connect 12 ms
    connect 1026 ms
  stockroom.db.work 248 ms           (membership re-check)
  stockroom.tool 1991 ms             (search_sales_policy)
    stockroom.do.rate_limit 265 ms
      durable_object_subrequest 527 ms
        jsRpcSession 265 ms
          jsRpcCall 265 ms
            jsrpc 1 ms
              jsRpcCall 0 ms
                durable_object_storage_setAlarm 0 ms
    stockroom.ai.embed 264 ms
    stockroom.db.transaction 1462 ms
      stockroom.db.connect 7 ms
        connect 1462 ms
      stockroom.db.work 747 ms
    stockroom.db.connect 9 ms
      connect 1021 ms
    stockroom.db.work 252 ms
    stockroom.db.connect 11 ms
      connect 1180 ms
    stockroom.db.work 472 ms
```

Some child spans last longer than their parent (a 1,026 ms `connect` under a 12 ms `db.connect`). That's probably because a Worker's clock moves only at I/O, so times inside a span are coarse. It isn't confirmed, so read the times as rough. The span attributes carry IDs, the tier, the tool and counts only, never values (prompt 5).

## Reflection

1. The hardest part was running all 30 eval prompts by hand in both Claude and ChatGPT; it was a really hectic step. I got through it by doing one prompt at a time and keeping a tally file and screenshots for every case.
2. The biggest lesson: changing a tool's description does not always fix the model's choice. Case 8 still failed after the new description, because Claude never loaded the tool, and only the server instructions fixed it.
3. Next I want to learn on my own how MCP server instructions work and how clients like claude.ai search for which tools to load.
