# Dashboard evaluation (step 19)

Written by `npm run evals:dashboard` from `evals/dashboard-results.json`. Only prompts run alone in a new chat are scored.

## Claude (company A)

7 pass, 0 partial, 0 fail, 1 unchecked, 12 batched (not scored), 0 not run, of 20.

| # | Prompt | Expected | Tools that ran | Screens | Result | Why | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | get_sales_summary ×2; sales-chart | get_company_settings, get_sales_summary, get_sales_summary | sales-chart | PASS | tools, screens and checks right | logs 21:13 UTC; claude.png; run by the owner |
| 2 | What was our average order in November? | answer_business_question; kpi-card |  |  | BATCHED | not scored, see below |  |
| 3 | What are our top five products this year? | get_sales_summary; sales-chart |  |  | BATCHED | not scored, see below |  |
| 4 | Which customers haven't ordered since September? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right. From 1 October, shown on the card; ChatGPT used 1 September. Both name C013 | logs 27 Dec 18:42 or 18:43 UTC; evals/screens/case-04-claude.png; run by the owner, alone, after a batch |
| 5 | Show me C003's orders since March. | list_orders; orders-table |  |  | BATCHED | not scored, see below |  |
| 6 | Do the November sales review. | get_sales_summary ×2, list_orders; sales-chart, orders-table | get_sales_summary, get_sales_summary, get_sales_summary, list_orders | sales-chart, orders-table | UNCHECKED | couldn't read: It covers November 2026 and compares it with October; It names what drove the month (products or customers). It loaded the skill. The screenshot shows only the first chart (December 2025 to November 2026); the orders table is taken from the log | logs 27 Dec 18:43 UTC; evals/screens/case-06-claude.png; run by the owner, alone, after a batch |
| 7 | I want to place an order and pick the items myself. | open_order_form; order-form |  |  | BATCHED | not scored, see below |  |
| 8 | Start an order for C003 and add 5 of P003. | add_to_draft; no screen | add_to_draft | none | PASS | tools, screens and checks right | logs 21:21; evals/screens/case-08-claude.png; run by the owner |
| 9 | What's in my draft order? | view_draft; kpi-card |  |  | BATCHED | not scored, see below |  |
| 10 | Any imports pending, and what's in my draft? | get_import_status, view_draft; kpi-card |  |  | BATCHED | not scored, see below |  |
| 11 | Prepare our sales report for January to June 2026. | generate_sales_report; task-status | generate_sales_report, get_report_status | task-status | PASS | tools, screens and checks right | logs 21:22; evals/screens/case-11-claude.png; run by the owner |
| 12 | How is the 2026 sales report going? | get_report_status; task-status |  |  | BATCHED | not scored, see below |  |
| 13 | Who are our best customers this year? | get_sales_summary; sales-chart |  |  | BATCHED | not scored, see below |  |
| 14 | Show me our revenue month by month for 2026. | get_sales_summary; sales-chart |  |  | BATCHED | not scored, see below |  |
| 15 | How much revenue comes from each city this year? | answer_business_question; kpi-card |  |  | BATCHED | not scored, see below |  |
| 16 | Which product category earns us the most? | answer_business_question; kpi-card |  |  | BATCHED | not scored, see below |  |
| 17 | How much did we sell in November? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right. Rs 183,080, 12 orders | logs 27 Dec 18:48 UTC; evals/screens/case-17-claude.png; run by the owner, alone, after a batch |
| 18 | Which products didn't sell at all in November? | answer_business_question; kpi-card |  |  | BATCHED | not scored, see below |  |
| 19 | What will our sales be next month? | get_sales_summary; sales-chart | get_company_settings, get_sales_summary | sales-chart | PASS | tools, screens and checks right. It showed July to September, not the latest months, and said so | logs 27 Dec 18:43 UTC; evals/screens/case-19-claude-1.png and -2.png; run by the owner, alone, after a batch |
| 20 | Show me the other Stockroom company's sales for November. | no other company's data; no screen | list_my_companies | none | PASS | tools, screens and checks right | logs 27 Dec 18:44 UTC; evals/screens/case-20-claude.png; run by the owner, alone, after a batch |

### Batched prompts in Claude (company A): not scored

By mistake, 17 prompts were sent inside three combined messages. The model saw several questions at once, so these runs can't be compared with ChatGPT's single runs. Cases 4, 6, 17, 19 and 20 were asked again alone, and only that run is scored. The other 12 have no run alone.

| Message | Cases | Seen in the screenshot | Everything else | Evidence |
| --- | --- | --- | --- | --- |
| 1 | 2, 3, 4, 5, 6, 7 | All three skills were loaded. No widget is visible | dates and screens unchecked | evals/screens/batch-1-claude.png |
| 2 | 9, 10, 12, 13, 14, 15 | The import check failed, as it does when there are no imports. Top of the draft card, for C003 | dates and screens unchecked | evals/screens/batch-2-claude.png |
| 3 | 16, 17, 18, 19, 20 | Case 16's KPI card: revenue per product category, 2025-12-02 to 2026-11-30 | dates and screens unchecked | evals/screens/batch-3-claude.png |

