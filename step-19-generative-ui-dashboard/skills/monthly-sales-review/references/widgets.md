# Screens in the monthly sales review

| Step | Tool | Screen it shows |
| --- | --- | --- |
| 1. Pick the month | `get_sales_summary`, `group_by: "month"` | Sales chart: revenue per month |
| 2. What drove the month | `get_sales_summary`, `group_by: "product"` and `"customer"` | Sales chart: best sellers, biggest buyers |
| 3. The orders behind it | `list_orders` | Orders table, with a Next page button |

For a quarter:

| Step | Tool | Screen it shows |
| --- | --- | --- |
| Read the fiscal year | `get_company_settings` | None |
| That quarter, then the one before | `get_sales_summary`, `group_by: "month"`, once for each | Sales chart, with the quarter's revenue, orders and average order above its three months |

- For one figure on its own, such as "what was our average order in November?", don't run the review: call `answer_business_question`, which shows a KPI card.
- The review never needs the order form. Call `open_order_form` only if the user then asks to create an order.
- If the user asks for "just the numbers" or "text only", make the same calls and write the summary, and mention that the screens are there if they want them.
- In a client without screens, every tool still answers in text with the same numbers. Follow the same steps and keep the summary short; you may add one small table of the month's top products there, because no chart shows it.
