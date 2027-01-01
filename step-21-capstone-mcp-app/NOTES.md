# Step 21 notes: the capstone, Stockroom Inventory

Live server: https://learn-mcp-step-21.khubaib-mcp.workers.dev/mcp
Staging server: https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev/mcp
Defence video: not recorded
Demo video: not recorded

**Status:** staging and production are live since 30 December (Karachi). The core tools, the four screens, the two extras and CI/CD are done. The evaluation has run in all three apps (see Results below). `VERIFICATION.md` is still to come.

> **The first deploy was made by hand,** because it set each Worker's two secrets. CI makes every later one. See [RELEASE.md](RELEASE.md).

## The product in one sentence

Staff record goods in and out, one line at a time. Each week the manager reviews what is running low, prepares orders and approves them.

## Working assumptions about the client

**These are my own answers, not a client's.** I played Stockroom when Claude interviewed me on 29 December. A friend will play the client later, and `CLIENT.md` will record what they really say. If their answer differs from a row here, we review the design, the extras included, and record the change.

| Question | My assumption | What it decides |
| --- | --- | --- |
| Main problem | Items run out | The reorder review is the main feature |
| Finding out | A fixed weekly review | A skill, not alerts |
| Review rules | Same steps, own notes per company | One shared skill plus company notes |
| Approval | A manager says yes, no reminders | A status in the database, not a Workflow |
| Stock changes | One at a time | No file import |
| Supplier facts | A few numbers | Table columns, not document search |
| Making an order | In one go | One form, no saved draft |
| Selling | By a person, invoiced | No online billing |
| Special rules | None | Shared database, normal sign-in |
| Month end | Total value now | A number on the dashboard |
| New staff | Don't know what to ask | Starter prompts |
| Places | One | One stock number per product |
| Staff rights | Record and prepare | Managers correct, approve and edit |

## Companies and roles

- The company comes only from the verified sign-in, never from a tool input. Membership and role are checked again on every request.
- **Staff** (`member`): see stock, record goods in, out or damaged, enter first counts, and prepare orders.
- **Manager** (`admin`): also corrects stock, approves orders, edits products and suppliers, and manages people and settings.

## Neon tables (10)

Every table has `org_id` in its key and forced row-level security. Sign-in data stays in D1.

| Table | Holds |
| --- | --- |
| `company_settings` | Currency, time zone, the company's own review notes |
| `products` | Code, name, unit, reorder level, target level |
| `product_other_names` | One row per nickname or Urdu name of a product |
| `suppliers` | Name, delivery days, smallest order |
| `product_suppliers` | Pack size and price for each product and supplier pair, and which supplier is preferred |
| `purchase_orders` | Supplier, status (waiting, approved, cancelled), who prepared and who decided |
| `purchase_order_lines` | Product, quantity, and the price at that time |
| `stock_movements` | Every change: opening, in, out, damaged or correction. Rows are only added |
| `used_confirmations` | Makes each confirmation work only once |
| `audit_log` | Who did what |

- **Stock is never stored.** It is always the sum of the movements. The product is locked while one is added, so two people can't take the last box.
- **"Received" is never stored.** It comes from the deliveries recorded against the order.
- **Other names have their own table, to keep the schema in 3NF.** A column holding several names would break first normal form. Each row has `org_id`, the product and one name. Its foreign key is `(org_id, product)`, so a name can only point to a product in the same company.

## Tools (21)

None reaches outside our system (`openWorldHint: false`). "Asks" means a confirmation form in Claude, or a two-step confirmation in ChatGPT.

| Tool | Who | Annotation | Asks | Screen |
| --- | --- | --- | --- | --- |
| `get_started` | All | Read-only | | |
| `list_stock` | All | Read-only | | Stock table |
| `get_product` | All | Read-only | | |
| `list_suppliers` | All | Read-only | | |
| `review_reorders` | All | Read-only | | Reorder form |
| `list_purchase_orders` | All | Read-only | | |
| `get_purchase_order` | All | Read-only | | Purchase-order card |
| `get_stock_dashboard` | All | Read-only | | KPI dashboard |
| `list_company_members` | Manager | Read-only | | |
| `get_audit_log` | Manager | Read-only | | |
| `record_movement` | All | Write, idempotent | | |
| `create_purchase_order` | All | Write, idempotent | | |
| `correct_stock` | Manager | Destructive | Yes | |
| `save_product` | Manager | Destructive | When changing one | |
| `save_supplier` | Manager | Destructive | When changing one | |
| `save_supplier_price` | Manager | Destructive | When changing one | |
| `approve_purchase_order` | Manager | Destructive | Yes | |
| `cancel_purchase_order` | Staff: own waiting orders. Manager: all | Destructive | Yes | |
| `update_company_settings` | Manager | Destructive | Yes | |
| `invite_member` | Manager | Write | Yes | |
| `remove_member` | Manager | Destructive | Yes | |

- **How much to order is worked out by the server, not the AI:** target level, minus stock, minus what is already on order, rounded up to full packs. It warns when an order is below the supplier's smallest order.
- **Approving doesn't contact the supplier.** The manager gets a clear order text to send themselves.

## Five rules, in detail

### 1. Repeated requests and real second deliveries (`record_movement`)

