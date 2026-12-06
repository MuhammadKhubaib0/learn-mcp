# Step 06 notes: Production data tools on Neon (Hyperdrive, writes and row-level security)

**Live MCP URL:** https://learn-mcp-step-06.khubaibxheikh296.workers.dev/mcp

**Defence video:** not needed for this step (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup (prompt 1: copying step 05)

Copied from `step-05-relational-databases/` by following "Copying a step" in AGENTS.md. Step 05 is untouched, so its Worker, auth database and Neon branches keep working while it is graded.

| What | Step 06 |
|---|---|
| Worker | `learn-mcp-step-06`, at `https://learn-mcp-step-06.khubaibxheikh296.workers.dev` |
| MCP server name | `learn-mcp-step-06` |
| Auth database (D1) | `learn-mcp-step-06-auth` (id `75624af7-…`), its own, with `0001_better_auth.sql` applied remotely. Users sign up again here |
| Graded Neon branch | `step-06`, made from `step-05`, no auto-delete |
| Dev Neon branch | `step-06-dev`, made from `step-06`, no auto-delete |
| Local secrets | a fresh `.dev.vars` with a new `BETTER_AUTH_SECRET` (never printed); `.dev.vars.step-06` for the graded branch. Both git-ignored |
| `compatibility_date` | `2026-12-05`, today's date in UTC |

**Copied:** `src/`, `test/`, `scripts/`, `db/`, `migrations/`, the package files, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `worker-configuration.d.ts`, `auth.schema.ts`, `.npmrc` and `.dev.vars.example`.

**Not copied:** the bootcamp `README.md`, step 05's `NOTES.md` and screenshots, `node_modules/`, `.wrangler/` and the `.dev.vars` files.

**The Neon migrations 0001 to 0005 are copied byte for byte.** The `step-06` branch was made from `step-05`, so it already holds their tables, the data and the runner's `schema_migrations` record with each file's checksum. Editing even a comment in one of them would make the runner refuse to run. New work goes in new files from 0006.

**Renamed:** the Worker, package and server names, `BETTER_AUTH_URL`, the D1 database name and id, the `db:*:step-06` scripts (reading `.dev.vars.step-06`), and the step number in comments that name this step's resources. Comments that record history ("Step 05 replaced the notes…") stay, because they are still true.

**Checked:**
- `npm install` and the typecheck are clean.
- `npm run db:status` (on `step-06-dev`) and `npm run db:status:step-06` both list 0001 to 0005 as applied, with checksums matching the copied files, and nothing to apply. Status only reads.
- All 58 tests pass on `step-06-dev`, including the 20 live ones. The isolation test's throwaway company was deleted afterwards.
- Each branch holds two companies: `demo-company` and the company I seeded in step 05 (141 orders, 355 spreadsheet rows), copied along with the branch. Its ID comes from step 05's auth database, so no step 06 user can reach it. I'll seed a new company after signing up on step 06.

**Two slips in the env files, caught before anything ran on them.** All three strings must end in `sslmode=verify-full`:
- The two `.dev.vars` strings still ended in Neon's `sslmode=require&channel_binding=require`, so we changed those endings.
- The `step-06` string ended in `??sslmode=verify-full`, with an extra `?` left over from the edit. Postgres then read the option name as `?sslmode`, ignored it, and connected without SSL. Neon refused that: "connection is insecure". A shape check that printed only the host, the options and the password's length (never the password) showed the extra `?`.

## Hyperdrive, branches and a least-privilege role (prompt 3)

**Branches.** `step-06` is production (graded, and Hyperdrive's origin); `step-06-dev` is for development and the tests. Each new migration runs on dev first.

**Two roles:**

| Role | Used by | Can |
|---|---|---|
| `neondb_owner` | `db:migrate`, `db:seed`, `db:connector`, and the tests' setup and cleanup, from my computer | everything: it owns the tables, and because Neon made it in the console it is in `neon_superuser` with **`BYPASSRLS`** (checked: `rolbypassrls = true`). `FORCE ROW LEVEL SECURITY` can't hold it, so the Worker never uses it |
| `stockroom_app` | the Worker, only through Hyperdrive | `SELECT` on the 5 business tables and `staging.flat_sales`; `INSERT` on `orders` and `order_items`. No `UPDATE`, `DELETE`, `TRUNCATE` or `CREATE`, and `NOBYPASSRLS` |

- **Migration `0006_connector_role.sql`** makes the role **in SQL**. A role made in the Neon console would join `neon_superuser` and get `BYPASSRLS`. It grants only the rights above, gives nothing on `schema_migrations` or the 1NF/2NF teaching tables, and takes `TRUNCATE` away from both roles, because `TRUNCATE` isn't subject to row-level security.
- **First try failed safely:** an `ALTER ROLE … NOREPLICATION` after the `CREATE ROLE` was refused ("permission denied to alter role"). Since Postgres 16, only a role that has `REPLICATION` may even name it on another role, and the owner lacks it. The runner rolled the whole file back. The file had never run anywhere, so I fixed it in place: `CREATE ROLE` alone, with the attributes checked by a test.
- **Passwords:** the migration sets none, because it's committed. `npm run db:connector` (dev) and `npm run db:connector:step-06` (production) run `scripts/set-connector-password.ts`, which sets a new random password for the role on one branch and writes the connector's connection string straight into a git-ignored file, never on screen. Neon roles are per branch, so dev and production have different passwords.
- **Applied:** 0006 on `step-06-dev`, then on `step-06`, with a connector password set on each.

**Pooling: what changes.** In step 05 every tool call opened a brand-new connection to Neon: TLS, login, then the query, about 1 s from Pakistan, and occasionally a dropped connection while Neon woke up. With Hyperdrive, the Worker connects to Hyperdrive, which runs near the Worker. Hyperdrive keeps a few connections to Neon already open and lends one for each transaction ("transaction mode"), then takes it back and resets it. Two consequences:
- **Faster and safer under load:** many short calls share a few warm connections, so a burst can't exhaust Neon's connection limit.
- **The next request may get the same connection,** possibly for another company. So the company is set with `set_config('app.tenant_id', $1, true)`, where `true` means "this transaction only". A session-wide `SET` would follow the connection to the next caller. Session advisory locks don't work through it either; the migration runner keeps using the direct owner string, never Hyperdrive.

**Hyperdrive's origin is the connector's DIRECT string on `step-06`** (no `-pooler`), as Cloudflare's Neon guide says. Neon's own docs prefer the pooled string for serverless apps, but Hyperdrive is the pool here, and pooling twice adds nothing.

**Query caching off (`--caching-disabled`).** By default Hyperdrive caches the answers to read queries for 60 s, keyed on the query's text and parameters. It can't see the `set_config` earlier in the transaction, so two companies running the same text could be handed each other's cached rows. Our queries also say `org_id = $1`, which makes their parameters differ, but row-level security relies on the setting, not the text, so the only safe rule is no cache.

**Code:**
- **`src/db.ts` → `forTenant(url, orgId, "read" | "write", work)`,** the only door to Neon. It opens one transaction (`READ ONLY` for reads), sets the company and a 5 s `statement_timeout` for that transaction only, runs the work and commits, or rolls back on any error. The company comes from the verified token. `withReadOnlyDb` is gone.
- **The tools** call it with `env.HYPERDRIVE.connectionString`, and their error log line now carries the company ID (never rows, SQL or the string).
- **`wrangler.jsonc`** binds `HYPERDRIVE`. There's no `DATABASE_URL` secret: step 06 is never deployed before Hyperdrive exists, so AGENTS.md's temporary secret isn't needed.

**Locally,** the binding connects straight to `step-06-dev` as `stockroom_app`, with no pool or cache, using `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`. Neither `wrangler dev` nor the Vitest plugin reads that variable from `.dev.vars`; both refused to start without it in the process environment. So:
- `npm run dev` is now `node --env-file-if-exists=.dev.vars …/wrangler.js dev`;
- `vitest.config.ts` copies just that one key from `.dev.vars`, with a placeholder on a machine without Neon, where the live tests skip.

I removed the owner's pooled `DATABASE_URL` from `.dev.vars`, so the Worker can't connect as the owner even locally.

**Tests (63 passing, typecheck clean):**
- **`test/connector-role.test.ts`** reads Postgres's catalog as the connector. It checks:
  - no `BYPASSRLS`, superuser, `CREATEROLE`, `CREATEDB` or `REPLICATION`, and not in `neon_superuser`;
  - `SELECT` on exactly the 6 tables and `INSERT` on exactly `orders` and `order_items`;
  - no `UPDATE` or `DELETE` anywhere, and no `CREATE` in either schema;
  - no `TRUNCATE` on any table for either role.

  It reads the catalog, so it never runs a harmful statement, and it checks tables added later too.
- **`test/db.test.ts`** checks that:
  - `forTenant` connects as `stockroom_app`;
  - the company and timeout are set inside the transaction;
  - a read transaction refuses a write;
  - a missing connection string or company is refused before connecting.

**Hyperdrive config created** (after my OK): `learn-mcp-step-06`, id `44b0bd8ad0af4f4d85df7e894cc2b34b`, made with `wrangler hyperdrive create … --caching-disabled`. The connector's string was read from `.dev.vars.step-06` into memory, never printed. `wrangler hyperdrive get` shows:
- `"caching": { "disabled": true }`;
- origin user `stockroom_app` on `ep-muddy-voice-…` (the `step-06` branch, direct, no `-pooler`), port 5432, database `neondb`;
- `origin_connection_limit` 20.

The id is in `wrangler.jsonc`. It uses 1 of the free plan's 10 configs. If I rotate the production connector password (`npm run db:connector:step-06`), Hyperdrive needs `wrangler hyperdrive update` with the new string.

## List and summary tools (prompt 4)

### `list_orders`: a page at a time ([src/orders.ts](src/orders.ts))
- **Filters:** `from`, `to`, `customer_id` (`C001`), `product_id` (`P001`: orders that contain it), `limit` (1 to 50, default 20) and `cursor`. All strict; IDs must match their pattern.
- **Each order:** ID, date, customer, city, number of lines, units, and the total in cents and rupees, summed from the prices actually paid.
- **Each page:** `returned`, `total_matching` (across all pages, so the model can say "20 of 141"), `has_more`, `next_cursor`, plus the company's `data_range`.
- **Keyset pagination, not `OFFSET`.** Orders sort by `(order_date, order_id)`, newest first. The cursor remembers the last order on the page, and the next page asks for orders that sort after it: `(order_date, order_id) < ($6, $7)`. *Example:* if a new order arrives while someone is on page 2, `OFFSET 20` would shift everything by one, repeating an order. The keyset page simply starts after the last order seen.
- **The cursor** is base64url JSON with the last order's date and ID plus a 12-character fingerprint of the filters. It is opaque to the model, but not a secret:
  - Reusing a cursor with different filters is refused ("belongs to a list with different filters").
  - A made-up cursor is refused with "isn't one list_orders gave out", as an input error, not a database error.
  - Someone who edits a cursor only moves around within their own company's orders, because the company still comes from the token.
- **Same empty answer** for a customer ID that doesn't exist and one that belongs to another company, so the answer can't reveal that someone else's ID exists.

### `get_sales_summary`: totals that fit in the context ([src/summary.ts](src/summary.ts))
- **Inputs:** `group_by` (`month`, `product` or `customer`), `from`, `to`, `limit`.
- **It reuses step 05's reviewed SQL:** `monthly_revenue`, `top_products` or `best_customers` for the groups, and `average_order_value` for the totals (orders, revenue, average order). The two tools can never disagree about a number.
- **Groups past the limit are summed into `rest`,** so the rows plus `rest` always equal the period's total. *Example:* "top 3 products" lists three, then "everything else: Rs X".
- Both queries run in one read-only transaction, so the rows and the totals come from the same snapshot.

**Descriptions point at each other:** `list_orders` for browsing, `get_sales_summary` for totals and rankings, and `answer_business_question` for the other questions (repeat customers, price changes and so on).

**Tests (74 passing, typecheck clean):**
- **`test/orders-summary.test.ts`**, live on the demo company as the connector:
  - The first page has 20 orders of 141, newest first.
  - Walking every page at 50 per page gives 50, 50 and 41: each order exactly once, in order.
  - All the orders' totals add up to `get_sales_summary`'s revenue.
  - The customer, date and product filters work (the product count matches a direct count).
  - An unknown ID and another company both give an empty page.
  - A cursor from different filters and a made-up cursor are refused.
  - The summary by month has 12 rows that add up to the total, with December at Rs 278,860.
  - The summary by product at limit 3 gives rows plus `rest` equal to the total.
  - November's top 3 customers match step 05's answer (Rs 86,760, Rs 39,155 and Rs 21,235).
- **`test/sales-tools.test.ts`**, through `/mcp` with real tokens:
  - Company A pages through with a real cursor and sees no repeats.
  - Company B gets empty pages and zero totals, even when it names company A's customer `C003`.
  - `sql` fields, an ID like `1 or 1=1`, `limit: 5000` and an unknown `group_by` are all refused before any query runs.

## A transactional write tool: `create_order` (prompt 5)

**Migration `0007_order_author_and_idempotency.sql`** (on `step-06-dev` only so far) adds two nullable columns to `orders`:
- **`created_by`:** the signed-in user from the token. It's NULL for the 141 imported orders, which no user of this system created.
- **`idempotency_key`:** the caller's key for one new order. It's unique **per company**, `unique (org_id, idempotency_key)`, so one company's key can never answer "already exists" for another's (lesson 19.10).

Existing rows and step 05's queries are unchanged. The connector's table-level `INSERT` covers the new columns.

**The tool** ([src/create-order.ts](src/create-order.ts)): `customer_id`, `items` (1 to 20 lines of `{product_id, quantity 1–10,000}`, each product once), an optional `order_date` (today in UTC by default, never in the future) and an optional `idempotency_key`.

**What happens, all inside one `forTenant(…, "write")` transaction:**
1. `pg_advisory_xact_lock` for this company. Two creates for the same company wait in line, so they can't both take `SO-0142`; other companies don't wait. It's the transaction-level lock, which works through Hyperdrive, and it ends with the transaction.
2. If the key was seen before: the same request returns the existing order (`replayed: true`, nothing new). A different customer, lines or date with that key is refused.
3. The customer and products must exist **in this company**. Every unknown product is listed in one error.
4. The next order ID is the largest SO number + 1, compared as a number, because as text `SO-10000` would sort before `SO-9999`.
5. The order is inserted, then every line in **one** `INSERT … SELECT` that copies `products.list_price_cents` into `order_items.unit_price_cents`: **the copy on purpose** from step 05, taken at this moment.
6. The tool reads the order back as stored and commits.

**Any error rolls back everything:** there's never an order without its lines.

**Validation in two layers:**
- **The input schema,** before anything runs, refuses:
  - a `unit_price` field ("The price is set from the product");
  - repeated products, a quantity of 0 or 2.5, or an empty `items`;
  - a future date, a short key, a malformed ID, or a `sql` field.
- **The transaction** then refuses what only the database knows: the customer or a product isn't in this company.

Each error says what to fix and ends "Nothing was saved." Input problems found in the transaction are an `InputError` ([src/errors.ts](src/errors.ts)), returned as they are. A database problem is logged, and the model gets "couldn't answer just now".

**Annotations:**
- `readOnlyHint: false`: it writes.
- `destructiveHint: false`: it only adds; it never changes or removes anything.
- `idempotentHint: false`: a repeat without the same key makes another order.
- `openWorldHint: false`.

**"Not found" is identical** for another company's customer and for one that doesn't exist. Every lookup filters on the caller's company, so the code can't tell the two apart.

> 🍽️ **Example.** A waiter writes a table's order: the main dish and two sides go to the kitchen on one slip, or not at all. The price written on the slip is today's menu price, so if the menu changes tomorrow, today's bill doesn't. If the waiter isn't sure the kitchen got the slip and sends it again with the same slip number (`idempotency_key`), the kitchen says "already have it" and doesn't cook it twice.

**Tests (82 passing, typecheck clean):** the live ones run as company A on `step-06-dev`, through `/mcp`, and check what was stored by reading it as the owner.
- **It creates `SO-0142`** with 2 lines: each `unit_price_cents` equals today's list price, the total adds up, and `created_by` is the user.
- **A retry with the same key** returns `SO-0142` with `replayed: true` and still 142 orders.
- **The same key with different lines** is refused, and nothing is saved.
- **P001 plus an unknown P999** is refused and the order count is unchanged: the valid line wasn't saved either.
- **A write that fails after the order header** is rolled back: no `SO-9000`.
- **Two orders at the same moment** get `SO-0143` and `SO-0144`.
- **Company B naming company A's customer `C003`** gets exactly the same message as for `C999`, and has 0 orders.
- **Nine bad inputs** are refused before any query.

Afterwards only `demo-company` and the copied step 05 company are left on dev.

## Row-level security and proving the data stays apart (prompt 6)

### The policies: migration `0008_row_level_security.sql` (on `step-06-dev` and `step-06`)
All **10** tables that hold company rows get the same rules: the 5 business tables, `staging.flat_sales`, and the four 1NF/2NF teaching tables, even though the connector can't read those.
- `ENABLE ROW LEVEL SECURITY`: every row needs a policy's permission. No policy means nothing is visible.
- `FORCE ROW LEVEL SECURITY`: the table's owner is held to the policies too.
- **One policy, `tenant_isolation`,** for **all** commands and **all** roles (no `TO`):
  - `USING (org_id = current_setting('app.tenant_id', true))` decides which rows can be **seen**, updated or deleted;
  - the same `WITH CHECK` decides which rows can be **written**, so a row for another company is refused with "new row violates row-level security policy".
- **Fails closed:** with no company set, `current_setting(…, true)` is NULL, or `''` on a connection that set it in an earlier transaction. Every `org_id` has `CHECK (org_id <> '')`, so no row matches, and a query that forgets the company sees **nothing**.

> 🍽️ The kitchen hands a plate only to the table number written on that order's slip. If no table number is written, no plate leaves the kitchen. And no one may put a plate on another table's slip.

**An honest limit: the owner.** `neondb_owner` has `BYPASSRLS`, which beats `FORCE`. So the policies never stop the owner. They stop everyone else, including the Worker's role, which has no `BYPASSRLS` (checked by a test). That's why the Worker only ever connects as `stockroom_app`.

**The owner's scripts set the company anyway,** the same way the Worker does, so they don't depend on that bypass:
- **`scripts/seed.ts`:** one company setting can't read the demo rows and write yours in a single statement under RLS. So each table is copied in two halves inside one transaction: `set_config('app.tenant_id', 'demo-company', true)` and read the rows as JSON, then `set_config(<your org>, true)` and insert them with `json_populate_recordset`. A dry run on dev copied the same 355, 5, 13, 14, 141 and 368 rows as before.
- **The tests' owner helpers (`test/owner-db.ts`)** set the company per transaction in the same way.
- **The migration runner sets none, on purpose.** A migration changes the schema for all companies at once, and schema statements don't read rows. A migration that must touch company rows sets the company itself, one company at a time. The comment in `scripts/migrate.ts` explains this.

### One door: `forTenant(ctx, mode, work)` ([src/db.ts](src/db.ts))
`forTenant` now takes the **request context** and takes the company from the verified token itself (`identityOf(ctx)`). A tool **can't pass** a company, so it can't pass the wrong one.

It opens the transaction, runs `set_config('app.tenant_id', $1, true)` with the company as a parameter, and hands the work the query function plus `{ orgId, userId }`. The tool's own `org_id = $1` therefore uses the very same company. All six database tools go through it.

The mechanism underneath, `inTenantTransaction(url, orgId, …)`, is used only by tests that need to act as a chosen company.

### The gaps outside row-level security (lesson 19.10)

| Gap | How it's closed | Checked by |
|---|---|---|
| A "not found" that reveals another company's ID exists | Every lookup filters on the caller's company, so another company's ID and a missing ID take the same path and produce the **same text** | the matrix and `sales-tools.test.ts` compare the two messages with the ID masked |
| `SECURITY DEFINER` functions run with their owner's rights | none exists that the connector can execute | `connector-role.test.ts`, from `pg_proc` |
| Plain views run with their owner's rights (here, the owner's `BYPASSRLS`); materialized views are copies with no policies | none the connector can read, unless it is `security_invoker` | `connector-role.test.ts`, from `pg_class` |
| `TRUNCATE` ignores policies | taken from both roles (0006) | `connector-role.test.ts`, with `has_table_privilege` |
| A second, wider policy, or a `WITH CHECK (true)` | exactly one policy per table, with the exact rule | `connector-role.test.ts`, from `pg_policies` |
| Rows in logs and errors | The model only gets fixed sentences. The log line has the company, tool, SQLSTATE code and a cleaned message: `safeErrorForLog` drops pg's `detail` (which can hold a whole "Failing row contains (…)"), `where`, the SQL and its parameters, and blanks quoted values (`: "…"`) | code review ([src/errors.ts](src/errors.ts)) |
| Keys and unique checks ignore policies | every key starts with `org_id` (step 05), including 0007's idempotency key | step 05's `describe_schema` test |
| Hyperdrive's cache | off | `wrangler hyperdrive get` |

### The data matrix ([test/data-matrix.test.ts](test/data-matrix.test.ts))
Two companies with data, so a leak has something to show:
- **A:** a copy of the demo data (141 orders, with Madina and Gulshan);
- **Bravo:** one order, with every name saying "Bravo", and the **same IDs** (`C001`, `P001`, `SO-0001`) on purpose.

Everything runs as the connector, like the Worker:
1. **Every readable table × {A, Bravo},** using queries with **no `org_id` filter**, so only the policies can keep the companies apart: each sees exactly its own counts, with 0 foreign rows. With **no company set**, every table shows 0. The 4 teaching tables refuse the connector outright.
2. **Writes:** A writing an order or an order line for Bravo is refused by row-level security, and A writing for itself works. Every attempt is rolled back, so even a leak can't stay behind.
3. **One connection, 20 transactions alternating A and Bravo:** inside each, only that company's rows. Between them, 0 rows and no company left set.
4. **Every tool through `/mcp`, with real tokens, as A and as Bravo:**
   - **26 read calls:** `describe_schema`, all 10 questions, all 5 comparisons, `list_orders` three ways and `get_sales_summary` three ways. A never sees "Bravo", and Bravo never sees "Madina" or "Gulshan".
   - **Each also sees all of its own data:** A has 141 orders and every table count right; Bravo has its 1 order at Rs 15,000.
   - **`create_order` as Bravo** creates `SO-0002` with Bravo's own customer and price, and A's count is untouched.
5. **Identical "not found":** Bravo naming A's customer `C005` or product `P007` gets the same text as `C999` or `P999`, and the same empty page.

### The query check ([test/query-check.test.ts](test/query-check.test.ts))
It runs **the tools' real query functions** as the **owner**, which bypasses row-level security, after first asserting that `rolbypassrls` is true and that it can see more than Bravo's rows. Acting as Bravo, any query that doesn't filter on the company itself picks up A's rows. It covers:
- all 10 questions and all 5 comparisons;
- `describe_schema`'s counts;
- `list_orders` with three filter sets;
- the three `get_sales_summary` groupings;
- `create_order`'s customer and product lookups and its next order number, in a transaction that is always rolled back.

### The three planted bugs: which check catches which

| Planted bug (on `step-06-dev`, then removed) | Data matrix | Catalog check (`connector-role`) | Query check |
|---|---|---|---|
| **1. `WITH CHECK (true)`** on the `orders` policy (`alter policy`) | ✅ **caught**: A's insert of an order for Bravo was "saved" instead of "refused" (then rolled back) | ✅ **caught**: the `orders` policy no longer matched the rule | not its job (it bypasses policies) |
| **2. A query outside `forTenant`**: `list_orders` connected as the connector without setting a company | ✅ **caught**: the query saw **nothing**, because RLS fails closed. A's "141 orders" and Bravo's "1 order" checks failed: `orders: []` | not its job | passed: it calls the query functions directly |
| **3. A tool query with no `org_id`**: `list_orders`' two `WHERE org_id = $1` became `WHERE $1::text is not null` | ❌ **passed**: the connector is under RLS, so the policies still hid the other company's rows and every answer was right | not its job | ✅ **caught**: as Bravo, `list_orders` counted **424** orders (every company's on the branch) instead of 1 |

**Why the matrix can't see bug 3:** it tests what the database *returns*, and with the policies in place a missing filter changes nothing visible. The bug is still real, because the company filter is the first guard and the policy the second. The day a policy is wrong, or a query runs as a role with `BYPASSRLS` (like our owner), the missing filter leaks. Only a check that turns the policies **off** (runs as a bypassing role) and looks at what the queries do on their own can see it.

**Lesson:** no single check catches all three bugs, so all of them run every time.

**How each was planted and removed:**
- **Bug 1:** a scratch script ran `alter policy … with check (true)` on the dev endpoint only (it refused any other endpoint), then put 0008's rule back. The catalog check confirms the rule is back.
- **Bugs 2 and 3:** edits to a copy of `src/server.ts` and `src/orders.ts`, restored from backups afterwards. A search finds no "PLANTED" text left, and the files match the backups byte for byte.

**Tests (102 passing, typecheck clean),** both before planting the bugs and again after removing them. Afterwards only `demo-company` and the copied step 05 company are left on `step-06-dev`. The full suite now takes about 9 minutes, mostly the live matrix, which makes 26 tool calls per company.

## Deploying to production (prompt 7)

**Production branch `step-06` migrated.** `npm run db:migrate:step-06` applied `0007_order_author_and_idempotency.sql` and `0008_row_level_security.sql` (`0001` to `0006` were already there). A read-only check, logged in as `stockroom_app` exactly as Hyperdrive logs in, showed:
- the role has no `BYPASSRLS`;
- all 10 company tables have row-level security enabled **and** forced, each with the one `tenant_isolation` policy;
- with no company set, `orders` shows **0** rows (fails closed);
- as `demo-company` it shows 141 orders and 0 rows from any other company;
- `orders` has the new `created_by` and `idempotency_key` columns.

**Deployed `learn-mcp-step-06`** (Wrangler 4.171.0) with these bindings:
- `DB` → D1 `learn-mcp-step-06-auth`;
- `HYPERDRIVE` → `learn-mcp-step-06` (caching off);
- `BETTER_AUTH_URL`;
- the secret `BETTER_AUTH_SECRET`.

`BETTER_AUTH_SECRET` is a **new** random value, made for this Worker and never printed. It went in through `wrangler deploy --secrets-file` from a temporary file, deleted straight after. There is **no `DATABASE_URL` secret**: the Worker reaches Neon only through Hyperdrive and holds no connection string. `wrangler secret list` shows only `BETTER_AUTH_SECRET`.

> 🍽️ The waiter (Worker) never gets the key to the store room (the Neon password). He only knows the hatch (Hyperdrive), and the hatch knows the store-keeper (`stockroom_app`), who can only fetch what's on your table's slip.

**Smoke test:**
- `GET /` → 200;
- `/.well-known/oauth-protected-resource` names `…/mcp` on the step-06 URL;
- the auth server's issuer is `…/api/auth` on the step-06 URL;
- `POST /mcp` with no token → **401**, with a `WWW-Authenticate` header pointing at the step-06 metadata;
- the remote D1 database has the Better Auth tables (organization, member, OAuth and so on).

**My company on step-06:** orgId `d9BP…`, from the D1 query on `learn-mcp-step-06-auth`, because `whoami` doesn't return it.
- **Seeded** with `npm run db:seed:step-06 -- --org <orgId>`, after a `--dry-run` first.
- **Rows now on `step-06`:** 355 staging rows, 5 categories, 13 customers, 14 products, 143 orders and 371 order items. That's the demo's 141 orders and 368 items, plus the two orders made in the tests below: SO-0142 with 2 items (Claude) and SO-0143 with 1 item (ChatGPT).

**Client tests** (screenshots in this folder, email covered):

| What | Client | Result | Screenshot |
| --- | --- | --- | --- |
| Paging, page 1 | Claude | Orders 1–10 of 141, with a `next_cursor` | `claude-page1.png` |
| Paging, page 2 | Claude | Orders 11–20 of 141, using that cursor | `claude-page2.png` |
| `create_order` | Claude | Made **SO-0142** for C001, dated 2026-12-06 (UTC today), with `created_by` and the idempotency key stored | `claude.png` |
| Retry, same key, same items | Claude | Returned the same **SO-0142** (`replayed`); the total stayed at **142** orders, so no duplicate | `claude-idempotency.png` |
| Same key, different items | Claude | Refused with a clear error; nothing saved | `claude-idempotency-conflict.png` |
| The new order | ChatGPT | `list_orders` shows SO-0142 at the top: both clients see the same data | `chatgpt.png` |
| `create_order` | ChatGPT | Made **SO-0143** for C002: 1 × P001 at Rs 2,400, key `chatgpt-order-0001`. Its number follows Claude's SO-0142, because both clients write to the same company's orders | `chatgpt-create.png` |

A check from outside the server agrees. On `step-06`, SO-0142 and SO-0143 are the only orders in my company with a `created_by`. Each has its own idempotency key, both are dated 2026-12-06 (UTC), and SO-0143's line is stored at 240000 paisa (Rs 2,400), copied from P001's list price.

**Hyperdrive evidence** (`hyperdrive.png`):
- In the Cloudflare dashboard, `learn-mcp-step-06` is **Active**, and its origin is the `step-06` endpoint.
- It shows **50 queries today**: the tool calls above, all of which went through Hyperdrive.
- The Worker has no other way to reach Neon. Its only secret is `BETTER_AUTH_SECRET`, and it has no connection string, so every query above must have gone through the hatch.

### Known limitation: the default order date and retries
**What happens:** when `order_date` is left out, `create_order` uses **today in UTC**. A retry with the same `idempotency_key` is checked against the first order, comparing the customer and the lines. It compares the date **only if the retry names one**. So:
- **A retry that leaves the date out** returns the first order, even after UTC midnight. This is safe.
- **A retry that names a date** is the gap. Suppose the client fills in "today" itself, from its own clock or after UTC midnight. If that date differs from the stored one (say the first call stored 2026-12-06 and the retry sends 2026-12-07), the retry is **refused** as a different order. The refusal says "different customer, lines or date. Use a new key for a new order." No duplicate order is ever made, but a genuine retry fails, and the person has to look up the existing order.
- **Also:** "today in UTC" is not today in Pakistan between midnight and 05:00 PKT, so an order made then gets yesterday's date.

> 🍽️ Every slip gets stamped with the kitchen's clock (UTC), not the dining room's. If a waiter re-sends the same slip with his own watch's date written on it, and that date is different, the kitchen says "that's a different order".

**Not fixed in this step.** Two ways to fix it later:
- On a replay, ignore a named date when it is the server's "today" or the day after;
- or store a per-company time zone and use it for the default date.
Either one needs a test that fakes the clock across midnight.

## Reflection

- **What I learned:** Order management through MCP: how orders are managed by date, how each order gets its total (invoice), and how a new order is either added or rejected (for example, a reused idempotency key with different items).
- **What was hard, and how I got past it:** The testing phase was the hardest part (connection strings, Neon branches, checking every tool in Claude and ChatGPT). I got past it by testing one thing at a time and checking each result with screenshots before moving on.
- **What I will learn next on my own:** Real-time orders, by trying new live orders and seeing how the server handles them.
