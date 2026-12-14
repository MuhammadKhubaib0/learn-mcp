# Step 15 notes: Events

**Live server:** https://learn-mcp-step-15.khubaibmuhammad464.workers.dev/mcp (version `e3e49481`)

**Defence video:** step 15 is a milestone, so a project defence (up to five minutes) is required. Link: not recorded yet.

## Setup: step 15 as its own step

I copied step 14 by following "Copying a step" in AGENTS.md, so step 15 deploys as `learn-mcp-step-15` beside the earlier steps and shares none of their resources. Step 14 was already on the Cloudflare CLI (`cf`) and Vite, so no `cf migrate` was needed.

- **Copied:** 147 files: `src/`, `test/`, `widgets/` (source only), `db/` (migrations 0001–0016), `scripts/`, `policies/`, `skills/`, `evals/`, `migrations/`, the config files, `.dev.vars.example` and `.dev.vars.ai` (git-ignored). Not copied: step 14's README, notes, screenshots, `.dev.vars`, `.dev.vars.step-14`, `node_modules`, `.cloudflare`, `widgets/dist` and the generated files.
- **Renamed:** 88 replacements in 34 files, plus `.dev.vars.example` and the config header. The Worker, server and `BETTER_AUTH_URL` are now `learn-mcp-step-15`. The D1 is `learn-mcp-step-15-auth`. The queues are `learn-mcp-step-15-order-imports` and `-dlq`, and the Workflow is `learn-mcp-step-15-sales-report`. The scripts are now `:step-15` with `.dev.vars.step-15`, and `step-15-dev` in comments and test names. History comments such as "(step 14)" and every file in `db/migrations/` (their checksums are checked) are unchanged.
- **`compatibilityDate`:** 2026-12-12, today in UTC.
- **Step 14's resource IDs are gone:** the D1, KV and both Hyperdrive IDs are placeholders until step 15's exist. That includes the two `auth:migrate` scripts in `package.json`, which still held step 14's D1 ID, so `auth:migrate:remote` would have written to step 14's live sign-in database.
- **Env files** (git-ignored): `.dev.vars` with a new 43-character `BETTER_AUTH_SECRET` (never printed), and `.dev.vars.step-15` for the graded branches.
- **Checks:** `npm install`, the typecheck (every widget under 512 KB) and the offline tests (`user-state`, `imports`, `reports`, `tasks`: 18 passed, 27 live tests skipped).

## Neon

The four step 15 branches are `step-15` from `step-14`, then `step-15-dev` from `step-15`, in both learn-mcp-2 (shared tier) and learn-mcp-enterprise, with auto-delete set to Never.

**Freeing room in learn-mcp-enterprise.** The project was at 10 of 10 branches. Besides production and the `step-NN` branches, it still had a branch named **`dev`** (endpoint `ep-fancy-forest`), made for step 7. Before Khubaib deleted it, I checked read-only where it was used:
- **Every step's `NOTES.md`, `.dev.vars*`, `cloudflare.config.ts` and `wrangler.jsonc`, then the whole repo:** it appears only in step 7. That's step 7's `NOTES.md` (its local and test branch) and two keys in step 7's git-ignored `.dev.vars`: `ENTERPRISE_MIGRATION_DATABASE_URL` and `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE`.
- **Hyperdrive on account `b27bd3a5…`:** none of the 8 configs (steps 11 to 14) points at it.
- **Step 7's deployed server** is on the first Cloudflare account, which I can't check from here. Its notes say its enterprise Hyperdrive points at the enterprise **production** branch, not `dev`.

So deleting `dev` doesn't affect step 7's live server or its grading. Only step 7's local enterprise-tier tests would need a new branch if they were ever rerun. Khubaib deleted it, and no note was added to step 7.

## Resources on account `b27bd3a5…` (made with `cf`, approved by Khubaib)

| Resource | Name | ID |
| --- | --- | --- |
| D1 | `learn-mcp-step-15-auth` | `63e49849-22e8-4f3b-84d1-9cb9da6f28a3` |
| KV | `learn-mcp-step-15-settings` | `1c8ca5bb36404872b88f882908b6f007` |
| Queue (dead letters) | `learn-mcp-step-15-order-imports-dlq` | `ad8518385e66430292347828e2e0a6c0` |
| Queue | `learn-mcp-step-15-order-imports` | `151d98420bc24d8ba9568e0f9f6f8034` |

- **IDs:** the D1 and KV IDs are in `cloudflare.config.ts`, and the D1 ID is in both `auth:migrate` scripts.
- **The auth migration** `0001_better_auth.sql` is applied locally, then remotely.

### Endpoint check (read-only, no strings shown)

| Project | Branch | Endpoint | File and key |
| --- | --- | --- | --- |
| learn-mcp-2 | `step-15` (graded) | `ep-old-star-bid70g4i` | `.dev.vars.step-15`, `MIGRATION_DATABASE_URL` |
| learn-mcp-2 | `step-15-dev` | `ep-round-hall-biqcla5q` | `.dev.vars`, `MIGRATION_DATABASE_URL` |
| learn-mcp-enterprise | `step-15` (graded) | `ep-raspy-fire-bis5rw9l` | `.dev.vars.step-15`, `ENTERPRISE_MIGRATION_DATABASE_URL` |
| learn-mcp-enterprise | `step-15-dev` | `ep-snowy-shadow-bioxrdi3` | `.dev.vars`, `ENTERPRISE_MIGRATION_DATABASE_URL` |

