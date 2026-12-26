# Step 19 notes: Generative UI, an intent-driven sales dashboard

**Live server:** https://learn-mcp-step-19.kmtmf54mvm.workers.dev/mcp (not deployed yet)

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

## Reflection

⬜ TO FILL IN
