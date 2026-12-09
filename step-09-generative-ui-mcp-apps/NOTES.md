# Step 09 notes: Generative UI with MCP Apps

**Live MCP URL:** https://learn-mcp-step-09.khubaibxheikh296.workers.dev/mcp (first deployed 2026-12-09 as d9c933a2)

## Setup (prompt 1: copying step 08)

I copied step 08's source and config by following "Copying a step" in AGENTS.md:
- `src/`, `test/` (with the cross-tenant suite in `test/tenancy/`), `db/`, `migrations/`, `scripts/`, `policies/` and `evals/`;
- `package.json`, the lockfile, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `auth.schema.ts`, `.dev.vars.example`, `.npmrc` and `worker-configuration.d.ts`.

Not copied: README.md, NOTES.md, `.dev.vars`, `.dev.vars.step-08`, `.dev.vars.ai`, `node_modules/` and `.wrangler/`.

**Renamed:**
- `step-08` became `step-09` everywhere: the Worker, `BETTER_AUTH_URL`, the package, the server name and the npm scripts.
- Comments that record step 08's history still say "Step 08".
- The server version is now 0.9.0, and `compatibility_date` is 2026-12-08.

**Step 09's own resources** (none shared with step 08):

| Resource | Name / id | Status |
| --- | --- | --- |
| Worker | `learn-mcp-step-09` | not deployed yet |
| D1 sign-in database | `learn-mcp-step-09-auth` (`279911bd-…`) | created; auth migration applied |
| KV settings cache | `learn-mcp-step-09-settings` (`51b1d4d7…`) | created; id in `wrangler.jsonc` |
| Hyperdrive, shared tier | `learn-mcp-step-09` (`442342b2…`) | caching off |
| Hyperdrive, enterprise tier | `learn-mcp-step-09-enterprise` (`a125fcaa…`) | caching off |

**Neon branches** (I created them in the Neon console; all four have auto-delete set to Never):

| Project | Branch | Parent | Endpoint |
| --- | --- | --- | --- |
| learn-mcp | `step-09` (graded) | `step-08` | `ep-shy-resonance-biclfajz` |
| learn-mcp | `step-09-dev` (tests) | `step-09` | `ep-polished-hat-bi9txcdt` |
| learn-mcp-enterprise | `step-09` (graded) | `step-08` | `ep-bitter-sky-bik0ukd9` |
| learn-mcp-enterprise | `step-09-dev` (tests) | `step-09` | `ep-shiny-fog-bir9e1jg` |

Before using them, I checked all four endpoints. Each had:
- migrations 0001–0012 applied;
- the `stockroom_app` connector role, with a new password;
- pgvector 0.8.7;
- the same data as its parent.

I also checked the parents in the Neon console myself: both `step-09-dev` branches show `step-09` as their parent. In step 08 two branches came from the wrong parent; that didn't happen this time.

**Later (2026-12-09):** while making room for step 10, I deleted the learn-mcp `step-09-dev` branch by mistake. No deployed URL uses it: the live server reaches only the graded `step-09` branches through Hyperdrive, so `/mcp` is unaffected. Only local test runs of this step used it; to run them again, I would make a new `step-09-dev` from `step-09` and set a new connector password with `npm run db:connector`.

**CI:** `.github/workflows/step-09-retrieval.yml` is a copy of step 08's workflow, pointed at this folder. It adds a "Build widgets" step before the typecheck, and the typecheck covers both the server (`tsc`) and the widgets (`tsc -p widgets`).

## The first full test run, and what I changed

My first full run gave **5 failed and 188 passed**. All 5 timed out after `neon_connect_failed` ("Connection terminated unexpectedly") on the `step-09-dev` branch. Rerunning those 3 files without any change gave 46/46.

I investigated before changing anything, and approved two fixes (A and B) in the test helpers only (`test/owner-db.ts`, `test/tenancy/fixtures.ts`, `test/search-fixtures.ts`):
- **A.** The owner helpers wait up to 15 s to connect (it was 5 s), so a slow connect fails with its own message instead of a bare test timeout.
- **B.** They now log only real socket errors. They copy `src/db.ts`'s `closing` flag, so closing a client ourselves no longer logs "This socket has been closed".