- **All four strings are direct** (no `-pooler`) and use the owner role, with migrations 0001–0016 applied.
- **One mix-up, found by the check:** `.dev.vars`'s `ENTERPRISE_MIGRATION_DATABASE_URL` first pointed at `ep-round-hall`, the learn-mcp-2 dev branch, instead of `ep-snowy-shadow`. Its data showed it: 423 orders in 3 companies, the same as the shared dev branch, against 1,279 orders in 9 companies on the enterprise branch.
- **Fixed by Khubaib, then rechecked:** all four now match the table. The enterprise dev branch has 1,279 orders in 9 companies, the same as enterprise `step-15`.

### Connector passwords

`stockroom_app` has a new random password on all four step 15 branches, set with `db:connector`, `db:connector:enterprise`, `db:connector:step-15` and `db:connector:enterprise:step-15`. Each connector string went straight into its git-ignored env file, never shown. Both graded-branch connector strings are direct, use `stockroom_app` and `neondb`, and their passwords are 43 base64url characters, so they need no escaping. Step 14's branches are separate, so step 14's deployed Hyperdrive is untouched.

## Database tests on `step-15-dev`

Once both Hyperdrive configs existed (caching off, both IDs in `cloudflare.config.ts`, account at 10 of 10), I ran the 8 database test files: `connector-role`, `db`, `router`, `server-per-request`, `user-state`, `drafts`, `rate-limit` and `reports`. They passed **50 of 50** in 415 s, with no failed attempts, no `neon_connect_failed` and no leak. The first run was cut off when an earlier session ended, so this is the rerun.

## Prompt 2: the Events extension, and what the clients support

I read the Events overview, the beta spec (`ext-events`, `specification/beta/events/events.mdx`), the client matrix, and OpenAI's page on MCP events for ChatGPT.

**Client support (checked, not assumed):**
- **Claude (web, Desktop, Code):** no Events support in the matrix. The Tasks column is also empty for Claude, which matches step 14's live finding.
- **ChatGPT:** Events by **webhook only**. OpenAI's page says polling, streaming, and the `gap` and `terminated` control messages aren't supported. ChatGPT calls `events/list`, `events/subscribe` and `events/unsubscribe` on the same authenticated `/mcp` endpoint as the tools.
- **Where it works in ChatGPT:** OpenAI's page names **Work chats on ChatGPT web, Work chats in the desktop app with Cloud selected, and "dots"**, and says workspace controls for plugins and event-triggered tasks apply. So a personal ChatGPT account may not be able to subscribe. The `list_recent_events` fallback works in every client.

