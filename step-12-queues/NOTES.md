# Step 12 notes: Background Work with Queues

**Live server:** https://learn-mcp-step-12.khubaibmuhammad464.workers.dev/mcp (version d50f2beb, deployed 2026-12-11, on the second Cloudflare account)

**Defence video:** not needed, step 12 is not a milestone (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup (prompt 1: copying step 11)

**Copied from step 11 (133 files):** `src/`, `test/`, `scripts/`, `widgets/` (source only), `db/`, `migrations/`, `policies/`, `skills/`, `evals/`, the config files and `.dev.vars.example`.

**Not copied:** `README.md` (step 12 has its own), `NOTES.md`, `claude.png`, `chatgpt.png`, `screenshots/`, `.dev.vars`, `.dev.vars.step-11`, `.dev.vars.ai`, `node_modules/`, `.wrangler/`, `widgets/dist/` and `src/*.generated.ts`.

**Renamed from step 11 to step 12** (90 replacements in 30 files):
- the Worker and server name `learn-mcp-step-12`, `package.json` and the lockfile;
- the `:step-12` npm scripts, which read `.dev.vars.step-12`;
- `step-12-dev` in tests and comments;
- `BETTER_AUTH_URL`, the skills' `server:` field, and the burst script's default URL;
- the graded-branch lines in `.dev.vars.example`.

Comments that say a feature came "(step 11)" are kept, because they record history.

`compatibility_date` is **2026-12-11**, the copy date in UTC.

**Account.** Still the second Cloudflare account, `b27bd3a5b4938633a03e8928a0c6a13d` (`account_id` in `wrangler.jsonc`; checked with `wrangler whoami` before creating anything).

**New resources** (none shared with step 11):

| Resource | Name | ID |
| --- | --- | --- |
| D1 (sign-in data) | `learn-mcp-step-12-auth` | `e544e73c-13eb-4daa-888f-c90c43bb428f` |
| KV (settings cache) | `learn-mcp-step-12-settings` | `4c3a63145422474bbfd78ad9a0e71236` |
| Hyperdrive, shared tier (caching off) | `learn-mcp-step-12` | `667097c6eb6c40c4bc9796355cc99f85` |
| Hyperdrive, enterprise tier (caching off) | `learn-mcp-step-12-enterprise` | `8ecb7d2986714a1986ca2591e7530625` |

- **The first `d1 create` failed** with `ERROR fetch failed`, a network error. `d1 list` showed nothing had been made, so I retried once and it worked.
- **D1 migration:** `0001_better_auth.sql` is applied both locally and remotely.
- **Durable Object:** `learn-mcp-step-12` gets its own `UserState` namespace on its first deploy.
- **The account now uses** 2 of 10 D1 databases, 4 of 10 Hyperdrive configs and 2 KV namespaces.

**Neon branches** (I created them in the Neon console, auto-delete set to Never):

| Project | Branch | From | Endpoint |
| --- | --- | --- | --- |
| learn-mcp | `step-12` (graded) | `step-11` | `ep-billowing-wave-biudrk0n` |
| learn-mcp | `step-12-dev` (tests) | `step-12` | `ep-silent-brook-biiqef1w` |
| learn-mcp-enterprise | `step-12` (graded) | `step-11` | `ep-divine-frost-bil51crr` |
| learn-mcp-enterprise | `step-12-dev` (tests) | `step-12` | `ep-soft-union-biwvl66u` |

To make room, I deleted `step-11-dev` in both projects and the old dev branches in learn-mcp-enterprise. No deployed server uses a dev branch. Both projects are now within the free plan's 10 branches. Step 13 will need room again: delete `step-12-dev` once step 12 is graded.

**The pooled-string mix-up.**
- **The endpoint list in my message was a copy-paste slip.** It named `ep-soft-union` for three branches and didn't name `ep-silent-brook` or `ep-billowing-wave`. The table above is the mapping I then checked in the Neon console.
- **All four strings I pasted were the pooled ones.** Every host ended in `-pooler`. The migration and password scripts refuse pooled strings: Neon's pooler can't run migrations or role changes safely, and Hyperdrive does its own pooling, so its origin must be direct.
- **Read-only check first.** Claude opened each string with a read-only connection and printed no passwords:
  - all four reach different branches (different Neon timelines);
  - the shared lines hold Company A's 142 orders and none of B's, and the enterprise lines hold B's 142 and none of A's.
  - So shared and enterprise were in the right places. Only graded versus dev can't be told apart from the data, because they're identical copies. That's why I confirmed the mapping in the console.
- **The fix:** Claude removed `-pooler` from the four hosts, which turns each into its direct string. The user and password are the same for both. No string was shown.

**Connector passwords.** `stockroom_app` has a new random password on all four branches, so step 11's branches and its deployed Hyperdrive configs are untouched. The scripts wrote each string straight into the git-ignored files, never shown:

| File | Key | Branch |
| --- | --- | --- |
| `.dev.vars` | `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | learn-mcp `step-12-dev` |
| `.dev.vars` | `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE` | enterprise `step-12-dev` |
| `.dev.vars.step-12` | `CONNECTOR_DATABASE_URL` (Hyperdrive origin) | learn-mcp `step-12` |
| `.dev.vars.step-12` | `ENTERPRISE_CONNECTOR_DATABASE_URL` (Hyperdrive origin) | enterprise `step-12` |

**Other env files.** `.dev.vars` has a new `BETTER_AUTH_SECRET` (never shown). I copied `.dev.vars.ai` from step 11 by hand, for the embed scripts.

**Checks after setup:**
- `npm install`, `wrangler types`, the widget and skill build, and both typechecks (`tsc` and `tsc -p widgets`) pass.
- `user-state.test.ts` passes 12/12. Its three "uncaught exception" lines are the owner-guard refusals the tests cause on purpose.
- The live database tests haven't run on `step-12-dev` yet.

## Prompt 2: Queues in plain words, and the plan

From the Cloudflare Queues docs (overview, how Queues works, batching and retries, dead-letter queues, delivery guarantees, limits, pricing, configuration):

- **Producer:** code that puts messages on a queue (`send()` or `sendBatch()`); a failed send throws.
- **Consumer:** the Worker's `queue(batch)` handler, which Cloudflare calls later with saved messages.
- **Batching:** messages arrive together when either `max_batch_size` (default 10, at most 100) or `max_batch_timeout` (default 5 s, at most 60 s) is reached.
- **At-least-once delivery:** every message arrives, but now and then twice, and in no fixed order, so every write must be safe to repeat.
- **Retries:** each message is `ack()`ed (done) or `retry()`ed (later). If the handler throws, every message not yet acked comes back. `max_retries` defaults to 3 (at most 100).
- **Dead-letter queue:** where a message goes after its last retry. With no consumer it keeps messages for 4 days, then deletes them, so it needs its own consumer.
- **Free plan:** Queues are included, with 10,000 operations a day. A message costs 3 (write, read, delete), plus one read per retry. Messages are kept for 24 hours, not 4 days.

**Decisions (approved):**
- **Admins only** may import. A bulk write is a bigger action than one order, and it makes the demotion test real.
- **One CSV row is one single-line order**, so "import ID + row number" is a true one-to-one key.

## Prompts 3 to 6: the queues, the import and its status

**Queues** (account `b27bd3a5…`, checked with whoami first):

```powershell
npx.cmd wrangler queues create learn-mcp-step-12-order-imports
npx.cmd wrangler queues create learn-mcp-step-12-order-imports-dlq
```

| Queue | ID |
| --- | --- |
| `learn-mcp-step-12-order-imports` | `97c6df4f46af430a877f891d3524cd25` |
| `learn-mcp-step-12-order-imports-dlq` | `534368ed4f73431ca3fb08bc8311ba5a` |

**Bindings** (`wrangler.jsonc`, explained in comments there): `ORDER_IMPORTS` is the producer, and this same Worker consumes both queues.

| Setting | Order imports | DLQ | Why |
| --- | --- | --- | --- |
| `max_batch_size` | 5 (250 rows) | 10 | fewer trips to Neon per call |
| `max_batch_timeout` | 5 s | 5 s | a small import doesn't wait for a full batch |
| `max_retries` | 3 | 1 | retries are only for passing problems |
| `retry_delay` | 30 s | (default) | time for a sleeping Neon to wake |
| `dead_letter_queue` | the DLQ | none | out-of-retries messages are kept, then marked failed |
| `max_concurrency` | 2 | 1 | a big import can't flood Neon |

**Migration 0014** (`imports`, `import_rows`):
- Both tables have forced row-level security with one `tenant_isolation` policy, like every company table.
- The connector may select, insert and update them, never delete.
- `import_rows` is keyed by (company, import, row), so a repeated message updates a row's result instead of adding one.
- **Applied:** first to both dev branches (`ep-silent-brook`, `ep-soft-union`). Then, after the connector-role test passed, to both graded branches (`ep-billowing-wave`, `ep-divine-frost`).

**The tools:**
- **`bulk_import_orders { csv }`** (admins only; a write tool, so rate-limited):
  - It checks the header `order_date,customer_id,product_id,quantity` and the limits up front: 500 rows, 64,000 characters, 200 characters a row, no blank rows.
  - In ONE transaction it records the import and sends the rows with `sendBatch`, in batches of 50 with the tenant envelope from the token. If the send fails, nothing is recorded.
  - It answers at once with the `import_id`.
  - Annotations: not read-only, not destructive, not idempotent (each call is a new import), closed world.
- **`get_import_status { import_id? }`** (read-only):
  - It reports rows done, failed and waiting, failures grouped by reason, and at most 10 failed rows.
  - It shows only imports the caller started, in their company. Someone else's import gets the same "not found" as an ID nobody has.

**The consumer** (`src/imports.ts`, called from `queue()` in `src/index.ts`), for each message:
1. **Authority now:** `reloadTenant(envelope)` re-reads the membership, role and tier. If the importer was removed, or is no longer an admin, the import is marked `refused` with the reason, and nothing more is written.
2. **The import must be this company's and this person's** (row-level security plus `created_by`). It's read `FOR UPDATE`, so messages of one import take turns.
3. **Each row runs in a savepoint:**
   - the order is created with `createOrder` and the key `imp_<import>_r<row>`, so a repeat returns the same order;
   - a row that already has a result is skipped;
   - a bad value or unknown ID makes the row `failed` with a reason, while the other rows go on.
4. **Retry or not:** any other error (Neon unreachable, a timeout) rolls back the message and retries it in 30 s. Each message is acked or retried on its own.
5. **The DLQ consumer** re-checks the envelope too, then marks rows with no result `failed` ("Gave up after several tries…"), so the import finishes.

**Tests** (`test/imports.test.ts`):
- **Offline (also in CI):** the CSV limits; the row checks; the order key's format; and that `queue()` acks a message that isn't ours without writing.
- **Live on `step-12-dev`:**
  - end to end through `/mcp`;
  - a member refused;
  - the same message twice, even after its row results were lost, gives no second order;
  - the dead-letter path;
  - **authority at run time:** the importer is removed after batch 1, and batches 2 and 3 are refused with nothing written. The same again after a demotion from admin to member;
  - `get_import_status` hides someone else's import.

**Results:**
- **`imports.test.ts`: 10/10.** Test 7 (the dead-letter path) failed its first attempt with `Test timed out in 120000ms.` and passed on retry.
  - **Speed:** from this machine the consumer writes about 1.6 s per row (the 5-row batch took 8.2 s), because each row makes about 12 round trips to Neon in Singapore. Test 7 writes 50 rows. The deployed Worker's speed is not measured yet.
- **`tenant.test.ts` and `rate-limit.test.ts`: 20/20**, no retries, no leak. `bulk_import_orders` is in `WRITE_TOOLS`, and the tenant test's tool list includes both new tools.
- **`connector-role.test.ts`:**
  - **First run: 7/8.** It failed with `AssertionError: expected [ 'public.categories', …(12) ] to deeply equal [ 'public.categories', …(10) ]`, because its list of tables the connector may use didn't have the two new ones.
  - **The fix (approved, tests only):** both tables were added to the select, insert and update lists. Delete stays `policy_passages` only. Its count of tables with forced row-level security went from 15 to 17.
  - **Rerun: 8/8.**

**Cross-tenant block 9 (approved), "bulk imports through the queue":**
1. A's import naming B's customer or product gets the same "not found" as an ID nobody has, and B's orders don't change.
2. A message whose envelope names the other company is refused, and nothing is written in either database.
3. A can't read B's import, and a message for B's import with A's own envelope finds nothing and writes nothing.

**Result: 25/25** (cross-tenant with block 9), no retries, no leak.

`test/tenancy/fixtures.ts` `cleanUp()` now also deletes each company's `import_rows` and `imports` in both databases.

## Prompt 7: the full suite (not deployed)

**Full suite: 266/267 tests, 27/28 files, 37 minutes.** No leak anywhere in the log, and no `neon_connect_failed` line.

**Failed on all three attempts:** cross-tenant, "2. guessed IDs, keys and cursors > B's idempotency key, sent by A, makes A's own order and never returns B's":
1. `Test timed out in 15000ms.` No `create_order` log line was written for this attempt.
2. `Test timed out in 15000ms.` Its `create_order` call did finish, `ok`, after 6,971 ms, but the test still went past 15 s.
3. `expected { order: { …(10) }, replayed: true } to match object { replayed: false, order: { …(2) } }`: attempt 2 had already created A's order with that key, so this one was a replay.

This test passed when cross-tenant ran on its own just before (25/25). Step 12 doesn't change `create_order`. Not deployed.

**Two cross-tenant test changes (approved, tests only, still strict):**
1. **Block 2, "B's idempotency key, sent by A…", is now retry-safe.** On every attempt B first makes a new order of its own with a FRESH key, and A sends that same key. The checks stay the same: `replayed: false`, A's own order (its next order number, read just before the call, instead of a fixed `SO-0142`), nothing of B's in the answer, and B's order count unchanged. Timeout 30 s.
2. **Block 5, "as A, writes aimed at B's rows change nothing…", compares B's order count with B's count at the start of that test**, instead of a fixed 2. The first rerun after change 1 failed it on all three attempts with `expected 3 to be 2 // Object.is equality`, because block 2 now adds an order of B's own.

**Cross-tenant on its own after both changes: 25/25**, no retries, no leak. With the rest of the full suite already green on this code, every live file has passed.

## CI (`.github/workflows/step-12-checks.yml`)

Step 11's workflow, for `step-12-queues`. Its last step runs `test/user-state.test.ts test/imports.test.ts`: the import tests' offline part (CSV limits, row checks, the order key, `queue()` acking a message that isn't ours) runs in CI, and the live part skips without `.dev.vars`.

**Checked first in a clean copy with no env files:** `npm ci`, the build, both typechecks, the retrieval set (baseline passed) and the tests. 15 passed and 7 live tests skipped. The copy is deleted.

## Prompt 7: the deploy

- **Account:** `wrangler whoami` showed only `b27bd3a5b4938633a03e8928a0c6a13d`.
- **Version:** `d50f2beb-a511-43e8-bfc0-81cb96af6f14`.
- **Queues:** the deploy lists the Worker as **producer** for `learn-mcp-step-12-order-imports` and **consumer** for it and for `learn-mcp-step-12-order-imports-dlq`.
- **The secret:** a new random 32-byte `BETTER_AUTH_SECRET`, passed with `--secrets-file` from a temporary file that was then deleted. It was never printed, and `wrangler secret list` shows it as `secret_text`.
- **Durable Object:** "exports reconciliation: Created: UserState", a namespace of step 12's own.
- **The 401 check:** `POST /mcp` without a token returns **401**, with `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`, and that document returns 200.
- **Companies:** the new sign-in database (`learn-mcp-step-12-auth`) starts empty, so Company A (Claude) and Company B (ChatGPT) get new org IDs when they first sign in.

## Companies on the deployed server

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `q8Jqqy51WPoYi3zm84py7KyluOH3HLyf` ("khubaib's company") | `Vvpah7OLg5xI8MoP91TkO2cho3LikkDi` ("khubiii's company") |
| Sign-in | owner-a@example.com | owner-b@example.com |
| Client | Claude | ChatGPT |
| Tier | shared (no catalog row) | **dedicated**, catalog row → `HYPERDRIVE_ENTERPRISE` |
| Database | shared `step-12` (ep-billowing-wave) | enterprise `step-12` (ep-divine-frost) |
| Policies | `standard` (16 passages) | `premium` (14 passages) |

**Membership check** (deployed D1 `learn-mcp-step-12-auth`, read-only): 2 users, 2 companies, 2 memberships, 0 invitations. Each user is the admin of their own company only.

**Order of loading:**
1. A: `db:seed:step-12 -- --org <A>` and `embed:step-12 -- --org <A> --policies standard`, on the shared `step-12` branch.
   - The embed first stopped with "WORKERS_AI_API_TOKEN or WORKERS_AI_ACCOUNT_ID is missing from .dev.vars.ai", because `.dev.vars.ai` wasn't in the step-12 folder.
   - Claude copied step 11's (git-ignored, never shown), and the embed then worked.
2. B: `db:seed:enterprise:step-12` and `embed:enterprise:step-12 --policies premium`, on the enterprise `step-12` branch.
3. Only then, B's catalog row: `set-tier --tier dedicated --binding HYPERDRIVE_ENTERPRISE`, with the reason "Enterprise test company, its own database (step 12)". `--show`: B is dedicated, and A has no row, so it's on the shared tier.

**Which company's rows are where** (read-only transaction, as the owner, over all 17 tables with `org_id`):
- **Shared `step-12`:** A has 915 rows: 5 categories, 13 customers, 14 products, 141 orders, 368 order items, 3 policy documents, 16 passages and 355 staging rows. B has only its one `tenants` catalog row, which belongs in the shared catalog.
- **Enterprise `step-12`:** B has 913 rows (the same tables, with 14 passages), and A has none.
- **No imports yet** for either company.

## Live tests in Claude and ChatGPT (version d50f2beb)

Company A in Claude, Company B in ChatGPT, with the 12-row sample CSV (6 good rows, 6 deliberately bad ones). Screenshots: `claude.png` and `chatgpt.png` in the step folder, and the step-by-step ones in `screenshots/` (`claude-1` to `claude-11`, `chatgpt-1` to `chatgpt-8`).

**Claude (Company A):**
- **The model filtered the CSV itself.** It held back 4 bad rows (the future date, quantity 0, 30 February, the missing quantity) and sent only 8.
- **The server checked what it got:** 6 rows imported, and 2 failed with their reasons: P099 ("No product P099 in your company.") and C099 ("No customer C099 in your company.").
- **Asked to send the 5 held-back rows unfiltered** (the 4 bad ones and 1 good one), the server rejected all 4 bad rows with their own reasons and imported the good one.
- **So:** the model's filtering is a convenience, not a control. The server's checks are what count, and they work whether or not the model filters first.

**ChatGPT (Company B):**
- It sent all 12 rows. `get_import_status` went from `queued` (12 pending) to `done`, with **6 imported and 6 failed**, each with its reason.
- B now has **147 orders** (141 + 6).
- **ChatGPT's narration miscounted** which rows imported (it called the result "inconsistent"), but the server's counts were right. As in step 11, the model's summary can be wrong where the tool's structured result isn't, so the screenshots show the tool output itself.

**What this shows:**
- **Background work:** `bulk_import_orders` answered at once, and the queue consumer wrote the rows afterwards. The status moved from `queued` to `done`.
- **Failed rows** are reported per row, with reasons the model can repeat and the user can fix.
- **Tenant isolation:** each company's import wrote only into its own database (A on shared, B on dedicated). The authority-at-run-time tests (removal and demotion mid-import) and cross-tenant block 9 cover what a chat test can't.

## Reflection

I learned how Queues move slow work out of a tool call: the tool records the import and answers at once, and the consumer writes each batch later, re-checking the tenant envelope and the user's role before every batch so a removed user's remaining batches are refused, with import ID plus row number keeping retries from making duplicates. The hard part was tests that weren't safe to retry, where a slow first attempt had already written the order; I fixed them to read counts and keys fresh on each attempt instead of loosening them. Next I want to learn Cloudflare Workflows for long jobs with ordered steps in step 13.