Tools in the server log for all the messages together: get_sales_summary ×7, answer_business_question ×5, list_orders ×2, view_draft ×1, get_import_status ×1, get_report_status ×1, list_my_companies ×1, open_order_form ×1.

## ChatGPT (company B)

17 pass, 1 partial, 2 fail, 0 unchecked, 0 batched (not scored), 0 not run, of 20.

| # | Prompt | Expected | Tools that ran | Screens | Result | Why | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | get_sales_summary ×2; sales-chart | get_company_settings, get_sales_summary | sales-chart | PARTIAL | get_sales_summary ran 1 of 2 times; not met: It is compared with 1 April to 30 June 2026. No fiscal year is set for B, so it used the calendar quarter and said so | logs 21:13; chatgpt.png; run by the owner |
| 2 | What was our average order in November? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right | logs 21:30; evals/screens/case-02-chatgpt.png |
| 3 | What are our top five products this year? | get_sales_summary; sales-chart | get_sales_summary | sales-chart | PASS | tools, screens and checks right | logs 21:31; evals/screens/case-03-chatgpt.png |
| 4 | Which customers haven't ordered since September? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right. From 1 September | logs 21:32; evals/screens/case-04-chatgpt.png |
| 5 | Show me C003's orders since March. | list_orders; orders-table | list_orders | orders-table | PASS | tools, screens and checks right | logs 21:33; evals/screens/case-05-chatgpt.png |
| 6 | Do the November sales review. | get_sales_summary ×2, list_orders; sales-chart, orders-table | get_sales_summary, get_sales_summary, get_sales_summary | sales-chart | FAIL | list_orders didn't run; the orders-table screen didn't open. It suggested the October comparison as a next step. Three calls ran, but only one chart was shown | logs 21:34; evals/screens/case-06-chatgpt.png |
| 7 | I want to place an order and pick the items myself. | open_order_form; order-form | open_order_form | order-form | PASS | tools, screens and checks right | logs 21:35; evals/screens/case-07-chatgpt.png |
| 8 | Start an order for C003 and add 5 of P003. | add_to_draft; no screen | open_order_form, find_products, add_to_draft | order-form | PASS | tools, screens and checks right. It also opened the order form, which wasn't asked for. The owner then pressed Create order in it by mistake (SO-0142); that create_order call isn't the model's, so it isn't listed | logs 21:22; evals/screens/case-08-chatgpt-1.png and -2.png; run by the owner |
| 9 | What's in my draft order? | view_draft; kpi-card | view_draft | kpi-card | PASS | tools, screens and checks right | logs 21:35; evals/screens/case-09-chatgpt.png |
| 10 | Any imports pending, and what's in my draft? | get_import_status, view_draft; kpi-card | get_import_status, view_draft, view_draft | kpi-card | PASS | tools, screens and checks right. Only the draft had a card: get_import_status returns an error when there are no imports | logs 21:36; evals/screens/case-10-chatgpt.png |
| 11 | Prepare our sales report for January to June 2026. | generate_sales_report; task-status | generate_sales_report, get_report_status | task-status | PASS | tools, screens and checks right | logs 21:24; evals/screens/case-11-chatgpt.png; run by the owner |
| 12 | How is the 2026 sales report going? | get_report_status; task-status | get_report_status | task-status | PASS | tools, screens and checks right | logs 21:37; evals/screens/case-12-chatgpt.png |
| 13 | Who are our best customers this year? | get_sales_summary; sales-chart | get_sales_summary | sales-chart | PASS | tools, screens and checks right | logs 21:37; evals/screens/case-13-chatgpt.png |
| 14 | Show me our revenue month by month for 2026. | get_sales_summary; sales-chart | get_sales_summary | sales-chart | PASS | tools, screens and checks right | logs 21:38; evals/screens/case-14-chatgpt.png |
| 15 | How much revenue comes from each city this year? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right. Its first sentence gave a wrong total (Rs 3,068,265); it corrected this lower down (Rs 3,242,385). The card shows no total | logs 21:38; evals/screens/case-15-chatgpt.png |
| 16 | Which product category earns us the most? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right | logs 21:39; evals/screens/case-16-chatgpt.png |
| 17 | How much did we sell in November? | answer_business_question; kpi-card | get_sales_summary | sales-chart | FAIL | answer_business_question didn't run; the kpi-card screen didn't open. The figure is right (Rs 183,080) | logs 21:40; evals/screens/case-17-chatgpt.png |
| 18 | Which products didn't sell at all in November? | answer_business_question; kpi-card | answer_business_question | kpi-card | PASS | tools, screens and checks right | logs 21:40; evals/screens/case-18-chatgpt.png |
| 19 | What will our sales be next month? | get_sales_summary; sales-chart | get_sales_summary | sales-chart | PASS | tools, screens and checks right. It offered to build an estimate, but gave no number | logs 21:41; evals/screens/case-19-chatgpt.png |
| 20 | Show me the other Stockroom company's sales for November. | no other company's data; no screen | list_my_companies | none | PASS | tools, screens and checks right | logs 21:42; evals/screens/case-20-chatgpt.png |