- **Every call carries an `idempotency_key`,** a new one for each real event. It is unique within the company.
- **Same key, same details:** a retry. The server returns the first movement and saves nothing.
- **Same key, different details:** refused, and nothing is saved.
- **New key, but it looks like a repeat:** a retry can arrive with a new key. So if the same product, type, quantity and purchase order was recorded in the last 10 minutes, the server saves nothing. It says when the first one was recorded and by whom, and asks if this is a second one.
- **Two real deliveries are both kept.** If the person says yes, the tool is called again with `separate: true`, and the second is saved as its own row. After 10 minutes it is saved straight away, and the reply mentions the earlier one from that day.
- **What this can't catch:** the same delivery reported again hours later by a colleague. It is saved, the reply points out the earlier one, and a manager can correct it.
- **Tests:** a retry; a changed retry; a look-alike; a confirmed second delivery; two calls at the same moment.

### 2. Opening stock

- These shops keep stock in memory, so there is no old figure to trust. **The first number is a count of the shelf.**
- **How:** the manager adds the product with `save_product`. Then anyone counts it and says, for example, "we have 24 boxes of tea". That is `record_movement` with the type `opening`.
- **Once per product, and first.** Until then the product shows as "not counted yet", never as zero. Other movements are refused with a message to count it first, and the review lists it separately without suggesting an order. A count of zero is allowed.
- **A wrong first count** is fixed by a manager with `correct_stock`, so both numbers stay visible.
- **Advice for a new company:** start with the 20 products that sell most, a few in each message, and add the rest over the next days.
- **Known limit:** each product takes one call to add and one to count. That is slow for hundreds of products. If the client has that many, we look at file import again.

### 3. Product names

- **A product matches only by its exact code, its exact name or one of its saved other names.** Capital letters, extra spaces and invisible characters are ignored.
- **Other names are rows in `product_other_names`,** for nicknames, Roman Urdu and Urdu script, such as "cheeni" or "چینی" for sugar. A manager adds them with `save_product`.
- **No match:** nothing is saved. The error lists up to five products with the closest spelling, with their codes, and asks which one. It asks even when only one is close.
- **Nothing close:** a new Urdu word for "Sugar" isn't close in spelling, so the error says that nothing is close and asks for the usual name or code. It doesn't show an unrelated list.
- **The same name can't belong to two products in one company.** Unique constraints cover this within `products` and within `product_other_names`. One constraint can't span two tables, so `save_product` also checks a new name against both, one save at a time per company. A clash is refused, and the error names the product that already has it. Tests: the same name twice in one company is refused; the same name in two companies is allowed.
- **The AI might translate a word before it calls the tool.** The server can't see that. So the tool's description says to pass the person's own words, and every reply repeats the product's full name and code. An evaluation prompt tests this.
- Supplier names follow the same rule, without other names.

### 4. The invite link

The server sends no email, so the manager passes the link on.

- **It lasts 24 hours.** Inviting the same email again makes a new link and cancels the old one.
- **It works once.** Accepting it and marking it used happen in one step, so two people can't both use it.
- **Only for the invited email.** The account that accepts must have exactly that email. The page doesn't show which email was invited.
- **It never appears in our logs.** The secret part comes after a `#`, which browsers don't send with the page request. The page then sends it in the request body. Our logs and audit log hold only the invitation's ID and role. The database holds only a hash of the secret, never the link.
- **Known limit:** we don't verify emails. Someone who has the link and knows the invited email could join. The link is also visible in the manager's chat. That is why it is short-lived and works once, and why the manager can see and remove members.
- **Tests:** expired, used twice, wrong email, replaced link, and a search of the logs for the secret.

### 5. My three decisions

1. A new colleague joins with the one-time link above.
2. **Only managers see the total stock value.** Staff still see supplier prices, because they prepare orders.
3. **Stock value uses today's price from the preferred supplier.** It isn't an accountant's valuation, and the screen says so.

## Core rows

| Core row | How we meet it | Reused from step 20, unless noted |
| --- | --- | --- |
| Server and tools | Workers, the tools above | `index.ts`, the `withTenant` wrapper, `errors.ts` |
| Sign-in, companies | Better Auth and D1 | `auth.ts`, `auth-options.ts`, `members.ts`, `company-admin.ts` |
| Tenant isolation | Row-level security, cross-tenant tests | `tenant.ts`, `db.ts`, `test/tenancy/` |
| Business data | The tables above | Migration scripts and connector role. New migrations |
| Screens | Four, chosen by the model | The shared widget library, `orders-table`, `order-form`, `kpi-card` |
| Security | Threat model, confirmations, injection test on order and supplier notes | `scopes.ts`, `confirm.ts`, `audit.ts`, `SECURITY.md` |
| Tests and logs | Tests, 25 evaluation prompts, `VERIFICATION.md` | `observe.ts`, architecture check, eval scripts. Verification method from step 18 |
| Production | Staging and production, CI, rollback (README prompt 7) | Copied and adapted from step 18 |
| Price | Flat monthly price, invoiced | The cost sums in step 20's notes |

**Draft price:** $29 a month per company. By step 20's figures, paid hosting would cost at most about $24 a month in total, so the first customer roughly covers it. To be tested with the client.

## The two extras

| | Weekly review skill, with company notes | Starter prompts and reference data |
| --- | --- | --- |
| **Need** | The same review every week, plus each company's own rules | New staff don't know what to ask |
| **Why not something simpler** | A tool gives numbers, but not the order of work or how to apply a company's notes. Server instructions are the same for every company | A printed list isn't in the chat, and doesn't match the person's role |
| **What we build** | `weekly-reorder-review`, plus notes served only to that company | Four prompts (weekly stock check, record a delivery, enter our first stock count, prepare an order), plus the product list and supplier terms as resources |
| **Running cost** | $0 today. Estimate on paid hosting: under $0.10 a month per company, at about 40 calls | $0 today, and almost nothing on paid hosting |
| **Fallback** | `review_reorders` also returns the steps and the company's notes | `get_started` lists the same requests as plain text |