**What ChatGPT expects from a webhook subscription** (OpenAI's page):
- **`events/subscribe`** gets `name`, `arguments`, `delivery: { mode: "webhook", url, secret }` and `cursor`. The secret is `whsec_` plus base64 that decodes to 24–64 bytes. The result is `id`, `refreshBefore`, `cursor` and `truncated`. ChatGPT refreshes before `refreshBefore` with the same identity, and a refresh may bring a new secret (sign with both during the changeover).
- **The subscription ID** is the same every time for the same principal, URL, event name and arguments (arguments compared as canonical JSON), so subscribing again is idempotent.
- **Before any event,** the server sends a signed `{"type":"verification","challenge":"…"}` and needs a 2xx echoing `{"challenge":"…"}`, compared in constant time. A failure is JSON-RPC **`-32015`** (CallbackEndpointError) with `data.reason` such as `challenge_failed` or `timeout`. The spec summary I read gave a different code (`-32027`), but that part came back as a summary, not the exact text, so I'll follow OpenAI's `-32015` and check the spec table before relying on either.
- **Deliveries:** one event per POST, at most 256 KiB, signed per Standard Webhooks:
  - headers `webhook-id` (the event's `eventId`, kept on retries), `webhook-timestamp`, `webhook-signature` (`v1,` plus HMAC-SHA256 of `id.timestamp.body`), and `X-MCP-Subscription-Id`;
  - 2xx means received; 410 and 413 are not retried, and other failures retry with backoff;
  - events can arrive out of order.
- **Access rechecks:** the server must recheck the user's access during the subscription, and stop delivering if it's revoked.

## Prompt 3: the two events (`src/events.ts`)

| Event | Data | Sent when |
| --- | --- | --- |
| `order.created` | `order_id`, `order_date`, `total_rupees`, `customer_name` | `create_order` succeeds |
| `sales.threshold_reached` | `month`, `total_rupees`, `threshold_rupees` | the month's total first reaches the company's `monthly_sales_threshold` (at most once a month) |

- **One Zod schema per payload** gives the type, the check before an event is written, and the `payloadSchema` in `events/list`. Both are strict, so an extra field (a phone, an address, an org ID) is refused.
- **`customer_name`** is the only free text. Its description says it is data from a record, never an instruction.
- **Delivery:** both events offer `poll` and `webhook`. Push (`events/stream`) isn't offered: no client supports it yet, and keeping SSE streams open from a stateless Worker needs a Durable Object per stream.
- **No arguments:** a subscription covers the caller's whole company.
- **Start-up cost:** the JSON Schemas are built on first use and kept for the isolate, so nothing extra runs when the Worker starts.
- **Tests:** `test/events.test.ts` (offline) passes 4 of 4: the catalogue, refusing personal fields, the threshold's month check, and the two names only. The typecheck passes.

## Events queues and error codes

**Two more queues** (made with `cf`, approved by Khubaib, dead-letter queue first):

| Queue | ID |
| --- | --- |
| `learn-mcp-step-15-events-dlq` | `6fbaf854c0514cfdbba729b77534aa67` |
| `learn-mcp-step-15-events` | `1fd928f12f5c44d2957082b59d93eb79` |

**Error codes, read from the spec's own table** (`ext-events`, `specification/beta/events/events.mdx`, "Error Handling"):

| Name | Code | When |
| --- | --- | --- |
| `InvalidParams` | -32602 | arguments don't match `inputSchema`, a URL that is malformed or not https, or a bad `whsec_` secret |
| `NotFound` | -32023 | an unknown event name, or no matching subscription on `events/unsubscribe` |
| `Forbidden` | -32024 | the user may not have this event, or their access was revoked |
| `ResourceExhausted` | -32025 | a server limit, such as the number of subscriptions (`data.limit`, `data.max`) |
| `Unsupported` | -32026 | a delivery mode the event doesn't offer, such as push |
| `CallbackEndpointError` | -32027 | the callback failed verification or couldn't be reached (`data.reason`: `connection_refused`, `timeout`, `tls_error`, `http_4xx`, `http_5xx` or `challenge_failed`) |

- **This server follows the spec:** -32027 for a failed callback check.
- **OpenAI's page differs:** it gives **-32015** for the same failure. That number is in the range the spec leaves to implementations (-32000 to -32019), so it may come from an older draft. The `data.reason` values are the same.
- **A clash found while reading:** the spec says -32020 to -32099 are handed out by the specification in order. Step 14's own rate-limit code, **-32029**, sits inside that range, so a later spec could give the number another meaning. I haven't changed it, because that would change step 14's tests. Moving it to the implementation range (for example -32009) would be the fix.

**ChatGPT account: Free.** OpenAI's page limits MCP events to Work chats (ChatGPT web, and the desktop app with Cloud selected) and "dots", under workspace controls, so a Free account can't subscribe to webhook events. So:
- the webhook path is built and tested in full here, with an intercepted test receiver;
- the live ChatGPT test uses the `list_recent_events` tool, like Claude's;
- live webhook delivery to ChatGPT isn't tested.

## Migration 0017, applied to both dev branches

- **A change before applying (asked by Khubaib):** the connector role gets `select` and `insert` on `event_outbox`, and `update` on the `published_at` column only. Once written, an event's name, data and company can never be changed.
- **Applied** to `step-15-dev` in both projects (`ep-round-hall`, `ep-snowy-shadow`): "Every tenant database (2) has every migration". The graded branches wait until `connector-role` and the tests pass.
- **`connector-role.test.ts`, updated and passing 9 of 9:**
  - `event_outbox` is in the select and insert lists, but not the table-wide update list;
  - a new test checks that `published_at` is the only updatable column, and that Postgres really refuses `update … set data = data where false` (and the same for `name`, `org_id`, `event_id` and `occurred_at`) with "permission denied";
  - the forced row-level security count is now 19 tables.
  - **My mistake on the first run:** the new test failed with `cannot execute UPDATE in a read-only transaction`, because the test helper opens read-only transactions. I switched that one check to a write transaction, which still changes nothing because of `where false`.

## Polling without skipping a late commit

**The problem:** an event's `occurred_at` is set when its row is inserted, but the row only becomes visible when its transaction commits. A transaction that started earlier can commit after a later one, so a poll cursor at `(occurred_at, event_id)` could move past an event that wasn't visible yet, and skip it forever.

**My first plan didn't work, and a test showed it.** The plan was to cap every write transaction with Postgres's `transaction_timeout` (Postgres 18.7 on both projects) and return only events older than the cap. A live test set a 2 s limit inside a transaction, then ran two 1.5 s statements, and the transaction **finished** instead of being aborted. Postgres starts that timer when a transaction begins, so a value set after `BEGIN` isn't enforced for that transaction. Setting it before `BEGIN` would be a session setting, which can carry over to other requests on a pooled Hyperdrive connection. So I removed the cap and its test (`src/db.ts` and `test/db.test.ts` are back to step 14's code).

**The choice: a horizon from the transactions still open.** Before reading, `events/poll` finds the oldest transaction start among the connector role's other open transactions in that company's database (`pg_stat_activity`, `xact_start`). It returns only events that occurred before that moment (and at least a few seconds ago, as a safety margin).
- **Why it works:** an event's `occurred_at` is set inside its transaction, so it is never earlier than that transaction's start. Any transaction still open, which might commit an earlier-stamped event later, started at or before the horizon, so its events are held back. A transaction that starts after the horizon is computed can only stamp later times. So the cursor never moves past an event that becomes visible later.
- **Checked live:** a probe confirmed that `stockroom_app` sees the start time of its own other open transactions. Every event writer (the tools, the import consumer and the cron) connects as `stockroom_app`, and each company's events live in one database (shared or dedicated), so the horizon covers every writer.
- **Why not overlapping cursors with `eventId` deduplication:** that sends the same events again on every poll and moves the work to the client. The horizon costs only a little delay, and polling is already delayed by design.
- **Only `events/poll` waits.** `list_recent_events` shows the newest committed events at once, because it has no cursor to move past anything. Webhook deliveries go through the queue after the commit.
- **A test** will hold one transaction open with an earlier event, commit a later event in another, and check that the poll returns neither until the first commits, then both in order.

## Prompt 4: outbox, queue, cron, poll and webhook

**What was built:**

| File | What it does |
| --- | --- |
| `src/outbox.ts` | `recordOrderEvents` writes `order.created` (and `sales.threshold_reached` when this order is the first to reach the month's threshold) **in the order's own transaction**; `publishEvents` sends the new event IDs to the events queue **after the commit** |
| `src/create-order.ts` | a new order calls `recordOrderEvents`; a replayed order writes none. All three ways an order is created (`create_order`, `submit_draft`, the import consumer) publish after their commit |
| `src/settings.ts`, `update_company_settings` | the new admin-only `monthly_sales_threshold` (in rupees, `null` turns it off, off by default). Old cached settings without it are treated as a cache miss |
| `src/company-events.ts` | `CompanyEvents`, one Durable Object per company (`org:<orgId>`), with the owner guard, the subscriptions (each with its owner), the deliveries record, the verified-URL cache and a clean-up alarm |
| `src/webhooks.ts` | URL checks, DNS-over-HTTPS lookups, Standard Webhooks signing, the challenge, and one capped POST |
| `src/event-delivery.ts` | the events queue consumer ("publish" and "deliver"), the dead-letter handler, the cron sweep, `events/poll` and `list_recent_events` |
| `src/server.ts` | `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe`, the `list_recent_events` tool, and the Events capability next to Tasks |
| `cloudflare.config.ts` | the `EVENTS` queue binding, the events queue and dead-letter consumers, the `CompanyEvents` export and a cron every minute |

**How an event travels:**
1. **The order's transaction** writes the event to `event_outbox`. A rolled-back order leaves no event.
2. **After the commit,** the event IDs go to the events queue as a "publish" message carrying the tenant envelope. If that send fails, it's only logged: the cron finds any event still unpublished after a minute and sends it.
3. **"publish":** the consumer reads the events from that company's outbox (under its row-level security) and asks `CompanyEvents` for the subscriptions to each event. It sends one "deliver" message per subscription, then marks the events published.
4. **"deliver":**
   - `CompanyEvents` hands out the (subscription, event) pair once; a duplicate message finds it already delivered and stops.
   - The subscription's **owner is re-checked in D1**: if they've been removed, the subscription is dropped and nothing is sent.
   - The callback URL is checked again, then one signed POST.
   - 2xx means delivered; 410 drops the subscription; 413 is never retried; anything else is retried 3 times, then the dead-letter queue records it on the subscription.

**The cron** runs every minute as the service identity `service.event-publisher`. It lists the companies from D1 and, under each company's own tenant, sends events still unpublished after a minute. Row-level security stays forced, and the log line names the service identity.

**Webhook rules:**
- **The `whsec_` secret is stored only with its subscription** in `CompanyEvents`. It leaves the object only to sign a delivery inside the Worker, and it's never logged or returned (the subscribe result has the `id`, `refreshBefore`, `cursor` and `truncated` only).
- **At most 10 active subscriptions per company.** One more is refused with `ResourceExhausted` (-32025, `data.limit: "subscriptions"`). Refreshing an existing one is always allowed.
- **Each POST** has a 5-second timeout, follows no redirect (a 3xx is a failure), and reads at most 4 KB of the reply. The reply is used only to compare the challenge: it's never shown to the model, returned or logged.
- **`webhook-id` is the event's `eventId`,** kept on every retry. The signature is `v1,` plus HMAC-SHA256 of `id.timestamp.body`; during a secret change both secrets sign for an hour.
- **Subscriptions last** what the client asks for, between 5 minutes and 1 day, never "no expiry". The same owner, URL and event always give the same subscription ID. A URL that passed the challenge isn't challenged again for 24 hours.
- **Push isn't offered.** `delivery.mode: "push"` gets `Unsupported` (-32026).

**The DNS rebinding gap (kept honest):** every callback URL is checked when the subscription is made and before every delivery: https only, port 443, no credentials or fragment, no local names, no non-public IP literal, and every A and AAAA answer from a DNS-over-HTTPS lookup must be public. But a Worker's `fetch` can't be pinned to the address I checked. A host that answers a public address to my lookup and a private one a moment later (DNS rebinding) isn't fully stopped by this check. Cloudflare's own network also refuses private destinations, but the design doesn't rely on that.

**Polling:** this uses the horizon described above. If a cursor is older than `maxAgeMs`, it skips ahead and reports `truncated: true`. A cursor from another company or event is refused.

**Tests** (all on step-15-dev):
- **`test/webhooks.test.ts`** (offline), 6 of 6:
  - the URL checks (http, other ports, credentials, fragments, local names, private, loopback, link-local and special IPv4 and IPv6 literals);
  - a host that resolves to any non-public address is refused;
  - the `whsec_` length rules;
  - **the signature matches the Standard Webhooks reference example exactly**;
  - the challenge comparison.
- **`test/events-live.test.ts`** (live), 7 of 7:
  1. `create_order` writes `order.created` with exactly four data fields, and a refused order writes nothing. `eventIds` never appears in the tool's output.
  2. Two orders at the same moment cross the month's threshold, and exactly one `sales.threshold_reached` exists. A third order adds none.
  3. **The late commit:** transaction T1 writes E1 and stays open while E2 is committed. A poll returns neither. After T1 commits, the next poll returns E1, then E2.
  4. Subscribe refuses http, a private IP, another port, a short secret and push. The challenge is signed and echoed, the secret never comes back, subscribing again gives the same ID with no second challenge, and a failed challenge gives -32027 with `challenge_failed`.
  5. A delivery is signed (checked against the secret), and the same "deliver" message twice gives one POST. The receiver's reply doesn't appear in the outcome.
  6. **A removed owner:** the subscription is dropped and nothing is POSTed.
  7. `list_recent_events` shows the newest events, and the text marks the customer name as data.
  - Outbound fetches (DNS and the receiver) are stubbed inside the test, so nothing leaves the machine. The queue handlers are called directly, so the results don't depend on background timing.
  - **One fix during the run:** test 3's own `pg` client had no error listener, so closing it raised an unhandled "This socket has been closed". It now has the same listener as the other test helpers.
- **`test/owner-db.ts`:** `deleteCompany` now also removes the test company's `event_outbox` and `company_settings` rows.

### Running the test files the events changes touch

11 files: `company-admin`, `drafts`, `imports`, `order-form`, `query-check`, `tenant`, `rate-limit`, `connector-role`, `events`, `webhooks` and `sales-tools`. They gave **124 passed, 0 skipped, 1 failed** (1,210 s), with no leak.

**The failure was caused by my change, and it's fixed in the code, not the test.** `company-admin.test.ts`, "ignores a cached value that names another company", failed all three attempts:

```
expected '{"orgId":"someone-else","currency":"G…' to be null
```

The test plants a cached settings value that names another company and expects it deleted. Adding `monthly_sales_threshold_cents` to the cached shape meant that value no longer parsed, so it was treated as a plain miss and **left in KV** instead of being deleted. Nothing leaked (it was never used), but the clean-up was lost. `readCache` now checks the company named in the value **before** the rest of its shape, so a value naming another company is deleted whatever its shape. `company-admin.test.ts` then passed 10 of 10, with no failed attempts.

## The poll horizon is bounded (asked by Khubaib)

**Two problems with the first horizon, both real:**
- **A noisy neighbour.** `stockroom_app` is one role shared by every company on a database, so `pg_stat_activity` shows every company's open transactions. One company's long-open transaction held back every company's polls.
- **A small timing side channel.** The horizon in A's cursor moved with B's activity. That reveals no data, but it is a signal about another company.

**The bound:** the horizon ignores open transactions older than **30 seconds** (`POLL_HORIZON_MAX_LAG_SECONDS`), and it is never further back than now minus 30 seconds. So another company can delay A's polls by at most 30 seconds, and A's cursor can only reflect activity from the last 30 seconds.

**What the bound costs (kept honest):** an event whose own transaction runs **longer than 30 seconds** before it commits can be passed by a poll cursor and never polled. It still appears in `list_recent_events` and still goes to webhooks, because the queue publishes it after the commit. Ordinary write transactions take a few seconds; an import batch writes events too and took up to about 9 seconds in tests. Each statement is still capped at 5 seconds.

**Test:** `events-live` test 8. A "neighbour" transaction for another company is left open, and 4 seconds later A's event is committed.
- With the 30-second bound, the neighbour (about 6 seconds old) still holds A's poll back, so the event isn't returned yet.
- With a 3-second bound (the same rule, shortened for the test), the neighbour is ignored, so the event comes through while the neighbour is still open.
- `events-live.test.ts` passed 8 of 8. Test 3 failed its first two attempts with `-32001` ("The sales database can't be reached just now"), a connection error rather than an assertion, and passed on the third.

## Cross-tenant block 12 (added, approved by Khubaib)

Three tests in `test/tenancy/cross-tenant.test.ts`:
1. B's events never reach A, through `list_recent_events` or `events/poll`.
2. B's cursor is refused for A with the same error as a forged one.
3. Queue messages naming one company never read the other company's outbox or use its subscriptions.

`test/tenancy/fixtures.ts` `cleanUp()` now also deletes both test companies' `event_outbox` rows (owner role, dev branches, like the rest of that clean-up).

## Full suite after prompt 4 and block 12

**328 passed, 0 skipped, 19 failed** across 33 files. 32 files passed in full, including `tenancy/cross-tenant.test.ts` (33 of 33, with block 12), `events-live` (8 of 8), `events`, `webhooks` and every earlier step's files. No leak line in the log. The run took **18,434 s (about 5.1 hours)**, against about 67 minutes for step 14's full suite; I haven't found why.

**The only red file is `tenant.test.ts`: 28 passed, 19 failed.** The order of events in its log:
1. **Database connection errors first.** "update_company_settings refuses each of the six fields" timed out (`Test timed out in 60000ms.`), then got `-32001` ("The sales database can't be reached just now") on attempts 2 and 3. The next test began the same way.
2. **Then the file's shared sign-in token expired.** The file signs in once, at the start. With the retries and slow connections, it ran past the token's lifetime, and 18 more tests failed all three attempts with `{"code":-32000,"message":"token expired"}: expected 401 to be 200`.

**Failed attempts by kind:**

| File | Timeout | Connection error | Token expired (401) | Other assertion |
| --- | --- | --- | --- | --- |
| `tenant.test.ts` | 2 | 3 | 52 | 0 |
| `company-admin.test.ts` | 1 (passed on retry) | 0 | 0 | 0 |

The 52 token-expired attempts are strictly assertion mismatches (the test expected 200), but they never reached the server's input checks: the server refused an expired token, which is correct. No test failed on a check of what the server answered.

### `tenant.test.ts` on its own

**47 of 47 passed** in 292 s, with no failed attempts, no `neon_connect_failed` and no leak. Its 174 refusal calls took a median of 1.2 s (the slowest 10.7 s, 247 s in all). So the 19 failures in the full suite came from that run's slow database and the expired token, not from what the server answers.

**The design flaw is real, though:** the file signs in once, and access tokens live one hour (Better Auth's default, 3,600 s). A slow run outlives its token, and every later test is refused with 401 before it reaches its own check. A test-only fix is proposed: sign in again for the same user when the token has less than 15 minutes left. It changes no assertion, and it isn't applied yet.

## The token refresh fix (approved), confirmed

`test/oauth.ts` gained `freshen()`: before a token is used, one with less than 15 minutes left is replaced by a new one for the same user, through the same OAuth flow. The default user (`defaultConnection()`) and the 28 tests in `tenant.test.ts` that share one sign-in use it. No assertion changed. **Rerun: `tenant.test.ts` passed 47 of 47** in 235 s, with no failed attempts.

## No cron: a per-company safety net that touches Neon only after a write (asked by Khubaib)

**The risk:** the every-minute cron queried every company's outbox in Neon. That keeps both Neon computes awake 24/7, with no scale to zero. That could use up the free plan's compute hours and suspend every branch in the project, including steps 8 to 14, which are still being graded.

**What replaced it:**
- **Before** a write that can make events (`create_order`, `submit_draft`, an import batch), `expectEvents(orgId)` marks that company as pending in its own `CompanyEvents` object, and sets its alarm for 2 minutes later. A burst of orders keeps the first mark, so it's one check.
- **When the alarm fires,** that one company's outbox is checked under its own tenant (`sweepCompany`). Events unpublished for over a minute are sent again.
- **The mark stays** while anything is still unpublished, **including events it just re-sent**, so an event whose re-send also fails is never forgotten. It clears once nothing is unpublished.
- **The cron trigger and the `scheduled()` handler are removed.** A company with no recent writes has no mark and no alarm, so **an idle server never wakes Neon**. The only Neon queries are each tool call's own, and one check about 2 minutes after a company's writes.
- **The mark is set before the transaction,** not after, so even a Worker that stops between the commit and the publish leaves a mark behind. If setting the mark fails, that's logged, and the publish after the commit still runs.

**Why not the KV marker you suggested:** Workers KV's free plan allows **1,000 writes and 1,000 list operations a day**.
- Marking a company in KV on every order would cap the whole account at about 1,000 orders a day.
- A cron listing the markers every minute would need 1,440 list operations a day; every 5 minutes, 288. That's within the limit, but it still wakes the Worker all day.
- A Durable Object alarm per company costs nothing when idle and has no shared list to scan. It also keeps the tenant rule: the mark lives in the company's own object, named from the verified company.

**Test:** `events-live` test 9.
- An idle company's alarm makes **no database call**: a counter of the safety net's database checks doesn't move.
- A pending company's due alarm checks once. It keeps the mark while its old event is still unpublished, and clears it once the event is published, after which the company is idle again.

## Reruns after the safety net (a day later)

**The dev connections first** (read-only, from Node, 28 tries in all): 26 answered in under 3 s. The two outliers took 24.0 s (local Hyperdrive, shared, `ep-round-hall`) and 7.3 s (owner, shared, `ep-round-hall`).

**`events-live.test.ts`: 9 of 9 passed,** including test 9 (no cron: an idle company's alarm makes no database call), with no failed attempts. The day before, two runs had failed in setup with connection errors (`Connection terminated unexpectedly`, then `proxy request failed, cannot connect to the specified address`), and no test ran.

**The five files the safety net touches: 67 passed, 0 skipped, 4 failed** (2,290 s), no leak:

| File | Passed | Skipped | Failed | Kind of failure |
| --- | --- | --- | --- | --- |
| `drafts.test.ts` | 5 | 0 | 0 | |
| `order-form.test.ts` | 6 | 0 | 0 | |
| `sales-tools.test.ts` | 17 | 0 | 0 | |
| `imports.test.ts` | 8 | 0 | 2 | tests 8 and 9 (importer removed or demoted after batch 1): `Test timed out` on all 3 attempts |
| `tenancy/cross-tenant.test.ts` | 31 | 0 | 2 | "the set-up is real…": timeout on all 3 attempts. "read tools…": a connection error ("Could not reach the business database"), then 2 timeouts |

**All 12 failed attempts were timeouts or connection errors; none was an assertion.** But the run is red, so it isn't counted as green.
- **Cross-tenant:** both failing tests passed in earlier runs on this code.
- **Imports tests 8 and 9:** these timed out in step 14's full runs too. Now, though, every import batch also calls `CompanyEvents.expectEvents` first. The other import tests, which go through the same path, passed, but I haven't proven the new call has nothing to do with these timeouts.

**Dry run** (`cf deploy --dry-run`, nothing uploaded): **5,545 KiB, 1,384 KiB gzipped**, against step 14's 5,488 KiB and 1,365 KiB, so 57 KiB more (19 KiB gzipped) for all of Events. The new code loads on first use, and the bindings it lists are step 15's own, including the `EVENTS` queue. No cron trigger is listed.

## Chasing imports tests 8 and 9 (asked by Khubaib)

**Authorize first, then mark:** that was already the order in all three paths. The import batch now sets the pending mark only just before it writes its **first** order, so a refused, finished or repeated batch never marks the company.

**Timing** (local runs only: `tx_timing` in `src/db.ts` and `import_timing` in `src/imports.ts`, IDs and milliseconds only; plus step timings in tests 8 and 9):
- **The D1 re-check** (`reloadTenant`, which also reads the tier from Neon): 1.0–2.2 s per batch.
- **`expectEvents`** (the `CompanyEvents` call): 5–25 ms, so it isn't the cause.
- **Neon connect:** median 0.8 s, up to 7.8 s, plus 12 s connect failures.
- **One 50-row import batch: 704 queries in one transaction, 172 s** (about 244 ms per query). Tests 8 and 9 write a batch like this before their removal or demotion step, and their limit is 120 s.
- **What step 15 added:** each order went from about 12 queries to about 14 (the outbox insert and the settings read), about 100 more per batch, or roughly 24 s at this latency. But about 600 queries at 244 ms is already about 146 s, so at today's latency the two tests would time out without step 15 too.

**The runs:**
- **`imports.test.ts` alone: 6 passed, 4 failed, all connection errors** (no assertion). Tests 8 and 9 failed all 3 attempts with `proxy request failed, cannot connect to the specified address` while copying the demo data, before any import step. Test 7 failed with `expected [] to deeply equal [ 'd1' ]` (its handler couldn't reach the database, so the message wasn't acked), then twice with "Could not reach the business database". Test 10 failed 3 times with the same.
- **`tenancy/cross-tenant.test.ts` alone: 0 run, 33 skipped.** Its setup hook failed at once with `Error: proxy request failed, cannot connect to the specified address`. No leak.

## Fixes A and B, and the real cause of the connection errors

**A (code): the threshold is read once per batch.** `recordOrderEvents` takes an optional `EventSettingsCache`. An import batch passes one cache for all its orders, so the monthly threshold is read once per batch, not once per order: step 15 now adds about 1 query per order in an import, not 2. A single `create_order` or `submit_draft` is unchanged.

**B (tests only): tests 8 and 9 get 240 s,** like test 7, with a comment giving the reason. No assertion changed.

**The connection errors are this machine's network, not Neon.** Measuring a plain `select 1` round trip failed on both dev branches: the shared one timed out after 20 s, and the enterprise one failed with `getaddrinfo ENOTFOUND`, meaning the host name couldn't even be looked up. Then:
- **DNS through the local resolver (`192.168.100.1`, the router) timed out for everything,** including `google.com` and `cloudflare.com`.
- **The public resolver `1.1.1.1` answered at once,** for `google.com` and for the Neon host.
- **Pinging `1.1.1.1`** lost 2 of 10 packets (20%), with round trips from 20 ms to 1,593 ms. An earlier 4-ping check lost 1 of 4.
- So the `proxy request failed`, `ENOTFOUND`, `Connection terminated unexpectedly` and 12-second connect failures of the last few days fit a failing local resolver and packet loss, not Neon being down. That's likely the cause of the 5.1-hour full run too, but not proven.

**Distance:** both dev hosts are in **AWS `ap-southeast-1`, Singapore** (from their host names: `….c-5.ap-southeast-1.aws.neon.tech`), so the shared project isn't further away than the enterprise one. I couldn't measure a clean `select 1` round trip with the network in this state. Pinging the Neon host's IPv6 address got no answers, probably because it doesn't answer pings.

**The `imports.test.ts` rerun is postponed** until DNS works again: with the local resolver failing, a run can only show connection errors.

**The timing logs are local-only:**
- **`src/db.ts`:** the `tx_timing` line, and the counters behind it (lines 146–168), run only when `runningLocally()` is true. That's line 56: the `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` variable is set.
- **Where that variable is set:** only in the git-ignored `.dev.vars`, in `.dev.vars.example` (placeholders) and in `vitest.config.ts`, for local runs and tests. It isn't in `cloudflare.config.ts` or the deploy secrets file, so **a deployed Worker never logs timings**. The same check already chooses the 12 s local connect limit at line 70.
- **`src/imports.ts`:** the two `import_timing` lines (223 and 276) use the same check.
- **`test/imports.test.ts`:** the `import_test_timing` lines exist only in tests 8 and 9, and tests are never deployed.

## After the network fix: the runs before deploying

**The network:** Khubaib set this PC's DNS to `1.1.1.1` and restarted the router. Then:
- `nslookup google.com` answers from `one.one.one.one` at once, and the Neon host resolves.
- **Ping `1.1.1.1` ×20: 0 lost,** but round trips varied from 13 ms to 2,269 ms (average 248 ms).

**`select 1` round trips** (read-only, one connection each, 20 queries, measured twice):

| Branch | Connect | Median | Range |
| --- | --- | --- | --- |
| shared `step-15-dev` (`ep-round-hall`, Singapore) | 0.7–1.4 s | **105–106 ms** | 98 ms – 1,247 ms |
| enterprise `step-15-dev` (`ep-snowy-shadow`, Singapore) | 0.7–2.0 s | **101–103 ms** | 97 ms – 708 ms |

Both projects are in AWS `ap-southeast-1` (Singapore). About 103 ms is simply the distance to Singapore, the same for both. The 244 ms per query measured earlier was the bad network.

**The runs:**
- **`imports.test.ts` alone: 10 of 10 passed,** no failed attempts (369 s).
  - Tests 8 and 9 each took about 93 s: sign-up 0.5 s, copying the demo data 4–7 s, starting the import 3 s, **batch 1 about 76 s**, and batches 2 and 3 refused in 5–7 s.
  - **The 50-row batch is now 655 queries** (704 before fix A, which saves 49 settings reads), at 105–113 ms each, about 70–75 s. The 240 s limit from fix B leaves room.
- **`tenancy/cross-tenant.test.ts` alone: 33 of 33 passed** (701 s), no leak. One attempt failed with a connection error ("A's own task holds only A's data…": `Connection terminated unexpectedly`), and it passed on retry.
- **`events-live.test.ts`: 9 of 9 passed,** no failed attempts, after fix A changed the outbox code.

**Migration 0017 on the graded branches** (`ep-old-star`, `ep-raspy-fire`): applied, and "Every tenant database (2) has every migration".

## Deploy (version `e3e49481`)

- **Account:** `cf auth whoami` showed only `b27bd3a5b4938633a03e8928a0c6a13d`.
- **The secret:** Khubaib made a random 43-character `BETTER_AUTH_SECRET` in a git-ignored `.dev.vars.deploy` in their own terminal. I deployed with `--secrets-file` without opening or printing it, and deleted the file straight after.
- **Result:** deployed on the first try, version `e3e49481-da7d-4946-9cb0-739aa77429e0`, with a **Worker startup time of 182 ms**.
  - **Bindings:** step 15's own, including the `EVENTS` queue.
  - **Triggers:** producers and consumers for the import and events queues and their dead-letter queues, and the Workflow `learn-mcp-step-15-sales-report`. **No cron.**
- **Checks:** `POST /mcp` without a token gives **401** with `WWW-Authenticate: Bearer resource_metadata=…`, and both OAuth metadata documents give 200.

## The two companies on the deployed step 15

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `qQQVMaRawIL8jr8Vl5y3UOeGmmRUqgyg` | `X0LVAMIfnz8ZNqHB3GwS8SZmyYFU0kwg` |
| Name | "khubaib's company" | "khubaib's company" (the same name, so go by org ID or owner) |
| Owner (admin) | owner-a@example.com | owner-b@example.com |
| Client | Claude (web) | ChatGPT (Free) |
| Tier | shared (learn-mcp-2 `step-15`, `ep-old-star`) | dedicated (learn-mcp-enterprise `step-15`, `ep-raspy-fire`) |
| Policies | standard | premium |

**Memberships** (deployed D1, read-only, `cf d1 query`): 2 users, 2 companies, 2 memberships, 0 invitations. Each owner is the admin of their own company only. I looked up the org IDs by email.

**Loading order:**
1. **A on the shared `step-15` branch:** 355 staging rows, 5 categories, 13 customers, 14 products, 141 orders and 368 order items, then 3 standard documents, 16 passages and 14 searchable products.
2. **B on the enterprise `step-15` branch:** the same sales data, then 3 premium documents, 14 passages and 14 searchable products.
3. **B's tier, after its data:** dedicated, on `HYPERDRIVE_ENTERPRISE`, with the reason "Enterprise test company, its own database (step 15)". A has no catalog row, so it stays shared.

**Row check** (read-only, all 19 tables with `org_id`, staging included):

| Branch | Company A | Company B |
| --- | --- | --- |
| Shared `step-15` | 915 rows | 1 row: its `tenants` catalog row, which belongs in the shared catalog |
| Enterprise `step-15` | 0 rows | 913 rows |

Neither company has any events or settings yet.

## Live tests in Claude and ChatGPT (version `e3e49481`)

| | Claude (web), Company A, shared | ChatGPT, Company B, dedicated |
| --- | --- | --- |
| First order | SO-0142, C001, Rs 4,800 | SO-0142 in its own company |
| Monthly threshold | set to Rs 1 with `update_company_settings` (with currency, fiscal year and large-sale threshold, as the first change needs) | the same |
| Second order | SO-0143, C002, Rs 280 | SO-0143 in its own company |
| `list_recent_events` | `order.created` ×2, and `sales.threshold_reached` **once** for December 2026 (Rs 4,800 against a threshold of Rs 1) | the same three events |
| A second threshold event? | no: the second order didn't send another | no |
| Threshold afterwards | turned off (`null`) | turned off (`null`) |

- **Both clients asked for confirmation** before each write.
- **Each company saw only its own events:** both have an SO-0142 and an SO-0143, each in its own database.

**Event delivery isn't available live in either client:**
- **Claude:** no Events support in the extensions client matrix (web, Desktop and Code).
- **ChatGPT:** Khubaib's account is Free, and OpenAI supports MCP event webhooks only in Work chats.
- **So both clients used `list_recent_events`,** the fallback the checklist allows. The webhook path (subscribe, the URL checks, the challenge, signing, deduplication, and dropping a removed owner's subscription) is proven by `test/webhooks.test.ts` and `test/events-live.test.ts`, with a stubbed receiver.

### Screenshots

- **Step folder:** `claude.png`, `chatgpt.png`.
- **`screenshots/`, Claude (A):** `claude-1-whoami.png`, `claude-2-order-confirm.png`, `claude-3-events-empty.png`, `claude-4-settings.png`, `claude-5-order2-confirm.png`, `claude-6-orders-and-events.png`, `claude-7-threshold-off.png`.
- **`screenshots/`, ChatGPT (B):** `chatgpt-2-order-confirm.png`, `chatgpt-3-events-empty.png`, `chatgpt-4-settings-confirm.png`, `chatgpt-5-order2-confirm.png`, `chatgpt-6-settings-applied.png`, `chatgpt-7-orders.png`, `chatgpt-8-orders-created.png`, `chatgpt-9-events.png`, `chatgpt-10-threshold-off.png`. There is no `chatgpt-1`.

## Reflection

**What I learned.** The server can now tell the model that something happened, instead of waiting to be asked. Events are written to an outbox in the same transaction as the order, so a rolled-back order sends nothing and a failed send after the commit is never lost. A unique key makes the threshold event fire once per month even if two orders cross it at once. Webhooks taught me SSRF: before the server calls a client's URL it must refuse private and local addresses and never follow redirects.

**What was hard and how I got past it.** My tests kept timing out, and at first I blamed my code and Neon. Measuring each step showed the real cause was my home network: DNS through my router failed and packets were lost. Setting DNS to 1.1.1.1 fixed it, and the same tests then passed. I also replaced an every-minute cron that would have kept Neon awake and used up its free compute with a per-company alarm that only runs after a write.

**What I will learn next on my own.** How to test webhook events in a client that supports them, and how to make the poll cursor safe without depending on other companies' open transactions.
