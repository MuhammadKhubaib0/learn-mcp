# Step 05 notes: Relational databases and normal forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.khubaibxheikh296.workers.dev/mcp

**Defence video:** not needed for this step (milestones are steps 4, 8, 10, 15, 18 and 21).

## Setup

| What | Where |
|---|---|
| Worker | `learn-mcp-step-05` (its own Worker, so step 04 stays live for grading) |
| Auth database (D1) | `learn-mcp-step-05-auth`, its own database: a later auth change can't break step 04, and each Worker has its own token issuer anyway |
| Business database | Neon project `learn-mcp`, branch `step-05` (graded) and `step-05-dev` (experiments), both without auto-delete |
| Driver | `pg` (node-postgres) 8.23.1, recommended by Cloudflare; the same code works with Hyperdrive in step 06 |
| Migrations | `db/migrations/NNNN_name.sql`, applied by `scripts/migrate.ts` (`npm run db:migrate`, `db:status`, and `:step-05` variants) |

Connection strings live only in `.dev.vars` (dev branch: pooled `DATABASE_URL` for the Worker, direct `MIGRATION_DATABASE_URL` for migrations) and `.dev.vars.step-05` (graded branch, direct). Both are git-ignored. Every string uses `sslmode=verify-full`: in pg 8 `require` already means that, but pg 9 will weaken it, so we pin the strict check.

## The flat spreadsheet (migration 0001)

`staging.flat_sales`: the demo company's (`org_id = 'demo-company'`) sales from 2 December 2025 to 30 November 2026, **355 rows, 141 orders, 13 customers, 14 products**. One row per order line, with the customer's name, email and city and the product's name, category and price copied onto every row. `unit_price` and `quantity` are text, as a raw spreadsheet import would be.

## The three anomalies

The queries are in [`db/queries/anomalies.sql`](db/queries/anomalies.sql). Run them in the Neon SQL Editor on `step-05-dev`. Every block that changes data ends in `rollback`, so the table stays as migration 0001 left it.

### Update anomaly: one fact, many copies

**Example.** Madina Store moved from Lahore to Rawalpindi. Their city is written on all 51 of their rows, so "change the address" really means "change 51 rows", and someone changed only the newer ones.

**What the queries showed:**
- Madina Store has **two cities**, Lahore and Rawalpindi.
- Order **SO-0106** disagrees with itself: line 1 says Lahore, lines 2 to 4 say Rawalpindi.
- Fixing the one fact took an `UPDATE` of **39 rows**.
- The same drift happens to names ("Al-Noor Traders" and "Al Noor Traders", same email) and categories (Black Tea is "Beverages" on 20 rows and "Drinks" on 8).

### Insert anomaly: a fact can't exist without an unrelated fact

**Example.** Stockroom adds "Green Tea 25 bags" to the catalogue. Nobody has bought it yet, so there's no order number, date or customer to write on the row.

**What the query showed:** Postgres refused the insert with `null value in column "order_id" ... violates not-null constraint`. In this design, a product can only exist as part of a sale. The only other option would be inventing a fake order.

### Delete anomaly: removing one fact removes others

**Example.** Bismillah General Store cancels its only order, SO-0044. We only meant to remove an order.

**What the queries showed:** before the delete, 1 row knows about Bismillah and 1 row knows about Saffron 1g. After deleting that single row, both counts are **0**. The customer, their city and email, the product and its price are all gone, because that one row was the only place any of them was written.

### Also found (fixed in prompt 5)

- **First normal form (1NF) breaks.** 5 rows put several products in one cell, such as `'Sugar 1kg, Mineral Water 1.5L x6, Dishwash Liquid 1L'` with prices `'160, 540, 495'`. SQL can't total or join those cells without splitting them apart first.
- **Not an anomaly: price changes.** Cooking Oil went from 2650 to 2890 in July, and Sugar from 160 to 175 in April. Each row keeps the price actually paid, which is right. It becomes the "copy on purpose" (`unit_price_cents` on `order_items`) in prompt 5.

### A driver detail for prompt 6