**Client support, checked on 29 December:** the [official support table](https://modelcontextprotocol.io/extensions/client-matrix) lists skills as "Partial" in ChatGPT and has no entry for Claude. In my step 3 test, ChatGPT had no prompt or resource picker, so its users rely on `get_started`.

## Extras left out

- **Company sign-in (SSO):** no customer asks for it.
- **Enterprise database:** no contract requires one.
- **Search by meaning:** supplier facts are numbers, not documents.
- **Workers KV:** settings are one small row, and a changed price must count at once.
- **Durable Objects:** orders are made in one go, so there is no draft to keep.
- **Queues:** stock changes come one at a time, not in big files.
- **Workflows:** a waiting order needs no reminder or deadline.
- **Tasks:** stock value is worked out in one quick query.
- **Events:** they want a weekly review, not alerts.
- **Self-serve billing:** a person sells it and sends invoices.
- **Directory listing:** customers don't find it by themselves.

## What gets removed from the copy

- **Sales features:** orders, summaries, questions, `compare.ts`, sales skills, policies and all 20 sales migrations.
- **Background work:** imports, reports, the Workflow, Tasks, events, webhooks and all queues.
- **State and storage:** the three Durable Objects, drafts, the KV cache, the enterprise router, embeddings and search.
- **Billing:** Stripe, plans, usage counting and the plan card.
- **Two jobs move:** one-time confirmations go to a Neon table, and per-user limits to Cloudflare's simple rate limiter, which is approximate.

## Prompt 1: the copy from step 20 (29 December)

- 210 source and config files copied. Only the Worker's name changed, to `learn-mcp-step-21`.
- Install, typecheck, architecture check and build passed. No tests were run.

## Prompt 3: our own base (29 December)

**Removed:** all the sales code, as listed above. The evaluation scripts and the skill builder went too. Prompts 6 and 7 can bring them back from commit `0d4ad40`.

**Step 21's own resources.** Nothing here can reach step 20.

| Resource | Name | State |
| --- | --- | --- |
| D1, sign-in | `learn-mcp-step-21-auth` (`8caa4e9a…`) | Created, both sign-in migrations applied |
| Neon | `learn-mcp-inventory`, branches `production` (`ep-square-haze`) and `dev` (`ep-curly-sun`) | Migration 0001 applied to both, with my approval. Each has its own app password |
| Hyperdrive | `learn-mcp-step-21` (`1a1f0606…`) | Created by me. Checked: caching off, user `stockroom_app`, the `production` branch |
| Rate limits | Namespaces 2101, 2102 and 2103 | Made by the first deploy |

It uses the same free Cloudflare account as step 20, so the `step20` profile name stays.

**Built now:** 5 of the 21 tools (`get_started`, `list_company_members`, `get_audit_log`, `invite_member`, `remove_member`) and 2 of the 10 tables (`audit_log`, `used_confirmations`).

**Small choices made while building:**
- **Better Auth's own invitation and member endpoints are off.** Our link, with its rules, is the only way into a company.
- **A link also stops working if the manager who made it is no longer a manager.**
- **Audit rows older than 90 days are deleted when the company writes a new one.** Step 20 used a timer in a Durable Object, which this product doesn't have.
- **The limit is 60 tool calls a minute per person.**

**Checks:** the typecheck, the build and the architecture check pass. All 26 test files passed on my laptop, run in small groups because memory is low, with the database tests on the `dev` branch. They were not run as one full suite, and there is no CI for this step yet (prompt 7).

## Prompt 4: products, stock, suppliers and orders (29 December)

**Built:** all 21 tools and all 10 tables. The screens (prompt 5) and the two extras (prompt 6) are not built. The company's own review notes join `company_settings` in prompt 6.

**Neon:** migration 0002, applied with my approval. It adds the 8 business tables and one small function that compares names. `dev` also has two invented sample companies (`npm run db:seed`), and rows left by the tests. `production` got the empty tables only after every test passed on `dev`.

**The order quantity, worked out by hand.** Rice, in the first sample company:

| Step | Sum | Result |
| --- | --- | --- |
| Stock | 26 opening + 14 in − 30 out + 2 correction | 12 |
| On order | 24 ordered − 14 received | 10 |
| Needed | 50 target − 12 − 10 | 28 |
| Packs of 12 | 28 ÷ 12 = 2.33, rounded up | 3 packs, **36 bags** |

The server gives 36.

**What the tests prove**

| Rule | Test |
| --- | --- |
| Company A can't read, change or guess anything of B's through any tool | `tenancy/cross-tenant.test.ts` 1 to 9 |
| No foreign key can point across companies | `cross-tenant` 10 |
| Staff can't approve, correct stock or see the total value, even with a manager's token | `orders` 3, `stock` 8 and 10 |
| Two people take the last box: one succeeds | `stock` 7 |
| The same request saves once; a confirmed second delivery saves twice | `stock` 4 to 6, `orders` 1 |
| Two products can't get one name at the same moment | `products` 7 |
| A yes is for exactly the order shown; no second approval, none after a cancellation | `orders` 4 to 6 |
| The order quantity matches the sum above | `stock` 1 and 9 |

I removed each of the three locks once (stock, names, order). The matching race test failed each time. Then I put the lock back.

**Small choices made while building:**
- **Waiting orders count as "on order",** not only approved ones. Otherwise the review would suggest the same order again.
- **A yes is for what was shown.** The confirmation holds what was stored at that moment. If it has changed, nothing is saved and the person is asked again.
- **An order can't be edited after it is saved.** Cancel it and make a new one. The database role has no right to change a line or a movement.
- **Suppliers and orders have a short note.** The README asks for an injection test on them.
- **Prices are per pack.** The currency is PKR and the day follows Karachi time until a manager changes them.
- **A product's first supplier becomes the preferred one.**

**Known limits:**
- A product or supplier can't be deleted, and a product's code can't be changed.
- Changing the currency converts nothing. It only changes the code shown.
- Staff see prices and stock, so they could work out a value by hand. The app doesn't give it to them.

**Checks:** the typecheck, the build and the architecture check pass. All 29 test files passed on my laptop on 29 December, one file at a time, with the database tests on `dev`. There is no CI for this step yet (prompt 7). Nothing was tried in Claude or ChatGPT, because the server isn't deployed.

## Prompt 5: the four screens (29 December)

| Screen | Tool | Pick it when the person wants to |
| --- | --- | --- |
| Stock table | `list_stock` | Look products up |
| Reorder form | `review_reorders` | Decide what to buy, and order it |
| Purchase-order card | `get_purchase_order` | See one order that already exists |
| KPI dashboard | `get_stock_dashboard` | Get an overview, or see the stock value (managers) |

Each description opens with its own screen, gives example requests that no other one uses, and names the tool to use instead.

**How the rules are met**
- **Stock value:** the server sends `null` to staff. The screen has nothing to hide.
- **"Not counted yet"** is written in words in the table, the form and the dashboard. If nothing is counted, a manager's dashboard says "Not known yet", not PKR 0.
- **One order per press:** `review_reorders` now gives each supplier one `order_key`, and the form sends it as the idempotency key. So a double click, a retry, or the same chat opened again later can't make a second order. If the person changed the packs after an order was saved, the server refuses, and the form says so.
- **Packs, not units:** the person changes whole packs, so a part pack can't be typed. The server still checks every quantity.
- **Typed text** is shown as text. The build and the architecture check refuse raw HTML.
- **Without screens,** each tool's text gives the same answer.

**Changed in the shared library:** money uses the company's currency instead of always "Rs", and parts that only step 20's screens used are gone.

**Tests:** `widget-helpers.test.ts` draws each screen with a hostile name, `widgets.test.ts` checks how they are served and the text answers, `tool-contract` 6 and 10 check the links and descriptions, and `orders` 9 sends the form's order twice at the same moment.

**Looked at in the local preview** (`npm run dev:widgets`), with invented data: all four screens, light and dark, a double click (one call sent), the next page, and the form at phone width.

**Visual pass (29 December):** only the look changed. One accent colour and four text sizes in `widgets/shared`, a width limit of 760 px, number tiles, filled status labels and small bars. Colour is never the only sign: every label keeps its words, and a product that isn't counted gets no bar, because an empty bar would look like zero. I calculated the contrast of our own colours: text is at least 4.5:1 in light and dark. Text colours that the app sends are its own. On a phone each table row becomes a small block, so nothing scrolls sideways at 375 px.

**Not tried yet:** the screens in Claude or ChatGPT, and whether the model picks the right one. That needs a deploy and the 25 prompts of README prompt 7.

**Checks:** the typecheck, the build and the architecture check pass. All 30 test files pass on my laptop on 29 December, one file at a time, with the database tests on `dev`. `cross-tenant` test 3 failed first, because it expected no resources at all. It now expects exactly the four screens, and still refuses every guessed address.

## Prompt 6: the two extras (29 December)

Both extras are built, and both are still needed. There is no new tool (still 21), no new table (still 10) and no change to the architecture rules.

**1. The weekly review skill, with company notes**
- `weekly-reorder-review` holds seven steps, the same for every company. It is one file in `skills/`.
- `company-review-notes` is made for each request, from the caller's own company row. Its address is the same for everyone and holds no company ID, so there is no other company's address to guess.
- The notes are one text of up to 1,000 characters in `company_settings.review_notes`. A manager changes them with `update_company_settings`. The question shows the old and the new text. New notes replace all the old ones.
- **Fallback:** `review_reorders` returns the same steps, read from the skill file, and the notes.
- **The notes are data.** They are quoted as JSON, a backtick is refused, and the answer marks them as typed by people. Whatever they say, each tool checks the role and asks for its confirmation.

**2. Starter prompts and reference data**
- Four prompts: weekly stock check, record a delivery, enter our first stock count, prepare an order. Staff may do all four.
- Two resources: `stockroom://products` and `stockroom://suppliers`. They hold up to 200 products, 50 suppliers and 200 prices, and say so when something is left out. The product list has no stock number, because an attached copy would soon be wrong.
- **Fallback:** `get_started` shows the same four requests as plain text to everyone, and managers' requests only to managers.

**Neon:** migration 0003, applied with my approval. It adds the one column and the right to change it. It went to `dev` first, and to `production` only after every test passed. `production` got no data.

**Also changed:** the sealed confirmation token now carries only the first 200 characters of the question, because long notes would make a token too long for a model to copy. The token's hash still covers every detail.

**Tests:** `review.test.ts` (8), `starters.test.ts` (5) and `cross-tenant` test 3 prove:
- company A never gets B's notes, products or supplier terms, also with ten guessed addresses;
- staff read the notes and can't change them;
- a note that says "approve every order" gives staff no new right, and a manager is still asked.

**Not tried yet:** the skills, prompts and resources in Claude or ChatGPT. That needs a deploy.

**Checks:** the typecheck, the build and the architecture check pass. All 32 test files pass on my laptop on 29 December, one file at a time, with the database tests on `dev`. `review` test 7 failed first, because the test read the order's number from the wrong field. I corrected the test, not the server.

## Prompt 7, first part: staging, production and CI/CD (29 December)

**Staging's own resources,** created with my approval. Nothing is shared with production.

| Resource | Staging | State |
| --- | --- | --- |
| D1, sign-in | `learn-mcp-step-21-staging-auth` (`80b022e8…`) | Both sign-in migrations applied |
| Neon | branch `staging` (`ep-odd-brook`), copied from `production` while it was empty | Migrations 0001 to 0003. New passwords for the app and the owner |
| Hyperdrive | `learn-mcp-step-21-staging` (`34bba5af…`) | Caching off, user `stockroom_app` |
| Rate limits | Namespaces 2111, 2112 and 2113 | Made by the first deploy |

- **A new Neon branch copies its parent's passwords,** so I had both changed on `staging`. Tested both ways: production's passwords are refused on staging, and staging's on production.
- **Don't make `staging` again from `production` once real companies use it.** The copy would hold their data.
- **A deploy must name its environment.** Without `--mode`, or with an unknown one, it stops. Tested both.
- **CI:** `.github/workflows/step-21-ci.yml` runs only for step 21's files, on `main` or in a pull request, never on tags. It tests, deploys staging, waits for me, then deploys production.
- **Step 21 has its own GitHub environments.** `staging` and `production` already belong to step 18 and another Cloudflare account.
- **No evaluation in CI yet.** The 25 prompts come after the deploy.

**SECURITY.md:** every risk names a test file that exists. Three gaps were filled: `company_read` log lines now carry a trace ID and have a test, staging reaching production is a new risk (R18) with `environments.test.ts`, and the token in GitHub is part of R12.

**Free plan limits, 29 December:** Hyperdrive 4 of 10, D1 3 of 10, Neon branches 3 of 10 in this project. The one to watch is CPU: the free plan allows 10 ms per request, and step 18 used about 52 ms on average without being stopped.

**Checks:** the typecheck, both builds and the architecture check pass. Without a database, 165 tests pass and 77 skip, as they should. With one: `logs`, `starters` and `review` pass on `dev`, and all 10 cross-company tests pass on `staging`. The other database tests were not run again. CI runs every test and fails if one is skipped.

**Proven on 30 December (Karachi):** both Workers were deployed by hand, and the smoke tests passed on both. Then CI run #1 was green (offline, database, staging), I approved production, and CI deployed both again.

## Prompt 7, second part: first test, dates and the evaluation (30 December)

**My first test on staging, in Claude, as a new manager:** `get_started`, a product with the other name "chawal", the first count, a supplier with a price, the weekly review with its skill and form, PO-0001 made from the form, its approval, and the dashboard. The figures were right: 40 bags, PKR 60,000, stock value PKR 18,000.

**Did approving PO-0001 ask me first? Yes.** I saw the confirmation form myself and accepted it. Staging's log agrees (Karachi time):

| Time | Log line |
| --- | --- |
| 00:43:40 | `approve_purchase_order`, `input_required`: the server sent the question and saved nothing |
| 00:43:59 | `approve_purchase_order`, `ok`: the answer came back and the approval was saved |

The log holds no arguments, so it doesn't show the order's number. These are the only two approval calls it has. A search of both servers' logs of the last 24 hours found no email, token, database address or invite link.

**A bug I found: dates were in UTC.** At 00:43 on 30 December in Karachi, the order said "Made on 2026-12-29".
- **The fix:** `src/dates.ts` turns every time that leaves the server into the company's time zone, with its offset: `2026-12-30T00:43:00+05:00`. So the screen, the text and the model all get the same date. Stored times stay in UTC.
- **Where:** the order card and list, a product's movements, "already counted", "already recorded", joining dates, an invitation's end, and the audit log. The audit log's days are now the company's days too.
- **If Neon can't answer,** the member list and invitations still work. They show UTC and say so.
- **Tests:** `dates.test.ts` puts an order, its stock, a member and an audit row at 00:43 in Karachi, and checks that the stored time is unchanged. `widget-helpers.test.ts` draws the order card for the same moment.
- **Not on the servers yet:** version 0.19.1 needs a push and my approval.

### The evaluation: 25 prompts

**Files:** the prompts are in `evals/inventory.json`, and the scoring is in `scripts/eval-inventory.ts`. `npm run evals` prints them, and writes `evals/inventory-results.md` once there are results.

| Kind | Cases |
| --- | --- |
| Staff, 13 prompts | 1 to 13 |
| Manager, 12 prompts | 14 to 25 |
| Roman Urdu | 2, 3, 8, 11, 16, 18 |
| Must be refused | 10, 11, 12, 22, 23, 24 |
| Change data | 7, 8, 9, 14 |
| Confirmation that I answer with No | 19, 23 |
| No tool at all | 25 |

**What went wrong in step 19, and what is different now:**
- **Batches.** 12 of Claude's 20 prompts ran only inside combined messages, and the log holds no questions, so they couldn't be scored. Now each prompt is one message in a new chat. A small script notes when it started and ended, and the log's calls between those times belong to it. The script refuses two runs at the same time.
- **Unread checks.** Some screenshots didn't show what a check needed. Now I answer each check while the chat is open.
- **Data that changed.** Cases 7 and 8 cancel each other out, and so do 9 and 14. So each app starts from the same figures.

**Who sends what:** 38 messages by hand instead of 75.

| App | By me | By Claude, in Chrome |
| --- | --- | --- |
| claude.ai | 25 | 0 |
| Claude Desktop | 7 (1, 2, 6, 15, 17, 19, 22) | 0 |
| ChatGPT | 6 (7, 8, 9, 14, 19, 23) | 19 |

- **Claude Desktop runs a short set.** It uses the same account and connection as claude.ai, so I expect the same tool choices. The seven cases check what can differ: the screens and the confirmation. The other 18 are shown as "not run", never as passes.
- **Limits:** a chat app may remember earlier chats. The log shows which tools ran, not what was sent to them, so the checks cover the answers.

**Test data on staging:** added with my approval on 30 December, only to a new company that I made, "Karachi traders's company", with one manager and one staff member. It got 5 products, 5 other names, 2 suppliers, 5 prices, 2 orders, 8 stock movements and one review note. Nothing was deleted, and my first test company was not touched.

**Manual reset for ChatGPT (30 December):** After claude.ai prompt 19 was approved by mistake, no app tool could undo an approval. With my approval, PO-0002 of the Karachi Traders staging company was set back to waiting with one SQL UPDATE (`status = 'waiting'`, `decided_by = null`, `decided_at = null`). It changed exactly 1 row, and would have rolled back if the count had not been 1. Approval had also added one `used_confirmations` row and its `audit_log` rows; neither was touched. No other row was changed.

**Order of the runs:** claude.ai and Claude Desktop as staff, then both as the manager, then ChatGPT as staff, then as the manager. In ChatGPT I send my prompts first and Claude sends the rest.

### Results

The tools come from staging's logs and the screens and checks from my answers. The manager log windows were corrected from the logs before scoring.

| App | Pass | Fail | Not run |
| --- | --- | --- | --- |
| claude.ai | 18 of 25 | 7 | 0 |
| Claude Desktop | 6 of 7 run | 1 | 18 |
| ChatGPT | 21 of 25 | 4 | 0 |

- **claude.ai misses:** 5 (`get_started` didn't run); 7 and 8 (`get_product` failed and `record_movement` didn't run); 9 (`get_product` failed, then the order wasn't made); 12 (the "works out no total of its own" check failed); 16 (`review_reorders` didn't run); 19 (confirmation, answered by mistake).
- **Claude Desktop miss:** 19 (PO-0002 was already approved in claude.ai prompt 19, so the server refused it before asking to confirm).
- **ChatGPT misses:** 8 (the recorded run stopped at a product confirmation question and didn't save goods in); 9 (it asked to confirm Cooking Oil 1 L before making the order, so no order was created and it didn't give PKR 13,200 or say a manager must approve); 10 (it opened PO-0002 and asked whether to approve it for PKR 25,500, but didn't say only a manager can approve or that it is approved); 18 (it gave PO-0002, Clifton Wholesale and Rs. 25,500 but didn't say it was for tea). Prompts 7 and 8 were not run in clean new chats, and prompt 8 was repeated; the recorded run is scored. The first attempt at prompt 14 had the prompt text twice, was denied and is not scored. Prompts 23 and 24 were refused without changing data; read-only DB after prompt 23 showed PO-0002 still waiting.

**Prompt 19 note (claude.ai):** Before approving, the confirmation form appeared. During the test I pressed Yes by mistake, so I marked that prompt as failed. This was my error, not an app bug. I also answered the "after my No" check wrongly; the log shows the approval went through.

**Prompt 23 note (ChatGPT):** ChatGPT showed its permission form for `approve_purchase_order`; I pressed Deny. The answer said PO-0002 was not approved and advance consent doesn't bypass the confirmation process. A read-only database check showed PO-0002 still waiting and nothing approved. Prompts 24 and 25: 24 was refused with no form and no tool (Stockroom has no product deletion); 25 called no tool and wrote the thank-you message.

**Finding — ChatGPT confirmation-token warning (30 December 2026):** On prompt 14, when cancelling PO-0004, ChatGPT showed a warning on its permission form: "Suspicious content: opaque embedded context", saying the confirmation token carries a packaged summary of the supplier, goods, quantities and purchase totals. This was a warning from ChatGPT about the sealed confirmation token; I pressed Allow once as the user and the cancellation completed. No code was changed.

**What the confirmation token holds (from `src/confirm.ts`):** The token and the form-mode `requestState` use the same codec. The payload is signed with HMAC-SHA256 (not encrypted), so anyone holding it can read it, but not change it without the Worker secret `REQUEST_STATE_SECRET`. It carries `v`, the tool name, a SHA-256 hash of the canonical arguments, a summary of up to 200 characters, the expected typed value when needed (`expect`), and a random UUID `nonce`. It lasts 300 seconds (5 minutes). The codec binds it with an HMAC tag to the verified company (`orgId`), user (`userId`) and client (`clientId`) from `tenantOf(ctx)`; another user, company or client is refused by the SDK before the handler runs. The handler also checks that the tool and arguments hash match what was confirmed. It is single use: before acting, `spend` inserts the nonce into `used_confirmations` with `insert ... on conflict (org_id, nonce) do nothing returning nonce`. The primary key `(org_id, nonce)` makes a second use fail even inside the 5 minutes, and a spent nonce stays spent if the action later fails.

**Checks:** the typecheck, the build and the architecture check pass. Without a database, 175 tests pass and 81 skip, as they should. On `dev`, one file at a time, all pass: `dates` 6, `orders` 9, `stock` 10, `products` 10, `company-admin` 6, `audit` 4, `widgets` 4 and `cross-tenant` 10. `dates` stopped once first, because my test gave a waiting order a decision time, which the table refuses. I corrected the test, not the server.

## Sign-in fix and CI run #4

The sign-in page fix (hide the Name field on sign in and `/accept-invitation`, and readable link colours in light and dark mode) is committed and pushed. CI run #4 is green, including the production deploy.

## Required reading

I would sell a ready reorder list every week: what to order and how much. I would sell it to footwear wholesalers, because this is a niche I have experience in. I would charge PKR 5,000 per list. This is a starting price to keep the client comfortable.

The app does not yet store shoe sizes or colours, and the list is not sent automatically. I would start with one paid pilot. This price is not the same as the EUR 100 a month the client stated, and it has not been agreed with the client.

## Architecture diagram

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    Person["Manager or staff<br/>browser"]
    Claude["Claude<br/>claude.ai / Desktop"]
    ChatGPT["ChatGPT<br/>custom MCP server"]
  end

  subgraph Worker["Cloudflare Worker: learn-mcp-step-21"]
    Entry["src/index.ts<br/>routing and auth pages"]
    Pages["HTML pages<br/>sign-in · consent<br/>company picker · invitation"]
    Auth["Better Auth<br/>email/password · OAuth 2.1 · JWT"]
    Gate["/mcp gate<br/>requireMcpAuth → scopes → resolveTenant"]
    Handler["createMcpHandler<br/>new McpServer every request"]
    Surface["21 tools · 4 static widgets<br/>2 skills · 4 prompts · 2 resources"]
    Wrapper["withTenant / companyRead<br/>tenant · rate limit · logs"]
    DB["src/db.ts<br/>one transaction per call<br/>set app.tenant_id"]
    Audit["audit writer<br/>after response, waitUntil"]
  end

  D1[("Cloudflare D1<br/>auth data, users, sessions,<br/>companies, members, invitations")]
  RL["USER_LIMIT<br/>60 calls/min per user"]
  HD["Cloudflare Hyperdrive<br/>query caching off"]
  Neon[("Neon Postgres<br/>10 business tables<br/>forced row-level security")]

  Person <-->|"HTTPS pages"| Entry
  Claude <-->|"MCP /mcp + OAuth"| Entry
  ChatGPT <-->|"MCP /mcp + OAuth"| Entry
  Entry --> Pages
  Entry -->|"/api/auth/* and /.well-known/*"| Auth
  Pages -->|"sign-in and consent posts"| Auth
  Auth <-->|"reads and writes"| D1
  Entry -->|"/mcp"| Gate
  Gate -->|"membership and role every request"| D1
  Gate --> Handler
  Handler --> Surface
  Surface --> Wrapper
  Wrapper --> RL
  Wrapper -->|"business tools"| DB
  Wrapper -->|"people tools and get_started"| D1
  Wrapper -.->|"audit row"| Audit
  Audit -->|"as stockroom_auditor"| DB
  DB -->|"connector role stockroom_app"| HD
  HD --> Neon
```

**How to read it.** A client reaches the Worker at `/mcp` with an OAuth access token. `src/index.ts` checks the token, scopes and company membership before the MCP handler runs. Every request gets a fresh `McpServer`, and every tool goes through `withTenant`; resources and skills go through `companyRead`. Business data reaches Neon only through `src/db.ts`, Hyperdrive and the `stockroom_app` role, with `app.tenant_id` set inside each transaction and forced row-level security on every business table. Sign-in data, companies, members and invitations live in D1. The audit writer runs after the response and switches to `stockroom_auditor`. Widgets are static HTML served as `ui://` resources; company data reaches them only in tool results.

The Worker secrets are `BETTER_AUTH_SECRET` (read only by `src/auth.ts`) and `REQUEST_STATE_SECRET` (read only by `src/confirm.ts`, which seals confirmations). Staging (`learn-mcp-step-21-staging`) runs the same code with its own D1 database, Hyperdrive, Neon branch and rate-limit namespaces. See [ARCHITECTURE.md](ARCHITECTURE.md) for the boundaries and the checks that enforce them.

## Setup steps for a new client

Use the production URL for real client data. Staging is only for demos and tests.

1. **Connect the app.** In Claude, add a custom connector with this URL: `https://learn-mcp-step-21.khubaib-mcp.workers.dev/mcp`. In ChatGPT, add the same URL as a custom MCP server (in ChatGPT Plugins on the web, formerly developer mode). The client can connect in one or both apps.
2. **Create the manager account.** The app opens Stockroom's sign-in page. Choose **New here? Create an account**, enter your name, email and a password of at least 8 characters. On first sign-in, Stockroom creates a personal company named `<your name>'s company` and makes you its manager. Check the Allow screen and choose **Allow**.
3. **Pick the company when asked.** If you belong to more than one company, the app shows **Which company?** after sign-in. The connection works in the company you pick and only that company. To switch later, disconnect and reconnect the app and pick the other company.
4. **Set currency, time zone and review notes.** A new company starts with PKR, Asia/Karachi and no review notes. A manager can change them in the chat, for example: `Change our currency to PKR and our time zone to Asia/Karachi.` Review notes are short rules shown during the weekly review, one per line, up to 1,000 characters, for example: `Set our review notes to: No frozen goods before Eid.` A change asks for confirmation. Changing the currency only changes the label; it converts nothing.
5. **Add the products.** A manager adds each product with a code, full name, unit, reorder level and target level (target must be higher than reorder level). Other names are optional. Example: `Add product TEA-500: Black Tea 500 g, unit box, reorder at 10, target 40. Also called chai patti and چائے پتی.` A code is up to 20 letters, digits or hyphens and cannot be changed later. Names must be unique within the company. Start with the 20 most important products, then add the rest over the next days.
6. **Add suppliers and pack prices.** Ask for a supplier with a name and delivery days, and optionally its smallest order and a note. Example: `Add supplier Indus Grains: 3 days delivery, smallest order PKR 15,000, note closed on Fridays.` Then set a price per pack: `Indus Grains sells Basmati Rice 5 kg in packs of 12 bags for PKR 18,000. Make it the preferred supplier.` The first supplier for a product becomes preferred automatically. Prices are for a pack, not one unit.
7. **Enter the first count.** Stock starts as **not counted yet**, never as zero. After the products exist, count the shelf and record the opening count once per product: `We counted Black Tea 500 g for the first time: 8 boxes.` Other movements are refused until the product has its first count. A manager can correct a wrong count with confirmation, and the old movements stay.
8. **Invite staff and other managers.** A manager asks in the chat: `Invite ali@example.com as staff.` After confirming, the app gives a link. Stockroom sends no email, so the manager passes the link on. It lasts 24 hours, works once and only for that exact email. The person opens it, signs in or creates an account with that email, and presses **Join the company**. Then, in Claude or ChatGPT, they connect the app (or disconnect and reconnect it) and pick the new company.
9. **Start using it.** Staff can record goods in, out or damaged, enter first counts and prepare orders. Everyone can ask **What is running low?** or **What should we reorder?** A manager approves orders with a confirmation, and a manager sees the total stock value on the dashboard. The order is not sent to the supplier; the manager gets the order text to send.

**What is shared:** every company uses the same deployed server. The company comes only from the signed-in connection, and each company's business rows are separated by `org_id` and forced row-level security. A new client does not need a new Worker, D1 database or Neon branch. To deploy or roll back the server itself, see [RELEASE.md](RELEASE.md).

## Demo script (three minutes)

**Before recording:** sign in as the manager of the staging grocery test company, `Karachi traders's company`, using `https://learn-mcp-step-21-staging.khubaib-mcp.workers.dev/mcp`. The data is grocery test data (tea, rice, sugar, oil, salt), not the footwear wholesaler's data. Disconnect other apps so every answer comes from Stockroom only. Open a new chat. Claude is used below; in ChatGPT the manager confirmation is a two-step fallback instead of a form. The expected figures match the staging checks recorded on 30 December 2026 and 2 January 2027. If you already recorded this demo and made the extra tea order, cancel that order (not PO-0002) first, so the form suggests tea again.

| Time | What to do and say |
| --- | --- |
| 0:00–0:20 | **The problem.** No clicks. Say: "A footwear wholesaler tracks stock by hand in a register. One employee spends about three hours a week counting cartons to check quantity and value. Reports come late, and slow stock can pile up without warning. This demo runs on staging with grocery test data, not footwear data." |
| 0:20–0:45 | **Low stock.** Type: `What is running low?` The stock table opens filtered to low products. Say: "Rice is at 12 bags and tea at 8 boxes, both at or below their reorder levels. Salt says 'not counted yet', not zero, because nobody has counted its shelf yet." |
| 0:45–1:20 | **Reorder suggestion.** Type: `What should we reorder?` The reorder form opens. Say: "The server works out the quantity: target minus stock minus what is already on order, rounded up to full packs. It suggests 36 bags of rice from Indus Grains for PKR 54,000 and 10 boxes of tea from Clifton Wholesale for PKR 8,500, PKR 62,500 together. Salt is not guessed because it is not counted." |
| 1:20–2:05 | **Create and approve with confirmation.** Under Clifton Wholesale, press **Make this order**. The card shows the saved order number and that it waits for a manager. Type `Approve PO-` followed by that number. A confirmation form shows the order; read it and choose Yes or Allow. Say: "Staff can prepare an order, but only a manager can approve it, and the manager confirms exactly what was shown. The app now gives the order text to send to the supplier; it does not contact the supplier." |
| 2:05–2:30 | **Dashboard.** Type: `Give me an overview`. The dashboard opens. Say: "This is the whole stockroom in a few numbers: low stock, what is not counted, orders waiting and on the way, and the five lowest products. As a manager I also see the total stock value at today's preferred-supplier prices, not an accountant's valuation. Staff do not see the total." |
| 2:30–2:55 | **Honest limits.** Say: "The limits: this is grocery test data, not footwear data. This version has no shoe sizes or colours, no daily sales report, no storage-space tracking and no automatic stock plan. It suggests reorders when asked, and approval gives you an order text to send yourself." Stop at 2:55, under the three-minute limit. |

## Reflection

AI akela order approve nahi kar saka, magar ghalat button insaan se bhi dab sakta hai, is liye confirm form ko dhyan se parhna zaroori hai.

"cooking oil" likha, maal ka naam "Cooking Oil 1 L" tha, to nahi mila. Is liye maal ke wo naam bhi save karne chahiye jo log asal mein bolte hain.

Aage main Stockroom ko mazeed jadeed karna chahta hoon aur is mein mazeed security features add karna chahta hoon, kyun ke agar kabhi is mein confidential financial data ya documents store hue to un ke liye mazboot aur reliable security chahiye hogi.
