# Step 19 notes: Generative UI, an intent-driven sales dashboard

**Live server:** https://learn-mcp-step-19.kmtmf54mvm.workers.dev/mcp

## Prompt 1: the copy from step 18 (27 December)

**One deployed environment,** `learn-mcp-step-19`, as in step 17. Step 18's staging and production modes, CI deploy jobs, eval gate, rollback scripts, oracle check and release documents stay in step 18.

| Resource | Step 19's own |
| --- | --- |
| D1 (sign-in) | `learn-mcp-step-19-auth` (`7cf39acd…`), auth migration applied |
| KV (settings) | `learn-mcp-step-19-settings` (`6ee21c9c…`) |
| Queues | `learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` |
| Rate-limit namespaces | 1901, 1902 |
| Neon | a `step-19` branch from `step-18-production` in learn-mcp-2 (shared) and learn-mcp-enterprise-2 (dedicated), auto-delete Never |
| Hyperdrive | `learn-mcp-step-19` (`d015dd71…`, `ep-lively-unit`) and `learn-mcp-step-19-enterprise` (`3062b999…`, `ep-rapid-cell`): each connects as `stockroom_app`, caching off |

**Checks on the copy:** typecheck clean; architecture check passed; retrieval question set passed; offline tests 20 files, 94 passed, 52 skipped.

**The skipped tests need a database.** Step 19 has no dev branch (learn-mcp-2 has no room for one), so they run in CI, on a throwaway Postgres (`.github/workflows/step-19-checks.yml`). They are proven only once that run has passed.

**Old rows:** the `step-19` branches carry step 18's companies. Their IDs aren't in step 19's sign-in database, so no step 19 token can reach them. Nothing was deleted.

**Limits after step 19:** Hyperdrive is at 10 of 10, so step 20 needs room made first.

## Prompt 3: the widget library (27 December)

Every screen is now built from one set of shared parts (`widgets/shared/library.tsx` and `library.css`): Screen, Heading, KpiCards, DataTable, BarChart and Field.

| Library widget | Screen | Opened by |
| --- | --- | --- |
| KPI card | `kpi-card` (new) | `answer_business_question`, `view_draft`, `get_import_status` (linked in prompt 4) |
| Table | `orders-table` | `list_orders` |
| Chart | `sales-chart` | `get_sales_summary` |
| Form | `order-form` | `open_order_form` |
| Report | `task-status` | `get_report_status`, `generate_sales_report` |

- **Same behaviour:** I compared the old and new builds in the local preview, in 50 states (light and dark, paging, table view, creating an order, errors). Text, layout and colours are the same. The one difference is the report: its headline numbers are slightly larger, to match the chart's, and its bars take the chart's rounded end.
- **Text, never HTML:** a customer or product named `<img src=x onerror=...>` showed as those characters in the preview, with no image and no script run.
- **The KPI card's description** in `src/widgets.ts` is mine, added with prompt 4.
- **Checks:** typecheck clean, architecture check passed, offline tests 99 passed and 52 skipped (they need a database and run in CI).

## Prompt 4: each intent gets its widgets (27 December)

- **KPI card linked** to `answer_business_question`, `view_draft` and `get_import_status`. Their data and checks are unchanged; only their descriptions and the screen link changed. No new tool: still 30.
- **Quarters:** `monthly-sales-review` 1.1.0 reads `fiscal_year_start_month` with `get_company_settings`, works out the exact dates, and shows the quarter and the one before. Without company settings it uses calendar quarters and says so.
- **Forecasts:** the server has none. The skill and `get_sales_summary`'s description both say to show actual sales, say there is no forecast, and never estimate. ChatGPT may not load skills, so the description has to say it too.
- **Tenant isolation:** no input was added. The company comes only from the verified token, and drafts and imports are still read by company and person.
- **Eval set:** cases 6, 14 and 18 now expect the KPI card.
- **Not proven yet:** which tool Claude and ChatGPT really pick. That is prompt 5's evaluation, after the deploy.

## First deploy (26 December, 20:58 UTC; 27 December in Karachi)