`pg` turns a Postgres `date` into a JavaScript `Date` at local midnight. On a Pakistan-time machine (UTC+5), SO-0106's date `2026-09-05` showed up as `2026-09-04T19:00:00Z`, which reads as the day before. Asking Postgres for `order_date::text` gives the true range: `2025-12-02` to `2026-11-30`. The tools in prompt 6 must return dates as text (for example `order_date::text`), so the model never sees a shifted day.

## Normalizing: 1NF, 2NF, 3NF, one migration each

| Migration | What it does |
|---|---|
| `0002_flat_sales_company_key.sql` | Changes `flat_sales`' key from `row_no` to `(org_id, row_no)`. It's a new file because 0001 had already run: a schema change always goes in a new migration. |
| `0003_first_normal_form.sql` | 1NF: `staging.sales_1nf` |
| `0004_second_normal_form.sql` | 2NF: `staging.orders_2nf`, `products_2nf`, `order_lines_2nf` |
| `0005_third_normal_form.sql` | 3NF: `categories`, `customers`, `products`, `orders`, `order_items` (public schema) |

The staging tables stay, so each stage can still be queried and compared. The checks are in [`db/queries/normalized-checks.sql`](db/queries/normalized-checks.sql).

### First normal form (1NF): one value per cell

**Rule.** Every cell holds one value, and every row can be told apart by a key.

**Simple example.** A shopping slip that says "Rice, Sugar | 2400, 160 | 3, 10" in one box. You can't add up "2400, 160", so the slip gets one line per item.

**What broke it.**
- `product_name`, `category`, `unit_price` and `quantity` held lists in 5 rows.
- `unit_price` and `quantity` were text, so nothing stopped `'12 bags'`.

**The fix (0003).**
- `unnest()` splits the lists side by side into one row per product, so the 355 rows became **368 lines**.
- Prices become whole paisa (`unit_price_cents bigint`) and quantities become integers.
- The key is `(org_id, order_id, product_name)`.
- If a row's lists had different lengths, a `NOT NULL` would fail and the whole migration would roll back, so no half-right row can load.

### Second normal form (2NF): every fact depends on the whole key

**Rule.** In a table with a composite key, every other column depends on the whole key, not on part of it.

**Simple example.** In a register keyed by (order, product), the order date only needs the order. So it gets copied onto every product of that order, and one copy can drift.

