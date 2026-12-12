# Step 14 notes: Long-Running Work with MCP Tasks

**Live server:** https://learn-mcp-step-14.khubaibmuhammad464.workers.dev/mcp (version `a24797bc`)

**Defence video:** not needed, step 14 is not a milestone (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup: step 14 as its own step

I copied step 13 by following "Copying a step" in AGENTS.md, so step 14 deploys as `learn-mcp-step-14` beside the earlier steps and shares none of their resources.

- **Copied:** 140 files, including `.dev.vars.example` and `.dev.vars.ai` (git-ignored, copied without opening it).
- **Not copied:** `README.md`, `NOTES.md`, the screenshots, `.dev.vars`, `.dev.vars.step-13`, `node_modules/`, `.wrangler/`, `widgets/dist/` and `src/*.generated.ts`.
- **Renamed:** 106 replacements in 34 files, covering:
  - the Worker and server name, `package.json` and the lockfile;
  - the `:step-14` scripts that read `.dev.vars.step-14`;
  - `step-14-dev` and `BETTER_AUTH_URL`;
  - the Workflow `learn-mcp-step-14-sales-report`, and the queues `learn-mcp-step-14-order-imports` and `-dlq`.
- **Kept as they were:**
  - comments that say a feature came "(step 13)", because they record history;
  - every file in `db/migrations/`, because `migrate.ts` checks their checksums.
- **The plain copy was committed first** (`ebd09d7`), because `cf migrate` refuses to run while `git status` shows changes.

## Moving step 14 from Wrangler to the Cloudflare CLI (`cf`)

The bootcamp moved from Wrangler to the Cloudflare CLI after step 13, so step 14 is the first of my steps on `cf`. Steps 1 to 13 stay on Wrangler and were not touched.

- **Node had to be upgraded.** `cf` 1.1.0 needs Node `^22.23.0 || ^24.22.0 || ^26.12.0`.
  - On Node 24.12, `npm` warned `EBADENGINE`, and the dry run ended with a Windows assertion crash.
  - After upgrading to Node 26.15.0 (npm 11.21.3), the crash was gone.
  - Neither AGENTS.md nor `package.json` pins a Node version.
- **`cf migrate --dry-run`, then `cf migrate`** (pinned to `cf@1.1.0`). It:
  - installed `cf` and `@cloudflare/vite-plugin`;
  - wrote `cloudflare.config.ts` with every binding from `wrangler.jsonc`;
  - updated `.gitignore` to add `.cloudflare/`.
- **`cloudflare.config.ts`, finished by hand:**
  - `accountId` set to `b27bd3a5…`, so no command can land on the old account;
  - `compatibilityDate: "2026-12-11"`, the date in UTC (my local date was a day ahead);
  - no static assets;
  - every binding checked against the old `wrangler.jsonc`.
- **Queues as triggers.** Each consumer is one entry in `triggers`:
  - the main queue (batch 5, timeout 5 s, 3 retries, 30 s retry delay, concurrency 2, `deadLetterQueue` set to the DLQ);
  - the DLQ's own consumer (batch 10, 1 retry, concurrency 1).

  I confirmed the shape from `cf`'s own types rather than guessing.
- **The Durable Object:**
  - `exports.durableObject({ storage: "sqlite" })`, with no `USER_STATE` binding;
  - the code reaches it through `exports.UserState` from `cloudflare:workers`.
- **The Workflow:** `exports.workflow(...)`, plus a `SALES_REPORT` binding, kept so the code and tests didn't change.
- **The build:**
  - moved to Cloudflare's Vite plugin in `vite.config.mts`, keeping the `zod/v4` → `zod` alias from step 9;
  - `wrangler` and `wrangler.jsonc` removed;
  - the scripts now run `cf` (`cf dev`, `cf deploy`, and `cf d1 migrations apply <id> --dir migrations`);
  - `vitest.config.ts` uses `config: true`.
- **Types:** `cf workers types` writes `.cloudflare/types/index.d.ts` (git-ignored), and `worker-configuration.d.ts` is gone.

### Type fixes after the move (approved before applying)

The first typecheck under `cf` had 106 errors, in three groups.

- **A: local-only values.** The local-only values in `.dev.vars` (the migration and local Hyperdrive strings) are no longer in `Env`. `test/local-env.d.ts` now declares them, for tests only.
- **B: the Durable Object.**
  - `userState(env, tenant)` became `userState(tenant)`, reaching the object through `exports.UserState.getByName(tenantObjectName(tenant))`.
  - The name still comes only from `tenantObjectName` (`org:<orgId>:user:<userId>`), and the owner is still passed on every call for the guard.
  - The tests reach the object the same way, including one line of the cross-tenant suite (block 8's owner check, line 488).
- **C: `exports.default`.** `exports.default` is typed as optional, so the test helpers call `exports.default!.fetch(...)`, including cross-tenant line 51. This is a type assertion only.

Two more type-only changes were needed:
- **`cloudflare.config.ts` imports the entrypoint** (`import * as entrypoint from "./src/index.ts" with { type: "cf-worker" }`), so `cf` types `exports.UserState`.
- **That made `Env` circular,** because `src/index.ts` used `satisfies ExportedHandler<Env>`. Its default export is now annotated, `const worker: ExportedHandler<Env> = {…}`, and `test/imports.test.ts` calls `worker.queue!(batch, env, ctx)`.

**After the fixes:**
- the typecheck had 0 errors;
- the CI set (`user-state`, `imports`, `reports`) passed 17, with 13 skipped;
- a grep of `src/` found no `USER_STATE`, and `tenantObjectName` is still the only place that builds a Durable Object name.

## Resources on account `b27bd3a5…`

`cf auth login` was approved in the browser. `cf auth whoami` showed one account only, `b27bd3a5…`. Every resource was made with `cf`, run as `node node_modules/cf/bin/cf`, because `npx.cmd` breaks quoted arguments that contain spaces.

| Resource | Name | ID |
| --- | --- | --- |
| D1 | `learn-mcp-step-14-auth` | `27b978aa-988a-4546-afae-1df06bb34bac` |
| KV | `learn-mcp-step-14-settings` | `078f5f2851b24ff485acdf263b7b651f` |
| Queue | `learn-mcp-step-14-order-imports-dlq` | `3614dc1785df4dd0a1e317d61073a217` |
| Queue | `learn-mcp-step-14-order-imports` | `ab1482f8851d4372925fe915120675dc` |
| Hyperdrive | `learn-mcp-step-14` | `1f1bf173161544b59c6172e8b04c714c` |
| Hyperdrive | `learn-mcp-step-14-enterprise` | `2e0ab56f971140b1b29406a871d0dbfc` |

- **The auth migration** `0001_better_auth.sql` was applied with `--local` first, then to the remote database. `cf` asked "continue?" and used its non-interactive default, yes. A read-only `cf d1 query` showed Better Auth's tables.
- **The account now has:**
  - 4 of 10 D1 databases;
  - 8 of 10 Hyperdrive configs, so step 16 will need an old step's configs deleted first.

### Hyperdrive without a password in a file or a chat

`cf hyperdrive create` takes plain flags (`--origin-host`, `--origin-user`, `--origin-password` and the rest), so no JSON had to pass through Windows PowerShell 5.1. PowerShell 5.1 strips quotes inside arguments to native programs.

- **I ran each create in my own terminal.** The command read the connector password from `.dev.vars.step-14` into a variable, so it was never typed, shown or written to a file.
- **The passwords are safe as plain arguments:** they are base64url only (43 characters, no quotes or spaces).
- **`create` has no caching flag,** so Claude then ran `cf hyperdrive edit <id> --caching-disabled` on each config.
- **`cf hyperdrive get` confirmed:**
  - `learn-mcp-step-14` points at `ep-twilight-rice` and `learn-mcp-step-14-enterprise` at `ep-withered-poetry`;
  - the user is `stockroom_app`, the database is `neondb` and the port is 5432;
  - caching is off, and no password is returned.
- **No JSON files were made,** so there was nothing holding a password to delete.

## Neon

- **The shared tier** is in the learn-mcp-2 project, and **the enterprise tier** is in learn-mcp-enterprise.
- **I deleted `step-13-dev`** in learn-mcp-enterprise first.
- **Then, in both projects:** `step-14` from `step-13`, and `step-14-dev` from `step-14`, with auto-delete set to Never.

| Project | Branch | Endpoint | File |
| --- | --- | --- | --- |
| learn-mcp-2 | `step-14` (graded) | `ep-twilight-rice-bi0sfflj` | `.dev.vars.step-14` |
| learn-mcp-2 | `step-14-dev` | `ep-shy-math-bii9uot8` | `.dev.vars` |
| learn-mcp-enterprise | `step-14` (graded) | `ep-withered-poetry-biob7e4n` | `.dev.vars.step-14` |
| learn-mcp-enterprise | `step-14-dev` | `ep-steep-unit-bion1n0e` | `.dev.vars` |

**Read-only checks**, with no strings shown:
- every owner string is direct (no `-pooler`), uses `neondb_owner` and matches the table;
- every branch has migrations 0001–0015 ("Nothing to apply");
- `stockroom_app` already existed on each branch.

**The branches came with step 13's data:**
- the shared branches have 282 orders in 2 companies;
- the enterprise branches have 1,138 orders in 8 companies.

Step 14's new sign-in database gives the companies new IDs, so those rows belong to nobody here.

**Connector passwords:** `stockroom_app` has a new random password on all four branches (`db:connector`, `db:connector:enterprise`, `db:connector:step-14` and `db:connector:enterprise:step-14`). Each connector string went straight into its git-ignored env file. Step 13's branches and its deployed Hyperdrive configs are separate, so they were untouched.

## Database tests on `step-14-dev`

- **First run: 20 passed, 29 skipped.** It looked green, but it proved nothing about the databases. Under `cf` (`config: true`), the tests' `env` holds only the keys `cloudflare.config.ts` declares. Wrangler's test pool used to load all of `.dev.vars`. So `MIGRATION_DATABASE_URL` and the local Hyperdrive strings were missing, and every live test skipped. A probe that printed key names only (never values) confirmed it.
- **The fix, in `vitest.config.ts` only.** When the config is loaded, it reads `.dev.vars` (already parsed there for Hyperdrive) and passes four keys into the test bindings:
  - `MIGRATION_DATABASE_URL` and `ENTERPRISE_MIGRATION_DATABASE_URL`;
  - the two local Hyperdrive strings.

  Each is passed only if it starts with `postgres://` or `postgresql://`. No string is written into the file, and the real `BETTER_AUTH_SECRET` is never passed (the tests keep their test-only secret). No test changed.
- **Rerun:** 8 files, **49 of 49 passed, 0 skipped**, in 301 s, with no failed attempts and no leak. The files were `connector-role`, `db`, `router`, `server-per-request`, `user-state`, `drafts`, `rate-limit` and `reports`.
- **CI without `.dev.vars`** (a clean copy, then deleted):
  - `npm ci`, `npm run typecheck` and the retrieval set passed;
  - `user-state`, `imports`, `reports`, `connector-role` and `drafts` gave 17 passed and 26 skipped, with no crash;
  - the live tests skip there as before.

## Prompt 2: the MCP Tasks extension in plain words

Read from the extension's 2026-07-28 spec (`modelcontextprotocol/ext-tasks`, `specification/2026-07-28/tasks.md`).

- **Asking for a task.** The client puts `"io.modelcontextprotocol/tasks": {}` in the extensions of its capabilities on each request. Only then may the server answer a tool call with a task instead of a result: `resultType: "task"`, a `taskId`, a `status`, `createdAt`, `lastUpdatedAt`, `ttlMs` and an optional `pollIntervalMs`. The task must exist before that answer is sent, so the very next `tasks/get` finds it.
- **The lifecycle.** A task is `working` while the server works. It is `input_required` when it needs an answer from the user; its `inputRequests` hold elicitation requests, each under a key. It ends `completed` (with the tool's result; a tool error is still "completed"), `failed` (a protocol error) or `cancelled`. Those three are final.
- **The methods.**
  - `tasks/get` reads the task as it stands.
  - `tasks/update` sends answers in `inputResponses`, under the same keys. Unknown or already-answered keys are ignored, and the reply is an empty acknowledgement.
  - `tasks/cancel` asks the server to stop, and is also acknowledged empty. Cancelling is cooperative.
  - There is no `tasks/list` and no `tasks/result` in this version.
- **Errors.** A task ID the server doesn't know gets `-32602` ("Task not found"). A `tasks/*` call from a client that didn't declare the extension gets `-32021`.
- **Security.** Task IDs must be unguessable, every task request is authorized again, and `inputRequests` deserve the same care as any elicitation.

**Who supports it today** (the extensions client matrix, checked on 2026-12-12; community-maintained): Claude (web) and Claude Code support Tasks; Claude Desktop and ChatGPT aren't marked. Step 14's README says Tasks has been generally available in Claude for Pro, Max and Ultra since 2026-11-24. So Claude can follow a task, and ChatGPT keeps using step 13's tools.

## Risk check before building: can a tool return a task?

Before writing any task code, a throwaway test (its own tiny server, SDK 2.4.0, no auth or database; deleted afterwards) checked:

- a registered tool can return `resultType: "task"`, and the SDK passes it through (adding `content: []`);
- the tool can see the client's capabilities in `ctx.mcpReq.envelope["io.modelcontextprotocol/clientCapabilities"]`;
- a custom `tasks/get` handler works, and the SDK adds `resultType: "complete"` to its answer;
- throwing `-32602` from it gives exactly the spec's error;
- `server/discover` advertises the extension once it's registered.

So the server side is written by hand from the spec, with no new dependency. (`@modelcontextprotocol/ext-tasks` is a client-side package.)

## Migration 0016: reports over a period, ready for tasks

Shown in full before it was applied. It:

- adds `period_start` and `period_end` (the first day of the first and last month), fills them from `year` for every existing row (January to December), then makes both NOT NULL;
- adds checks: whole months, start not after end, at most 24 months, and `year` = the year of `period_end`;
- adds `status_message`, `confirmed_by`, `confirmed_at` and `cancelled_by`;
- widens the status list to add `awaiting_confirmation` and `cancelled`, and requires a reason for `refused`, `expired`, `failed` and `cancelled`;
- replaces the unique index "one open report per company and year" with "one open report per company and period".

**No row is deleted**, and every old row passes every new check. The dropped checks and index are replaced in the same transaction, which `migrate.ts` wraps in `begin`/`commit`.

**Applied:** to both `step-14-dev` branches first, then, after `connector-role` and the touched tests passed, to both graded `step-14` branches. Read-only checks afterwards, on all four branches: step 13's published report kept `year` 2026 and now has the period 2026-01-01 to 2026-12-01, and no row has an empty period.

**Grants:** `stockroom_app` has table-level `SELECT, INSERT, UPDATE` on `sales_reports` and no column-level grants, so the new columns are covered with no new grant. There's still no `DELETE`, and `connector-role.test.ts` still passes.

**Every insert path fills the period.** All inserts go through `startReport`. Step 13's `start_sales_report` (only a year) turns it into January to December, and `generate_sales_report` passes its months. Before this fix, `start_sales_report` would have failed on the NOT NULL columns. ChatGPT depends on it, so `tasks.test.ts` test 2 checks it still works.

## Prompt 3: the sales report as a task

- **`generate_sales_report({ from_month, to_month })`**, whole months, at most 24:
  - to a client that declared Tasks on this request, it answers with a task handle;
  - to every other client, it answers with a plain result (a `report_id`), like `start_sales_report`.
- **One ID for three things:** the task ID is the `report_id`, which is also the Workflow instance ID. The report row in Neon is the truth every answer comes from, so any copy of the stateless Worker can answer.
- **The handle:** `ttlMs` is 4 days (the 3-day approval wait plus a margin), and `pollIntervalMs` is 5 seconds. It's read back from the database before it's sent, so `tasks/get` finds it at once.
- **`tasks/get`** (in `src/tasks.ts`) maps the row to the spec's statuses:

  | Report status | Task status |
  | --- | --- |
  | `running` | `working`, with a status message |
  | `awaiting_confirmation` | `input_required` for the starter; `working` for anyone else |
  | `awaiting_approval` | `input_required` for an admin; `working` for anyone else |
  | `published` | `completed`, with the report |
  | `refused` or `expired` | `completed`, with an error result |
  | `cancelled` | `cancelled` |
  | `failed`, or a run that stopped | `failed` |

- **Tenant isolation.** The task ID alone is never enough. `tasks/*` run for the caller's company from the verified token, with membership re-checked on every request, and the row is looked up inside that company's transaction. Another company's ID, a random ID and a malformed ID all get exactly `-32602 "Failed to retrieve task: Task not found"`.
- **The fallback.** Step 13's `start_sales_report`, `get_report_status` and `approve_report` stay, so ChatGPT (and any client without Tasks) works as before, now with the period in `get_report_status`.
- **Startup cost.** `src/tasks.ts` only defines functions and constants. Nothing is built when the Worker starts.

## Prompt 4: questions, answers and cancelling

- **The size question.** A period over 12 months stops before reading any order: the report waits in `awaiting_confirmation`, and the starter's task shows `input_required` with a `confirm-size` form.
  - **Yes:** recorded as `confirmed_by`, then the run is woken. In one step, the run re-checks that the starter is still a member and only then goes on.
  - **No:** the report is cancelled.
  - **The starter removed before the run goes on:** it ends `cancelled` with "The person who started this report is no longer a member of the company, so it was cancelled before it was built."
- **The approval form.** Once built, an admin's task shows `input_required` with an `approve` form and the totals. A member sees `working`, "waiting for a company admin to approve it".
  - **At answer time,** the server re-checks in the databases that the caller is still a member AND still an admin, and only then records the approval and wakes the run.
  - **No** cancels the report.
  - **Step 13's re-check before publishing stays,** so a demotion after answering still stops the publish.
- **Refused answers.** A member answering the approval, or anyone but the starter answering the size question, gets `-32003 "Not allowed (403): … Nothing was changed."`. Keys that aren't outstanding (unknown, or already answered) are ignored, as the spec says.
- **Cancel rights.** `tasks/cancel` (and a "No") is allowed only for the starter or a current admin, re-checked in the databases at that moment. A plain member cancelling someone else's report gets `-32003` and nothing changes.
  - **The order:** cancelling marks the row `cancelled` first (who, and why), with a conditional update, then terminates the Workflow instance. Every write the run makes is conditional on an open status, so a run that's still going can't undo the cancel.
  - **A finished report** is left as it is.
- **Rate limit.** `tasks/update` and `tasks/cancel` take a write slot from the caller's Durable Object, like the write tools (`WRITE_TASK_METHODS` in `server.ts`). At the limit they get `-32029` with `retry_after_seconds` in the error's data. `tasks/get` only reads and is never limited.
- **One thing I got wrong first.** The SDK lifts `inputResponses` off every request's params into `ctx.mcpReq.inputResponses`, because 2026-07-28's multi-round-trip requests use the same field. My first `tasks/update` read it from params and got `undefined`. 6 tests failed on every attempt with `Invalid params for tasks/update: inputResponses: Invalid input: expected record, received undefined`. Reading it from `ctx` fixed them.

## Test results so far (prompts 3 and 4)

- **Prompt 3:** `tasks`, `reports`, `rate-limit` and `connector-role` passed **23 of 23**, with no failed attempts and no leak.
- **Prompt 4, first run:** `tasks`, `rate-limit`, `reports` and `tenant` gave **64 passed, 7 failed** on all attempts:
  - 6 from the `inputResponses` bug above;
  - 1 (test 4/5) that still expected prompt 3's behaviour, where an admin saw `working`. An admin now sees the approval form, so I changed the test to expect `input_required`.
- **After the fixes:** `tasks` and `rate-limit` passed **17 of 17**, with no failed attempts and no leak. `reports` and `tenant` had passed in the first run.
- **The prompt 4 tests in `tasks.test.ts`** (7 to 15):
  - a member can't see or answer the approval;
  - yes to the size question builds the report; no cancels it and terminates the run;
  - the approver removed before answering, and the approver demoted before answering, are both refused, with nothing recorded;
  - the starter removed after confirming gives `cancelled`;
  - `tasks/cancel` terminates the run;
  - keys that aren't outstanding are ignored;
  - a member can't cancel someone else's report, and an admin can.
- **In `rate-limit.test.ts`:** 21 simultaneous `tasks/cancel` give 20 runs and 1 limited; `tasks/update` is limited too, and `tasks/get` isn't.

## Cross-tenant block 11, and a block 10 fix

- **Block 10's foreign-envelope test** started its run with `year: 2026`. Step 14's run needs a period, so it now passes `from: "2026-01", to: "2026-12"`. It also first asserts that these params pass `ReportParamsSchema`. So the only thing that can refuse the run is the envelope check (`refused`, "no longer a member"), never a bad-params `no_report`, and the test can't pass for the wrong reason.
- **Block 11, test 1:** A's `tasks/get`, `tasks/update` (an approval) and `tasks/cancel` on B's task ID each get exactly the same answer as a random ID, `-32602 "Failed to retrieve task: Task not found"`. B's report isn't approved, cancelled or published, and B still sees its own approval form.
- **Block 11, test 2:** A's own task shows none of B's data or B's ID. A approves its own report, and B's report for the same months is untouched.
- **Test 2 failed on all 3 attempts as first written**, with two test faults:
  - **The watcher was released too early.** The helper disposed the Workflow watcher once the report was built, and in the test runtime that removes the run. The approval was then written, but waking the run failed (`instance.not_found`, so `-32603`).
  - **It wasn't safe to retry.** The open reports from attempt 1 made the next attempts return them instead of starting new runs (`Cannot read properties of undefined (reading 'waitForStepResult')`).

  **The fix, test only and approved:** it closes leftover open reports first, and keeps A's run watched until it has published. No check was changed.

## A lost wake-up after an approval

Test 2's failure showed a real gap. If waking the run fails after an approval is written, `tasks/update` answers `-32603`. A second answer is then ignored, because the key already counts as answered, so the task would sit at "Approved; publishing…" until it expired. Step 13's `approve_report` resends the wake-up, but a Tasks client won't call it.

**The fix:** when the `approve` key arrives again for a report that's already approved and still waiting, a current admin's "yes" resends only the wake-up. Nothing new is recorded, and the publish step still re-checks the approver and the starter. Anyone else's repeat does nothing.

**`tasks.test.ts` test 16** records the approval without waking the run. A demoted admin's repeated "yes" does nothing, and a removed admin's is refused at sign-in; after both, the report is still waiting and unpublished. A current admin's repeated "yes" then wakes the run, and it publishes.

**Result:** cross-tenant and `tasks.test.ts` passed **45 of 45**, with no failed attempts and no leak.

## Prompt 5: the TaskStatus widget

- **`widgets/task-status/`** is a React screen in step 9's style. It shows where a report stands and then the finished report:
  - the headline;
  - the steps as they apply: "Size confirmed" only for a period over 12 months, then Built, Approved and Published;
  - revenue and orders, revenue by month as bars, and the top products and customers.
- **It's opened by `get_report_status` and `generate_sales_report`** (both its plain result and, in a Tasks client, the completed task's result). All three carry the same fields.
- **It's kept as small as possible:**
  - display only, with data only from the tool result: it calls no tool back, fetches nothing and keeps no state;
  - to see newer progress, the user asks again, and the new result redraws it;
  - names and reasons are React text.
- **The build's checks pass:** no `innerHTML` (or any other way to inject HTML) in the source, nothing loaded from another origin, and **450.6 KB**, under the 512 KB budget.

## The full test runs before deploying

### Full suite (finished 00:35 local time on 2026-12-13, 67 minutes): 321 passed, 0 skipped, 3 failed

Every file passed except `tenancy/cross-tenant.test.ts` (27 passed, 3 failed). In the other 29 files nothing was skipped, so every live test really ran on the `step-14-dev` branches. My first full run of this code went past 5 hours: its log was buffered, so I couldn't see its progress, and it had already gone red, so I stopped it.

### Cross-tenant on its own, after the fixes (one worker each)

| Run | Passed | Failed | Notes |
| --- | --- | --- | --- |
| 1 (before the block 11 test 1 fix) | 28 | 2 | Block 9's foreign-envelope test timed out 3 of 3. Block 11 test 1 timed out, then its retries couldn't start a new run (`Cannot read properties of undefined (reading 'waitForStepResult')`). That second failure was a fault in my test, now fixed (see below) |
| 2 | 30 | 0 | No failed attempts, no `neon_connect_failed`, no leak |
| 3 | 0 run | 1 (the setup hook) | `Hook timed out in 120000ms` in the `beforeAll` that creates the two companies, so all 30 tests were skipped. Setup hooks get no retries |
| 4 | 29 | 1 | "A's draft is A's own object…" timed out 3 of 3 (`Test timed out in 15000ms.`). Two others timed out once each, then passed |

**The block 11 test 1 fix (approved):** the test now closes any report a failed attempt left open, in both companies, and keeps the Workflow watcher open for the whole test, as test 2 already does. No assertion changed.

### Every failure, by kind

| Run | Timeouts | Connection errors (`-32001` / "Could not reach") | Assertion mismatches |
| --- | --- | --- | --- |
| Full suite | 9 | 6 | 1 (below) |
| Cross-tenant alone, run 1 | 4 | 0 | 0 (plus 2 retries hitting the test fault, now fixed) |
| Cross-tenant alone, run 2 | 0 | 0 | 0 |
| Cross-tenant alone, run 3 | 1 (the setup hook) | 0 | 0 |
| Cross-tenant alone, run 4 | 5 | 0 | 0 |
| `data-matrix` alone | 0 | 1 | 0 (9 of 9 passed) |

**No cross-tenant assertion failed in any run, and no leak line appeared in any log.**

**The one assertion mismatch:** in the full suite, `data-matrix.test.ts` "B, through every read tool: its one order, none of A's", attempt 2, right after attempt 1 timed out:

```
expected { orders: [], page: { …(4) }, …(2) } to match object { page: { total_matching: 1 }, …(1) }
```

- **It failed closed:** B saw none of its own orders instead of its one. The checks in the same test that B sees nothing of A's (lines 207–210) passed.
- **It didn't repeat:** attempt 3 passed, and `data-matrix` run on its own passed 9 of 9.
- **The cause isn't proven.** One possibility is that the timed-out attempt left B briefly routed to the wrong database or served a stale cached answer. I haven't shown that. I treated it as non-blocking, with Khubaib's agreement, because it failed closed and didn't repeat.

### The connection timeouts

- **What the server logged:** `neon_connect_failed`, "Connection terminated unexpectedly", after 12 s (the local connect limit in `src/db.ts`). For example:
  `"event":"neon_connect_failed","orgId":"DutYOjsu…","attempt":2,"ms":12020,"timeoutMs":12000,"message":"Connection terminated unexpectedly"`
- **Which path:** in cross-tenant run 1, all 5 were company B: the dedicated tier, learn-mcp-enterprise `step-14-dev` (`ep-steep-unit`), through `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE` as `stockroom_app`. In the full suite, the shared-tier company had them too.
- **From Node, every connection worked (read-only, `select 1`):**

| Path | Connections | Failed | Connect time (min / median / max) |
| --- | --- | --- | --- |
| B, local Hyperdrive string | 20 in a row | 0 | 668 / 810 / 1,461 ms |
| B, owner string | 20 in a row | 0 | 685 / 718 / 1,394 ms |
| A, local Hyperdrive string | 20 in a row | 0 | 725 / 916 / 1,691 ms |
| A, owner string | 20 in a row | 0 | 674 / 737 / 1,708 ms |
| B, local Hyperdrive string | 3 rounds of 10 at once | 0 | 885–1,400 ms |

  110 connections, none failed, none close to 12 s.
- **No connection leak:** open connections on both dev branches were 12–13 during the full suite, and 1 (my own counting session) before and after each rerun.
- **Suspected, not proven:** the timeouts come from local Hyperdrive in the Workers test runtime (workerd), not from step 14's code or from Neon. I haven't found why.

### Leftover test-company rows on the dev branches (counted read-only, not deleted)

- **Shared `step-14-dev` (`ep-shy-math`):** 5 companies with 1,790 rows that can only come from test runs, because this branch started empty in step 13: `c87atmg3` (692), `NRmcihqL` (541), `dBmlaoNf` (541), `vEwLfsit` (11) and `whDYkZjN` (5).
- **Enterprise `step-14-dev` (`ep-steep-unit`):** `DuhZra9O` (17 rows: 3 orders, 3 reports, an import) looks like a leftover cross-tenant B. The other companies there probably came from earlier steps through the branch copies, but I can't say which are leftovers for certain.
- **Why they're there:** I stopped the stuck full run, so its clean-up hooks never ran, and rerun 3's setup hook timed out. Each test makes new companies, so these rows can't change another test's result.
- **Not deleted:** both dev branches will be deleted after the commit.

### Deploy dry run (`cf deploy --dry-run`, nothing uploaded)

| Step | Total upload | Gzipped |
| --- | --- | --- |
| 13 (Wrangler's bundler) | 6,963 KiB | 1,386 KiB |
| 14 (`cf` with the Vite plugin) | 5,488 KiB | 1,365 KiB |

Step 14 is 1,475 KiB smaller before compression and 21 KiB smaller gzipped, even with the Tasks code and the new widget, because Vite bundles differently. The bindings it lists are step 14's own: `SALES_REPORT` (the Workflow), `SETTINGS`, `ORDER_IMPORTS`, `DB` (`learn-mcp-step-14-auth`), both step-14 Hyperdrive configs, `AI`, `BETTER_AUTH_URL` and `EMBEDDINGS`. `UserState` isn't listed because it's reached through `ctx.exports`, not a binding. Step 13 was refused once for going over the startup limits, which a dry run can't check, so the first real deploy is the test.

## Deploy (2026-12-13, local time)

- **Account:** `cf auth whoami` showed only `b27bd3a5b4938633a03e8928a0c6a13d`.
- **The secret:** `BETTER_AUTH_SECRET` is the only secret the Worker needs. `cf workers secrets update` only works on a Worker that already exists, and `src/auth.ts` stops the Worker starting without a strong secret, so the first deploy carried it with `--secrets-file`. Khubaib made a random 43-character value in a git-ignored `.dev.vars.deploy` in their own terminal. I deployed with it without opening or printing it, and deleted the file straight after.
- **Result:** deployed on the first try, version `a24797bc-62c0-4141-91d3-ae43f8d14be6`, with a **Worker startup time of 133 ms**, so no startup-limit refusal this time. `UserState` was created as a SQLite Durable Object. The triggers are the producer and consumer for `learn-mcp-step-14-order-imports`, the consumer for its DLQ, and the Workflow `learn-mcp-step-14-sales-report`.
- **Checks:**
  - `POST /mcp` without a token gives **401**, with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
  - The protected-resource metadata and the authorization server metadata (`/.well-known/oauth-authorization-server/api/auth`) both give 200.

## The two companies on the deployed step 14

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `pnZRF0mbly4YjWtbTFzeSDJ1QVXthoLK` | `VvKkj6dIFtwc4i5QnPJBsmCQd0AfNcbw` |
| Name | "Khubaib's company" | "khubiii's company" |
| Owner (admin) | owner-a@example.com | owner-b@example.com |
| Client | Claude (web) | ChatGPT |
| Tier | shared (learn-mcp-2 `step-14`, `ep-twilight-rice`) | dedicated (learn-mcp-enterprise `step-14`, `ep-withered-poetry`) |
| Policies | standard | premium |

**Memberships** (deployed D1, read-only, `cf d1 query`): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is the admin of their own company only. The `whoami` widget doesn't show org IDs, so I looked them up by email.

**Loading order:**
1. **A, on the shared `step-14` branch:** 355 staging rows, 5 categories, 13 customers, 14 products, 141 orders and 368 order items. Then 3 standard documents, 16 passages and 14 searchable products.
2. **B, on the enterprise `step-14` branch:** the same sales data. Then 3 premium documents, 14 passages and 14 searchable products.
3. **B's tier, after its data:** dedicated, on `HYPERDRIVE_ENTERPRISE`, with the reason "Enterprise test company, its own database (step 14)". I ran `set-tier.ts` with `node` directly, because `npm.cmd` broke the quoted reason in step 13. A has no catalog row, so it stays shared.

**Row check** (read-only, the 13 tables with `org_id` in `public`, plus A's 355 staging rows):

| Branch | Company A | Company B |
| --- | --- | --- |
| Shared `step-14` | 560 rows (+355 staging) | 1 row: its `tenants` catalog row, which belongs in the shared catalog |
| Enterprise `step-14` | 0 rows | 558 rows |

The branches also hold the demo company and earlier steps' companies, which came with the branch copies (1 more on shared, 7 more on enterprise). Their org IDs don't exist in step 14's sign-in database, so no step 14 user can reach them.

## Live tests in Claude and ChatGPT (version `a24797bc`)

| | Claude web (A, shared) | ChatGPT (B, dedicated) |
| --- | --- | --- |
| Started with | `generate_sales_report` (2026-01 to 2026-06) | `start_sales_report` (2026), the step 13 fallback |
| What came back | the plain result with a `report_id`, not a task | the plain result with a `report_id` |
| Then | `get_report_status` → awaiting approval → `approve_report` → published | `get_report_status` → awaiting approval → `approve_report` → published |
| Published totals | 70 orders, Rs 1,647,885 | 129 orders, Rs 3,241,035 |

The two totals differ because A asked for January to June and B for the whole of 2026, from the same seeded demo sales. Each company's report was built in its own database.

### Did Claude web ask for Tasks? No, as far as the server can tell

- **The logs don't record the capability itself.** Each `tool_call` line has only the tool, the company, the tier, the outcome and the time. I read the deployed Worker's logs from Cloudflare's observability store, read-only, and recorded names only.
- **What the logs show:** for Company A, `generate_sales_report` at 20:59:54 UTC, then `get_report_status` at 21:00:12, `approve_report` at 21:04:58, and two more `get_report_status` calls. There are **no `task_call` lines at all**, so no `tasks/get`, `tasks/update` or `tasks/cancel` came in.
- **What that means:** the server returns a task only when the request declares `io.modelcontextprotocol/tasks` (`clientDeclaresTasks`, `src/server.ts` line 1759). Claude got the plain result and carried on with the fallback tools, so **Claude web didn't declare the Tasks extension on that call.** That conclusion comes from the code path plus the missing `task_call` lines, not from a logged capability field.
- **This corrects my plan.** Before building, I said Claude web supports Tasks, going by the extensions client matrix. Live, it didn't use it. The Tasks path (task handle, `input_required` approval form, `tasks/update`, `tasks/cancel`) is proven by `test/tasks.test.ts` and cross-tenant block 11, not by a live client yet. The fallback worked in both clients, which is what it's for.

### Screenshots

- `claude.png` and `chatgpt.png` in the step folder.
- `screenshots/`:
  - Claude (A): `claude-1-whoami.png`, `claude-2-generate.png`, `claude-3-status.png`, `claude-4-awaiting-approval.png`, `claude-5-approve.png`, `claude-6-approved-waiting.png`, `claude-7-published.png`
  - ChatGPT (B): `chatgpt-1-whoami.png`, `chatgpt-2-status.png`, `chatgpt-3-overview.png`, `chatgpt-4-monthly.png`, `chatgpt-5-top.png`, `chatgpt-6-awaiting-approval.png`, `chatgpt-7-approved-published.png`, `chatgpt-8-published-status.png`

## Reflection

**What I learned.** A long job should not run inside one tool call. In this step the tool starts a Workflow and returns at once, and the client checks on it later, either as an MCP Task (task handle, tasks/get, input_required, tasks/update, tasks/cancel) or with the step 13 status tools. I learned that the server must decide per request from what the client actually declares, not from a support table: live, Claude web did not declare the Tasks extension, so it got the fallback and the report still finished in both clients. I also learned that a task ID is never enough on its own: every task request checks the company from the verified token, and another company's ID gets exactly the same "Task not found" as a random one.

**What was hard and how I got past it.** Three things. First, the bootcamp moved from Wrangler to the cf CLI in the middle of my step, and cf needed a newer Node; I upgraded Node, ran cf migrate, and checked every binding by hand against wrangler.jsonc, because the preview had none. Second, migration 0016 made the period columns required and broke the step 13 fallback tool; a test caught it before deploy. Third, the full test suite had timeouts against the database. I learned to separate a timeout (the test never reached its check) from an assertion failure (the code gave a wrong answer), checked 110 connections from Node and confirmed no connection leak, and wrote down honestly what is proven and what is not.

**What I will learn next on my own.** How to make local database tests less flaky, so a slow connection can't fail a run, and how to test the Tasks path live in a client that declares it, such as Claude Code. Then step 15 and evals, so I can show quality with numbers.