- **Released:** commit `2fcc2f8`, after a green "step-19 checks" run on it. That run was also the first proof of the updated `widgets.test.ts` and `skills.test.ts`. Version `d459cdbe-8622-40ae-ac84-4438009ad240`.
- **How:** `cf deploy --provision=false --profile step16 --secrets-file .dev.vars.deploy`. The temporary file held only the two secrets and was deleted straight after.
- **Smoke test:** 6 of 6. `/mcp` without a token gives 401, and the metadata names step 19's own URL and the three scopes.
- **Resources:** both secrets are set, all four queues have their consumer, the Workflow and both Durable Objects were created. Steps 16, 17 and 18 still answer 401 as before.
- **First calls:** `whoami` was right in both clients (see the next section).

## Test companies and data (27 December)

| | Company A | Company B |
| --- | --- | --- |
| Owner | owner-a+step19@example.com (admin), claude.ai | owner-b+step19@example.com (admin), ChatGPT |
| Company ID | `UCRww5KYUOkNMEAxYV6BaCHWBVti0823` | `3Qcv1b3E3wr3wEK1Ilgd6VBy6bR4OlXG` |
| Tier and database | shared (learn-mcp-2 `step-19`) | dedicated (learn-mcp-enterprise-2 `step-19`) |
| Policies | standard: 3 documents, 16 passages | premium: 3 documents, 14 passages |