**What broke it** (key `(org_id, order_id, product_name)`):
- `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on **the order**.
- `category` depends only on **the product**.
- Only `quantity` and `unit_price_cents` need the whole key.

**The fix (0004).** Each group moves to a table keyed by exactly what it depends on:
- `orders_2nf (org_id, order_id)`;
- `products_2nf (org_id, product_name)`;
- `order_lines_2nf (org_id, order_id, product_name)`, whose foreign keys include `org_id`.

One row per order can hold only one city, so the copies that disagreed needed a decision. The majority wins, using `mode()`:
- **SO-0106:** 3 lines said Rawalpindi and 1 said Lahore, so the order gets Rawalpindi.
- **Black Tea:** 20 rows said "Beverages" and 8 said "Drinks", so it gets "Beverages".

### Third normal form (3NF): nothing but the key

**Rule.** No column depends on another non-key column. Each fact is stored once, in the table it describes.

**Simple example.** An order points at a customer, and the customer has a city. If the city sits on the order, it really belongs to the customer, reached *through* the order. Madina Store's city was still copied onto **20 orders**.

**What broke it.**
- In `orders_2nf`, the dependency runs `order_id → customer_email → customer_name, customer_city`.
- In `products_2nf`, the category was free text. Strictly, a bare name isn't a 3NF violation. But a category is a thing of its own: it gets renamed, it can exist with no products, and it got typed two ways ("Drinks"). So it gets its own table.

**The fix (0005).** The final tables, with these cleaning rules written down as SQL:
- **Customer name:** the one used most often. A typo is noise, so "Al Noor Traders" becomes "Al-Noor Traders".
- **Customer city:** the one on the latest order. A city is a fact that changes, so Madina Store is now in Rawalpindi.
- **Product list price:** the price on its latest sale.

**Result** (demo company): 5 categories, 13 customers, 14 products, 141 orders, 368 order items. **Revenue per month is identical** in the spreadsheet and the normalized tables for all 12 months (check 1).

### The copy we keep on purpose: `order_items.unit_price_cents`

`products.list_price_cents` is **today's** price. `order_items.unit_price_cents` is the price **on the day of the sale**. They look like one fact, but they're two different facts.

Cooking Oil shows why (check 3): today's list price is 2890, yet 20 lines before July were paid at **2650** and 17 lines from July at **2890**. If revenue were computed from the list price, last year's sales would change every time the catalogue changes, and invoices would stop matching what customers actually paid.

Book lesson 19.5's rule for a copy fits: keep a copy only when it's a separate fact, or when the row needs it, and give it a rule. Here the rule is `CHECK (unit_price_cents > 0)`, and the value is set once, when the sale happens.

### The company in every key (book lesson 19.4)

- **Primary keys start with `org_id`:** `orders (org_id, order_id)`, `order_items (org_id, order_id, product_id)`, and so on.
- **Every foreign key includes `org_id`,** for example `orders (org_id, customer_id) → customers (org_id, customer_id)`. So a row can't point at another company's row: check 5a was refused with `Key (org_id, customer_id)=(some-other-company, C001) is not present`. Check 5b, a demo order using a product that really belongs to another company, was refused too.
- **The ids are short business codes, checked by patterns:** `C001`, `P001`, `CAT01`, `SO-0001`. People can read them, and the seed script can copy a company's rows to another company without renumbering, because `(your-org, C001)` and `(demo-company, C001)` are different rows.
- **Money is whole paisa in `bigint`,** as the book does, so totals add up exactly.
- **Naming:** the book's column is called `tenant_id`; this bootcamp calls it `org_id`, the company ID from step 04.

**Constraints, and the check that proves each one:**

| Kind | Where | Proven by |
|---|---|---|
| `NOT NULL` | every column | the 1NF load; any missing value stops the migration |
| `CHECK` | id patterns, `quantity between 1 and 100000`, prices `> 0`, email shape, name lengths, `order_date >= 2000-01-01` | 5d (quantity 0) and 5e (`order-1`) refused |
| `UNIQUE` | `(org_id, email)` on customers, `(org_id, name)` on products and categories | 5c (duplicate email) and 5f (a second "Beverages") refused |
| `FOREIGN KEY` | every link, including `org_id` | 5a and 5b refused |

### The anomalies, after normalizing (checks 4a to 4c, rolled back)

- **Update:** changing Madina's city is now an `UPDATE` of **1 row** (it was 39).
- **Insert:** "Green Tea 25 bags" can be added to `products` with no order. **1 row** inserted (it used to be refused).
- **Delete:** cancelling SO-0044 removes the order and its line. Bismillah General Store and Saffron 1g **are still there**. (`order_items` cascades from `orders`, and nothing else does.)

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK "company"
        text category_id PK "CAT01"
        text name "UNIQUE per company"
    }
    customers {
        text org_id PK "company"
        text customer_id PK "C001"
        text name
        text email "UNIQUE per company"
        text city
    }
    products {
        text org_id PK "company, FK"
        text product_id PK "P001"
        text name "UNIQUE per company"
        text category_id FK
        bigint list_price_cents "today's price"
    }
    orders {
        text org_id PK "company, FK"
        text order_id PK "SO-0001"
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK "company, FK"
        text order_id PK "FK"
        text product_id PK "FK"
        integer quantity "1 to 100000"
        bigint unit_price_cents "price paid then: copy on purpose"
    }
```

Every relationship line is a composite foreign key that includes `org_id`. For example, `orders (org_id, customer_id)` references `customers (org_id, customer_id)`.

### Seeding your own company

`scripts/seed.ts` copies the demo company's rows into your company: the spreadsheet, then categories, customers, products, orders and items, in one transaction. The ids stay the same and only `org_id` changes. Running it twice copies nothing the second time (`ON CONFLICT DO NOTHING`).

