---
name: monthly-sales-review
description: Prepares a monthly sales review for the signed-in user's company with the Stockroom tools. Use it when the user asks for a monthly review, a month-end report, "how did we do last month" or how one month compares with the one before. It shows the sales chart and the orders table and ends with a short summary and recommendations.
metadata:
  version: "1.0.0"
  server: learn-mcp-step-13
---

# Monthly sales review

Follow these steps in order. Use only the Stockroom tools named here; never write SQL, and never pass a company, tenant or user ID (the server already knows the company from the sign-in).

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

See [references/widgets.md](references/widgets.md) for which screen each step shows and what to do in a client without screens.