I also measured 10 connects to `step-09-dev` from Node. The p90 was 1.12 s, so `src/db.ts` keeps its own 5 s limit. Its connect-failure log lines now also say which attempt failed and how long it took (`attempt`, `ms`).

## The widget build (prompt 3)

- **Build:** `npm run build:widgets` (`scripts/build-widgets.ts`) uses Vite, React 19 and `vite-plugin-singlefile`. It builds each folder in `widgets/` into one self-contained HTML file and writes them all into `src/widgets.generated.ts` (git-ignored). The server serves each file as a `ui://stockroom/<name>.html` resource with the MCP Apps MIME type.
- **Automatic rebuilds:** `predev`, `pretest`, `predeploy` and `typecheck` run the build first, so a stale screen can't be tested or deployed.
- **Build checks:** the build fails if any widget source uses `innerHTML`, `outerHTML`, `dangerouslySetInnerHTML`, `insertAdjacentHTML`, `document.write`, `eval(` or `new Function`. It also fails if a bundle loads anything from another origin, or is over **512 KB**.
  - The budget was 300 KB, but React plus the ext-apps client make about 450 KB minified (about 126 KB gzipped), so I approved 512 KB.
- **Standard APIs only:** the screens use `@modelcontextprotocol/ext-apps` (`useApp`, `useHostStyles`, `callServerTool`), never `window.openai` or anything Claude-only.
- **The hello screen**, linked to `whoami`, proved the pipeline.
- **A bug the preview caught:** I first used CSS `light-dark()` for the colours. The minifier rewrote it to follow the computer's dark-mode setting instead of the chat's theme, which gave pale text in a light chat on a dark-mode PC. The colours now follow the host's `data-theme`.

## The screens (prompts 4 and 5)

| Tool | Screen | What it does | Calls back |
| --- | --- | --- | --- |
| `whoami` | hello | who is signed in, the company, role and tier | nothing |
| `list_orders` | orders-table | one page of orders, with Next and Previous | `list_orders` (the next page) |
| `get_sales_summary` | sales-chart | the period's totals and a bar chart by month, product or customer; "everything else" as a grey bar; Show as table | nothing |
| `open_order_form` (new) | order-form | pick a customer, products and quantities, see list prices and an estimated total, Create order | `create_order` |

**How a screen calls a tool back through the host:**
1. The screen calls `app.callServerTool({ name, arguments })`.
2. It has no token and no network access of its own, so the host sends the call to the server on the signed-in user's connection.
3. The server checks the token, company, membership and role again, exactly as when the model calls the tool, and the host passes the result back to the screen.
4. After creating an order, the form calls `app.updateModelContext` so the model knows which order was made without starting a new chat turn.

**Tenant isolation:**
- A screen is static HTML, the same for every company. It holds no data, and all data arrives in tool results scoped to the token's company.
- The screens never send a company, a user or a price. The form sends only `customer_id`, `items` (product and quantity) and an `idempotency_key`.
- `create_order` refuses any other field, takes the company and user from the token, and copies each price from the database.

**Safety and size:**
- **Untrusted text:** names are rendered as React text, never as HTML. The preview fixtures use a customer and a product named `<img src=x onerror="window.__xss=1">`, and the preview shows them as plain characters.
- **Double submits:** the form makes one idempotency key per order and keeps it for retries. A timeout followed by a retry returns the same order (`replayed`), not a second one.
- **Payload:** a 50-row `list_orders` page is under 30 KB. `open_order_form` lists at most 200 customers and 200 products, with a count of the rest.
- **Hosts without screens** still get the full text answer plus `structuredContent`.

**A bug the preview caught in prompt 5:** the form was first a `<form>` with a submit handler. Inside the sandboxed iframe, without the `allow-forms` flag, the submit event never fires, so Create order did nothing. The button now calls `create()` directly.

**Local preview:** `npm run dev:widgets` opens `widgets/preview/`. It loads the BUILT screens and plays the host's part with ext-apps' `AppBridge`, using sample data. It flags any `<img>` element or script that comes from the hostile name, and logs every call a screen makes.