1. Find your company's ID (`orgId`) in the auth database of the server you'll test. Local and deployed auth databases give different IDs. For the deployed one:

   ```powershell
   npx.cmd wrangler d1 execute learn-mcp-step-05-auth --remote --command "select o.id, o.name, u.name as person from organization o join member m on m.organizationId = o.id join user u on u.id = m.userId"
   ```

   Drop `--remote` to read the local one. This query only reads, and shows each company with the people in it, so you can pick yours. (`whoami` isn't the way: its text line names the company but not its ID. The ID is only in its structured result, which the clients don't reliably show.)
2. Run one of these:
   - `npm run db:seed -- --org <orgId>` for the dev branch;
   - `npm run db:seed:step-05 -- --org <orgId>` for the graded branch.

   Add `--dry-run` to preview the copy and roll it back.

**Tested on dev:** a dry run copied 355, 5, 13, 14, 141 and 368 rows, then rolled back. A second copy inside one transaction added 0 customers. It refused a missing org ID, an SQL-looking value and `demo-company` itself.

### One fix made on the dev branch only

The 0005 comment first said Madina's city was on "15 orders"; check 2c showed 20. 0005 had only ever run on `step-05-dev`: it wasn't committed and the graded branch had never seen it. So I dropped its five tables and its `schema_migrations` row on dev, fixed the comment and re-applied it.

Once a migration is committed or has run on a branch someone relies on, it is never edited. A fix goes in a new file, as 0002 does for 0001.

## The three read-only tools (prompt 6)

The notes tools, the `note://` resources, the `summarize_notes` prompt and the `NOTES` KV binding are gone. `whoami` and `list_company_members` stay. All the sales tools are marked `readOnlyHint: true`, and every call runs inside `BEGIN READ ONLY` (src/db.ts).

| Tool | What the model passes | Where the SQL is |
|---|---|---|
| `describe_schema` | an optional `table`, from an enum of 6 | [src/schema-info.ts](src/schema-info.ts): reads Postgres's own catalog, so it can't drift from the migrations |
| `answer_business_question` | `question` (an enum of 10), optional `from` and `to` (`YYYY-MM-DD`), and `limit` (1 to 50) | [src/questions.ts](src/questions.ts) |
| `compare_designs` | `question` (an enum of 5) | [src/compare.ts](src/compare.ts) |

**The 10 questions:**
- `monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`;
- `average_order_value`, `repeat_customers`, `inactive_customers`, `products_not_sold`, `price_changes`.

**The 5 comparisons:**
- `monthly_revenue`, `revenue_by_category`, `customer_count`, `customer_cities`, `product_categories`.

**Rules every tool follows:**
- **No SQL from the model.** Inputs are strict and enum-only, so an extra field like `sql` is refused with "Unknown field(s): sql … never SQL". Values go in as `$1` to `$4` parameters, never pasted into the SQL.
- **Your company only.** The company comes from the verified token. Every query, and every join, matches on `org_id`.
- **Money is what was actually paid.** Totals add up `order_items.unit_price_cents`, the copy on purpose, never today's list price.
- **Dates are text (`'YYYY-MM-DD'`),** because `pg` would otherwise shift them by the time zone. Money comes as exact `_cents` plus a `_rupees` twin, and the text the model reads says "Rs 278,860".
- **Answers stay small:** ranked lists take a `limit` and report `truncated`, and comparison lists stop at 25 items.
- **Every answer includes `data_range`,** the company's first and last order dates. The demo data ends on 2026-11-30, so the model can turn "last month" into real dates.
- **A database problem becomes a clear tool error** that says nothing was changed. The real error goes only to the Worker logs.

**Connection drops.** Neon suspends an idle branch, and while it wakes up a new connection can be dropped ("Connection terminated unexpectedly"). A probe of 20 warm connections per string found 0 failures in 40 (about 0.9 s pooled, 1.1 s direct). But two runs right after idle periods failed, once even after one retry.

So `withReadOnlyDb` now tries to connect up to 3 times: immediately, after 0.25 s and after 1 s more. It retries connecting only, never a query. The final full test run had no drops, so the retry hasn't been exercised yet; watch the Worker logs for `neon connect failed`. Each call opens a new connection, about 1 s from Pakistan; Hyperdrive in step 06 keeps connections warm.