- **Both companies have the same name,** "Khubaib's company", so I found each ID by the owner's email, never by name.
- **Before:** 0 rows for both in every table except the audit log (A 1, B 2: `whoami`, and ChatGPT's `events/list`). I left those three as they are.
- **Loaded for each:** 5 categories, 13 customers, 14 products, 141 orders, 368 order items and 355 `staging.flat_sales` rows. The policy load deleted 0 rows. B was set to dedicated only after its data was in.
- **After:** A's data is only in the shared database and B's only in the enterprise one. In the shared database B has just its catalog row and its two early audit rows. Other companies' counts didn't change in either database. All 30 passages and all 28 product descriptions have `bge-m3` embeddings.
- **Permissions:** both clients were granted `stockroom:read`, `stockroom:write` and `stockroom:admin`.

## Prompt 5: the evaluation (27 December)

- **The set:** 20 prompts in `evals/dashboard.json`, approved before any was run. `npm run evals:dashboard` scores what was seen (`evals/dashboard-results.json`) into `evals/dashboard-results.md`. It calls no model, and it refuses a second run of the same prompt.
- **ChatGPT, company B, all 20:** 17 pass, 1 partial, 2 fail.
- **Claude, company A:** 8 prompts have a run alone: 7 pass (1, 4, 8, 11, 17, 19, 20) and 1 is unchecked (6).
  - **Case 6:** the log shows three `get_sales_summary` calls and `list_orders`, as the skill asks. The screenshot stops at the first chart, so the October comparison and the drivers weren't seen.
  - **The other 12 are "batched" and not scored** (2, 3, 5, 7, 9, 10, 12 to 16, 18). By my mistake they ran only inside three combined messages: cases 2 to 7, then 9, 10, 12, 13, 14 and 15, then 16 to 20. The model saw several questions at once, so they can't be compared with ChatGPT's single runs.
  - **Cases 4, 6, 17, 19 and 20 were asked twice,** first in a batch, then alone in a new chat. The run alone is scored.
  - **What the log can't show:** it has no questions or dates, so it can't match a call in a batch to its prompt. It also has one `answer_business_question` call (18:42 or 18:43 UTC) that I can't match to a run.
- **So the two totals can't be compared:** 20 single runs in ChatGPT, 8 in Claude.
- **Misses in ChatGPT, not fixed or rerun:**
  - 1 (partial): last quarter without the quarter before.
  - 6 (fail): the November review had no orders table and no October comparison.
  - 17 (fail): "How much did we sell in November?" opened the sales chart, not the KPI card. The figure was right. Both tool descriptions claim this question.
- **Passes with something to fix:**
  - 8: it also opened the order form, which nobody asked for. The rules don't count an extra read-only screen as a miss.
  - 10: only the draft had a card. With no imports, `get_import_status` returns an error, so it has nothing to show.
  - 15: its first sentence gave a wrong total, which it corrected lower down. The card shows the number of cities, not the total.
- **In cases 6 and 10 ChatGPT showed one screen,** although several tools with a screen ran.
- **An extra order in B:** I pressed Create order by mistake in the form from case 8. It made SO-0142 (C010, 1 x P014, Rs 1,350, 26 December) and I kept it. The log has `create_order` at 21:22:43 UTC, 7 seconds after the model's last call, and the form itself shows the new order. The log line doesn't say who made a call. B's 2026 figures include it: 130 orders and Rs 3,242,385.

## Prompt 6: where generative UI worked, and where a fixed screen is better

**It worked well when the question varied:**
- **One sentence replaced a menu.** In ChatGPT, "top five products", "best customers" and "month by month" each opened the same sales chart with the right grouping and dates. Nobody had to find a page or set a filter.
- **The screen fitted the answer.** Claude opened a KPI card for "How much did we sell in November?" and the sales chart for last quarter.
- **A skill could combine screens.** For the November review, Claude loaded the skill and called the tools for charts and the orders table.
- **It could say no.** Both clients said there is no forecast and gave no number, and neither showed another company's sales. A fixed dashboard can't answer a question it has no page for.

**A fixed screen would have been better when the result must be the same every time, or changes data:**
- **Creating an order.** For "Start an order for C003", ChatGPT filled the draft and also opened the order form, which nobody asked for. I pressed Create order in it by mistake and made a real order, SO-0142. A fixed order page opens only when the user goes there, and a review step before Create order would have caught my click.
- **A repeated review.** Claude followed the monthly review skill. ChatGPT gave no October comparison and no orders table, and probably never loaded the skill. A review done every month should have the same parts each time, so one fixed report screen suits it better.
- **One common figure.** "How much did we sell in November?" opened a KPI card in Claude and a sales chart in ChatGPT. The figure was the same (Rs 183,080). Our descriptions overlap: `get_sales_summary` claims "totals" and `answer_business_question` claims "one figure". A fixed tile would always look the same.
- **Several things at once.** ChatGPT showed one screen even when several tools ran. A fixed dashboard can always show the import status and the draft side by side.

**My rule from this step:** let the model choose the screen for questions that only read data and differ each time. Use a fixed screen for changes to data and for reports people repeat.

**Limit:** this is one run per prompt, with 12 Claude prompts not comparable. It shows what can happen, not how often.

## Known issues (recorded, not fixed)

- **Case 1, ChatGPT:** "last quarter" came without the quarter before it.
- **Case 6, ChatGPT:** the November review had no October comparison and no orders table.
- **Case 17, ChatGPT:** the sales chart opened instead of the KPI card, because two tool descriptions overlap.
- **Case 8, ChatGPT:** the order form opened uninvited.
- **Order form:** Create order has no review step, which is how SO-0142 was made.
- **Case 10, both clients:** with no imports, `get_import_status` returns an error, so there is no import card and Claude shows "Failed".
- **Case 15, ChatGPT:** the text gave a wrong total first, because the city card shows no total.
- **Case 4:** "since September" started on 1 September in ChatGPT and 1 October in Claude.
- **Several screens, ChatGPT:** only one was shown when several tools ran (cases 6 and 10).
- **Claude evaluation:** 12 prompts have no run alone, and case 6 is unchecked.

## Screenshots

| File | Request | Screen |
| --- | --- | --- |
| `claude.png` | How did we do last quarter? | Sales chart |
| `claude-2.png` | Which customers haven't ordered since September? | KPI card |
| `chatgpt.png` | How did we do last quarter? | Sales chart |
| `chatgpt-2.png` | Which customers haven't ordered since September? | KPI card |

## Reflection

1. Seekha: Model ko kaise pata chalta hai ke kaun si screen kholni hai.
2. Mushkil: Evaluation, jisme har sawal ko dekhna tha, aur ye bhi dekhna tha ke CI kis mein laal ho raha hai. Hal: CI ka laal step khol kar error dekha, wajah samajh kar dobara chalaya. Ahem sawal alag alag chat mein chalaye.
3. Aage: Main khud se isse behtar banane ki koshish karunga.