Fixtures:
- **orders:** first page, no match, no data, error.
- **hello:** one fixture.
- **sales:** by month, by product with "everything else", by customer, an empty period, no data, error.
- **form:** create succeeds, customer not found, database error, a timeout followed by a retry, no data, error.

I checked them all in light and dark. Every one showed 0 `<img>` elements and no script run.

## Letting the model choose (prompt 6)

The model sees only tool descriptions when it decides which tool to call, so the screen it shows depends on them. I rewrote five descriptions on the same pattern: when to pick this tool (with the user's likely words), what its screen shows, and which neighbour to pick instead.

| Tool | Pick it when… | Otherwise, it points to |
| --- | --- | --- |
| `list_orders` | the user wants to SEE individual orders, a list or a table | `get_sales_summary` for totals, `open_order_form` / `create_order` to create |
| `get_sales_summary` | totals and trends, top products or customers, any chart or graph of sales | `answer_business_question` for other questions, `list_orders` for single orders |
| `answer_business_question` | the other fixed questions (repeat or lapsed customers, unsold products, cities, categories, price changes); no screen, answer in words | `get_sales_summary` for a chart, `list_orders` for orders |
| `open_order_form` | the user wants to create an order but hasn't given the customer, every product and every quantity, or asks for a form | `create_order` when every detail is given |
| `create_order` | every detail is given | `open_order_form` when something is missing |

I added two more hints:
- The chart tells the model to keep its text short, because the screen already shows the rows.
- The table and the form tell the model not to fetch more pages, or create the order itself, when the user does that on the screen.

The three screen resources' descriptions now say what each screen shows. A new test in `widgets.test.ts` fails if a later edit drops one of these hand-offs.

**Test prompts.** Ask each one in a new chat, in Claude and in ChatGPT:

| # | Prompt | Should show | Should NOT show |
| --- | --- | --- | --- |
| 1 | Show me our most recent orders. | orders table (`list_orders`) | a chart |
| 2 | Show me every order customer C003 placed. | orders table, filtered to C003 | a chart, or a form |
| 3 | Chart our revenue by month. | sales chart by month (`get_sales_summary`) | a table of orders |
| 4 | Who are our top 5 customers by spend this year? | sales chart by customer, `limit` 5 | the orders table |
| 5 | I want to create a new order. | order form (`open_order_form`) | an order created without the form |
| 6 | Create an order for C002: 4 of P007 and 1 of P003. | no form: `create_order` runs directly, text answer | the order form |
| 7 | Which customers haven't ordered in the last 90 days? | **text only** (`answer_business_question`, inactive_customers) | any screen |
| 8 | What's the most discount I can give a new customer? | **text only**, with a citation (`search_sales_policy`) | any screen |

Prompt 6 asks before creating anything only if the client confirms a write. Either way, it must not open the form. I'll record what each client actually did in the test results at prompt 7.

## Test results so far

| When | What ran | Result |
| --- | --- | --- |
| prompt 3 | the 4 files the widget build touches | 35/35 passed |
| prompt 4 | `widgets.test.ts`, `orders-table.test.ts` | 11/11 passed |
| prompt 5 | `widgets.test.ts`, `order-form.test.ts`, `tenant.test.ts`, `data-matrix.test.ts` | 36 passed, 2 failed (see below) |
| prompt 5, rerun | `data-matrix.test.ts` on its own | 9/9 passed, then 9/9 again with every log line kept |
| prompt 5, after the form fix | `widgets.test.ts` | 5/5 passed |
| prompt 6 | `widgets.test.ts` (with the new description test) | 6/6 passed |
| prompt 7, full suite, every log line kept | all 22 files | 210 passed, 1 failed (see below); no connect, route or database errors |
| prompt 7, after the approved test change | `cross-tenant.test.ts` | 19/19 passed; no connect, route or database errors |

**The 2 failures in prompt 5.** "A, through every read tool" and "B, through every read tool" in `data-matrix.test.ts` both got HTTP 503:

```
{"code":-32001,"message":"The sales database can't be reached just now, so nothing was run. Try again in a minute."}
```

- **Where it comes from:** `resolveTenant` in `src/tenant.ts` returns that 503 when the company's database lookup (`routeFor`) fails. That lookup runs for every request before any tool runs, so no tool's own code ran for those calls.
- **What isn't known:** which call it was, and why the lookup failed. I filtered the log lines out of that run's output, so they are lost.
- **The logged rerun:**
  - It passed 9/9 with no `route_error` or `neon_connect_failed` lines.
  - `open_order_form` returned `ok` for both companies (1201 ms and 1130 ms).
  - The only `error` outcomes were the 4 `create_order` refusals the test expects.
- **Before the deploy:** the full suite runs once, with every log line kept, before the deploy at prompt 7.

**The five cross-tenant checks for the form** (`test/order-form.test.ts`, live on `step-09-dev`, all passing):
1. `open_order_form` lists only the caller's own customers and products.
2. Another company's customer ID gets word for word the same "not found" as an ID nobody has, and nothing is saved.
3. The same holds for another company's product ID.
4. An extra `org_id`, `orgId`, `company_id` or `user_id` is refused, and no order is saved in either company.
5. Prices come from the database, not the widget:
   - a price on a line, or a total, is refused;
   - when the list price changes after the form showed it, the order is charged the new price from the database.

A sixth test checks that a retry with the same idempotency key returns the same order instead of creating a second one.

`open_order_form` was also added to the cross-tenant read-tool matrix (`data-matrix.test.ts`) and to the every-tool refusal test (`tenant.test.ts`).

**The cross-tenant test that failed in the full run** (`cross-tenant.test.ts`, section 3) expected `resources/list` to be empty, as it was until step 08. Since prompt 3, the four screens are listed there. I missed this at prompt 3 because I ran only the files I thought each prompt touched, and left this one out. With approval, I changed the test in two places:
1. **`resources/list`** may now hold only `ui://stockroom/` screens with the MCP Apps MIME type. A's list must equal B's exactly, `noLeak` still runs on it, and templates and prompts must still be empty.
2. **A guessing B's URIs.** Since step 09, the SDK's "Resource not found" error repeats the URI the caller asked for, and here that URI contains B's company ID, which A put there itself. So:
   - the check blanks out A's own URI before looking for B's secrets;
   - every read must still fail with no result;
   - B's real URI and a URI of the same shape that never existed (random IDs) must give the same error code and message, apart from the echoed URI. So A can't learn whether B's resource exists.

## Deploy (prompt 7)

- **Before the deploy:** the full suite was green (all 22 files, with `cross-tenant.test.ts` rerun after the change above).
- **Checks first:**
  - `worker-configuration.d.ts` holds binding names and types only;
  - the remote D1 `learn-mcp-step-09-auth` had no migrations left to apply.
- **The secret:** `BETTER_AUTH_SECRET` is a new random 32-byte value. As in steps 07 and 08, it was written to a temporary file, passed with `wrangler deploy --secrets-file`, and the file was deleted. It was never printed, and `wrangler secret list` shows it as `secret_text`.
- **Version d9c933a2.** Bindings: SETTINGS (KV), DB (D1 `learn-mcp-step-09-auth`), HYPERDRIVE, HYPERDRIVE_ENTERPRISE, AI, and `EMBEDDINGS = "bge-m3"`.
- **The 401 check:** `POST /mcp` without a token returns **401** with `WWW-Authenticate: Bearer resource_metadata=…/.well-known/oauth-protected-resource/mcp`, and that document names `…/api/auth` as the authorization server.
- **Companies:** the deployed sign-in database starts with 0 companies. Company A (Claude) and Company B (ChatGPT) get new org IDs when they first sign in, and then their data is loaded.


## Companies on the deployed server

| | Company A | Company B |
| --- | --- | --- |
| Org ID | `f9zvDmtevarqs2SJaecPzK4N5EW9U1Dk` | `AFocsASuIungvzkAdbZDBpJBo932aS0Y` |
| Client | Claude | ChatGPT |
| Tier | shared (no catalog row) | **dedicated**, catalog row → `HYPERDRIVE_ENTERPRISE` |
| Database | shared `step-09` (ep-shy-resonance) | enterprise `step-09` (ep-bitter-sky) |
| Policies | `standard` | `premium` |
| Data loaded | 13 customers, 14 products, 141 orders, 16 rules, 14 searchable products | 13 customers, 14 products, 141 orders, 14 rules, 14 searchable products |

**Membership check** (deployed D1 `learn-mcp-step-09-auth`, read-only): 2 users, 2 companies, 0 invitations. Each company has one admin, and each user belongs to exactly one company.

**Order of loading:**
1. A: `seed.ts` and `embed.ts --policies standard`, on the shared `step-09` branch.
2. B: `seed.ts --from ENTERPRISE_MIGRATION_DATABASE_URL` and `embed.ts --policies premium`, on the enterprise `step-09` branch.
3. Only then, B's catalog row (`set-tier --tier dedicated --binding HYPERDRIVE_ENTERPRISE`), so B's data was in its own database before the catalog pointed there.

I ran the scripts with `node --env-file=.dev.vars.step-09` directly, not through `npm.cmd`.

**Check** (read-only, each company's rows on each graded branch): the shared branch has A's rows and 0 of B's; the enterprise branch has B's rows and 0 of A's.

## Live tests (d9c933a2)

I tested Company A in Claude and Company B in ChatGPT. Screenshots are in `screenshots/`.

| Prompt | Claude (A) | ChatGPT (B) | Screenshot |
| --- | --- | --- | --- |
| Show me our most recent orders. | `list_orders`, orders table | `list_orders`, orders table | `claude.png`, `chatgpt.png` |
| Chart our revenue by month. | `get_sales_summary`, chart by month | `get_sales_summary`, chart by month | `claude-chart.png`, `chatgpt-chart.png` |
| I want to create a new order. | `open_order_form`, form; created **SO-0142** from it (Al-Noor Traders C006, Rs 540) | `open_order_form`, form; created **SO-0142** from it (Khyber Cash & Carry C002, Rs 495) | `claude-form.png`, `chatgpt-form.png` |
| Which customers haven't ordered in the last 90 days? | text only, no screen | text only, no screen | `claude-text.png`, `chatgpt-text.png` |

**Why both companies show the same numbers:** both were seeded from the same demo company, so their tables, charts and totals match. That isn't a leak:
- the orders each company created from the form are different;
- each branch has 0 rows of the other company (checked after loading, and again below).

**Both orders are called SO-0142, and that's expected.** Order numbers run per company (the next number in that company's own orders), so each company's first new order after the demo's 141 is SO-0142.

**Read-only check of the two orders** (each company's rows on each graded branch, with its tenant set):

| Branch | Company A | Company B |
| --- | --- | --- |
| shared `step-09` (ep-shy-resonance) | 142 orders; SO-0142 = C006 Al-Noor Traders, 1 × P008 at Rs 540 | 0 rows |
| enterprise `step-09` (ep-bitter-sky) | 0 rows | 142 orders; SO-0142 = C002 Khyber Cash & Carry, 1 × P006 at Rs 495 |

- Each line's price equals the product's list price in that company's database, so the price came from the database, not the form.
- Both orders have `created_by` set (the signed-in user, from the token) and an `idempotency_key` (the one the form made).

**One thing to know about ChatGPT:**
- **What happened:** the text ChatGPT wrote under the form still said no order had been created, although SO-0142 was created from the form.
- **Why:** the model wrote that text when the form opened, before I pressed Create order. The form then created the order through the host, and the model's reply above it doesn't change.
- **Why that's expected:** the form tells the model about the new order with `updateModelContext`. Hosts pass that update on with the user's next message; it doesn't start a new reply. So the model only knows about the order from my next message on. This matches the tool description ("Opening the form saves nothing").

**Screenshots for the checklist:** `claude.png` and `chatgpt.png` are now in the step folder itself as well as in `screenshots/` (the same files). The other six are only in `screenshots/`.

## Reflection

I learned how MCP Apps work: the server ships a fixed screen as a ui:// resource, the tool's metadata points to it, and the widget calls tools back only through the host with my token, so the company always comes from the token, never from the widget. The hard part was that tests kept timing out on slow Neon connections, and the local preview caught two real bugs (pale text in light mode and a Create order button that did nothing in the sandbox); I got past them by checking logs and testing in a preview host before the real clients. Next I want to learn how to let the model build screens from approved parts safely, which comes in step 19.