**Tests** (58 passing, typecheck clean, deploy bundle 816 KB gzipped):
- **`test/sales-queries.test.ts`** checks each query live, read-only, against the demo company:
  - all 10 questions run;
  - December's revenue is Rs 278,860;
  - `price_changes` finds Cooking Oil (2650 → 2890) and Sugar;
  - `products_not_sold` from April to November returns Saffron;
  - the comparisons show 14 vs 13 customers, Madina Store's two cities and Black Tea's two categories;
  - `describe_schema` shows `(org_id, order_id)` as the primary key.
- **`test/sales-tools.test.ts`** goes through `/mcp` with real tokens for two companies:
  - **Company A** gets a copy of the demo data and sees it;
  - **Company B** gets nothing and sees nothing through all three tools: no rows, zero counts, and "Madina" appears nowhere;
  - `sql`, unknown questions, impossible dates (`2026-02-30`) and backwards ranges are refused.

  The test writes to the dev branch only and deletes company A's rows afterwards. Checked: only `demo-company` is left.
- **Tenant isolation:** a new company sees none of another company's sales through any tool, and every query and foreign key includes `org_id`.

## Deployment (prompt 7)

1. **Migrated the graded branch.** `npm run db:migrate:step-05` applied 0001 to 0005 to the fresh `step-05` branch (endpoint `ep-mute-term-…`) with no errors. Then `db/queries/normalized-checks.sql` on that branch gave the same results as on dev: 5 categories, 13 customers, 14 products, 141 orders and 368 items, revenue matching in every month, and every constraint refusing its bad row.
2. **Set the secrets without printing or pasting them.** `wrangler deploy --secrets-file` read a file holding only the two names (`${BETTER_AUTH_SECRET}`, `${DATABASE_URL}`). The values lived only in that one PowerShell process's environment, and the file was deleted afterwards. So the very first version already had its secrets.
   - `BETTER_AUTH_SECRET`: new random bytes, not step 04's and not the local one.
   - `DATABASE_URL`: the `step-05` branch's **pooled** string. It was made from the direct string in `.dev.vars.step-05` by adding `-pooler` to the host, which is exactly how Neon's two strings differ, and it keeps `sslmode=verify-full`.

   `wrangler secret list` shows both as `secret_text`.
3. **Deployed `learn-mcp-step-05`,** version `f2ada3fb`. The only bindings are D1 (`learn-mcp-step-05-auth`), `BETTER_AUTH_URL` and the two secrets; there's no KV.

**Smoke test:**
- `GET /` answers with the hint line.
- The discovery documents name the step-05 URL as both resource and issuer.
- `/mcp` without a token answers **401** with `resource_metadata`.
- The consent page talks about sales data.

**Seeding your company (after signing in):**
1. Read your company's ID from the deployed auth database with the `wrangler d1 execute … --remote` query in [Seeding your own company](#seeding-your-own-company).
2. In this folder, preview the copy: `npm run db:seed:step-05 -- --org <orgId> --dry-run`.
3. Then run it for real: `npm run db:seed:step-05 -- --org <orgId>`.

ChatGPT signed in as the same user sees the same company, so it doesn't need its own seed.

## Testing in Claude and ChatGPT

I signed up on the deployed server (a new account and company, because step 05 has its own auth database), read the company ID with the D1 query above, and seeded it on the `step-05` branch. Every tool call below went through the live Worker to Neon, which proves the deployed `DATABASE_URL`.

| Screenshot | Client | What it shows |
|---|---|---|
| `claude.png` | Claude | `describe_schema`: the model explains the tables, their company-first keys and how they link |
| `claude-business.png` | Claude | `answer_business_question` with `best_customers` for November 2026: the top 3 customers and what each spent |
| `claude-compare.png` | Claude | `compare_designs` with `customer_cities`: why the spreadsheet gave Madina Store two cities |
| `chatgpt.png` | ChatGPT | the same top 3 customers for November |

**Both clients returned identical figures** for November 2026: Gulshan Traders Rs 86,760 (4 orders), Faisal Kiryana Rs 39,155 (3 orders) and Madina Store Rs 21,235 (1 order). That's expected, because the numbers come from fixed SQL on the server, not from the model; the model only chose the question (`best_customers`) and the dates (2026-11-01 to 2026-11-30). No email or other private detail appears in any screenshot.
