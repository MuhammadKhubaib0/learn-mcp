---
name: monthly-sales-review
description: Prepares a monthly sales review, or a quarter's, for the signed-in user's company with the Stockroom tools. Use it when the user asks for a monthly review, a month-end report, "how did we do last month" or "last quarter", how one month or quarter compares with the one before, or for a sales forecast (there is none, so it shows actual sales). It shows the sales chart and the orders table and ends with a short summary.
metadata:
  version: "1.1.0"
  server: learn-mcp-step-19
---

# Monthly sales review

For a month, follow steps 1 to 4 in order. For a quarter, start at [A quarter instead of a month](#a-quarter-instead-of-a-month). Use only the Stockroom tools named here; never write SQL, and never pass a company, tenant or user ID (the server already knows the company from the sign-in).

## 1. Pick the month

Call `get_sales_summary` with `group_by: "month"` and no dates. It shows the **sales chart**, and its `data_range` gives the first and last order dates.

- If the user named a month, review that one.
- Otherwise review the **latest complete month** in the data: the month before the one that holds `data_range.last_order_date`, unless that date is the month's last day.
- If the chosen month has no orders, say so, name the months that do have orders, and stop.

From the same result, note the chosen month's revenue, orders and average order, and the month before it, for the comparison.

## 2. What drove the month

Call `get_sales_summary` twice for the chosen month (`from` = its first day, `to` = its last day):

- `group_by: "product"`, `limit: 5`: the best sellers.
- `group_by: "customer"`, `limit: 5`: the biggest buyers.

Each call shows the chart again for that view. `rest` sums everything past the limit, so the totals always cover the whole month.

## 3. The orders behind it

Call `list_orders` once with the same `from` and `to` and `limit: 10`. It shows the **orders table**, newest first, and the user can page through the rest from the table. Don't page through every order yourself.

## 4. Write the summary

The chart and the table already show the numbers, so don't repeat them as a table in your text. Write at most about 150 words:

1. **Headline:** the month's revenue and orders, and the change from the month before, in percent.
2. **What drove it:** the top products and customers, and anything unusual (one customer far ahead, a product that dropped out, an order much larger than the rest).
3. **Two or three recommendations,** each tied to a number you were given, for example "Follow up with Al-Noor Traders: they bought 40% less than in October."

Rules for the summary:

- Use only numbers the tools returned. Amounts are in rupees, as the tools give them. If a step failed or returned nothing, say what is missing instead of guessing.
- If the chosen month is still in progress, say the figures are partial.
- If a company-playbook skill from this server is loaded, compare the month with its sales targets, quoting them. Without it, don't invent targets.

## A quarter instead of a month

For "how did we do last quarter?" or a named quarter:

1. **Read the fiscal year.** Call `get_company_settings` and take `fiscal_year_start_month` (1 = January, 7 = July). Quarters start in that month and every three months after it: with 7 they are July to September, October to December, January to March and April to June. If the settings aren't set yet, use calendar quarters (starting in January) and tell the user you did, because the company hasn't set its fiscal year.
2. **Work out the exact dates.** "Last quarter" is the latest quarter that has fully ended before today. `from` is the first day of its first month, and `to` is the last day of its third month.
3. **Show that quarter.** Call `get_sales_summary` with `group_by: "month"` and those dates. The chart has the quarter's totals above its three months. Check `data_range`: if the quarter has no orders, say so, and use the latest quarter that has fully ended and does have orders. If `last_order_date` is before the quarter's last day, say up to which date the orders run.
4. **Compare.** Call it once more for the quarter before, with that quarter's exact dates.
5. **Answer briefly,** in at most about 100 words: the exact dates of both quarters (for example "1 July to 30 September 2026"), the revenue and orders, the change in percent, and the strongest and weakest month. If the quarter before has no orders, say there is nothing to compare with.

If the user asks for a full review of the quarter, go on with steps 2 to 4 using the quarter's dates.

## If the user asks for a forecast

Stockroom has no forecast. Show the actual sales for the period they named (or the last quarter, if it is in the future), and say plainly that these are actual sales and there is no forecast. Never estimate, project or make up a future number, even if they ask again.

See [references/widgets.md](references/widgets.md) for which screen each step shows and what to do in a client without screens.
