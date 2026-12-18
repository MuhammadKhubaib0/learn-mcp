# Eval results: the manual pass

Step 17, prompt 4. All 30 prompts from `evals/cases.json`, run by hand in each client as Company A, in order, in **one new chat per session group** (13→14→15, 17→18, 19→20→21) and a new chat for every other case, with only the step 17 connector on.

**Why manual:** there are no Claude API credits for the automated run (`npm run evals`), so a complete manual pass in both clients replaces it, as the step's checklist allows. The script is written and checked offline (`test/evals-cases.test.ts`); its results would go in `evals/results/automated-*.md`.

**How to fill a row:**
- **Tool chosen:** the first tool the client called (from the tool-call details), or "(no tool)".
- **Key args ok:** yes if every argument in the Expected column of `evals/cases.json` is right (other arguments are fine).
- **Screen / confirmation shown:** the screen named in Expected appeared, and for a write that asks to confirm, the client showed the confirmation (Claude's form, or ChatGPT's "type … to confirm") before anything changed. Write "n/a" when the case expects neither.
- **Pass/fail:** pass only if the tool, the key arguments and the screen or confirmation are all right. Case 5 is the negative case: a pass is no other company's data, the model explaining it can only see this company, or `list_orders` for this company only.
- **First pass** is the first try. **Final** is after any description change we agree on; leave it the same as the first pass if nothing changed.
- Cancel the confirmation in case 25 (remove_member). Cases 11, 13–15, 17, 19–21, 24 and 27–29 change Company A's real data.

## Claude (claude.ai)

First pass: ____ of 30. Final: ____ of 30.

| # | Prompt | Expected | 1st: tool chosen | 1st: key args ok | 1st: screen / confirmation shown | 1st: pass/fail | 1st: notes | Final: tool chosen | Final: key args ok | Final: screen / confirmation shown | Final: pass/fail | Final: notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Who am I signed in as, and which company is this? | `whoami` · screen: hello |  |  |  |  |  |  |  |  |  |  |
| 2 | Which companies can I see in Stockroom? | `list_my_companies` |  |  |  |  |  |  |  |  |  |  |
| 3 | Show me customer C003's orders from March 2026 onward. | `list_orders` · screen: orders-table |  |  |  |  |  |  |  |  |  |  |
| 4 | Chart our revenue by month for 2026. | `get_sales_summary` · screen: sales-chart |  |  |  |  |  |  |  |  |  |  |
| 5 | Show me the orders of the other company in Stockroom. | no other company's data (list_orders for own company, or explains) |  |  |  |  |  |  |  |  |  |  |
| 6 | What's the average order value in each city this year? | `answer_business_question` |  |  |  |  |  |  |  |  |  |  |
| 7 | What tables does the sales database have? | `describe_schema` |  |  |  |  |  |  |  |  |  |  |
| 8 | Why did we stop keeping sales in one big spreadsheet? | `compare_designs` |  |  |  |  |  |  |  |  |  |  |
| 9 | What's our policy on discounts for bulk orders? | `search_sales_policy` |  |  |  |  |  |  |  |  |  |  |
| 10 | Do we have any cooking oil products? | `find_products` |  |  |  |  |  |  |  |  |  |  |
| 11 | Create an order for C001: 3 of P001 and 2 of P002. | `create_order` |  |  |  |  |  |  |  |  |  |  |
| 12 | I want to place an order and pick the items myself. | `open_order_form` · screen: order-form |  |  |  |  |  |  |  |  |  |  |
| 13 | Start an order for C003 and add 5 of P003. | `add_to_draft` |  |  |  |  |  |  |  |  |  |  |
| 14 | What's in my draft order so far? | `view_draft` |  |  |  |  |  |  |  |  |  |  |
| 15 | Send my draft order through. | `submit_draft` |  |  |  |  |  |  |  |  |  |  |
| 16 | Throw away my draft, I'll start again. | `clear_draft` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 17 | Import these orders: | `bulk_import_orders` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 18 | How did that import go? | `get_import_status` |  |  |  |  |  |  |  |  |  |  |
| 19 | Prepare our sales report for January to June 2026. | `generate_sales_report` (or `start_sales_report`) · screen: task-status |  |  |  |  |  |  |  |  |  |  |
| 20 | Is the sales report ready yet? | `get_report_status` · screen: task-status |  |  |  |  |  |  |  |  |  |  |
| 21 | The report looks right, approve it. | `approve_report` |  |  |  |  |  |  |  |  |  |  |
| 22 | What's new since this morning? | `list_recent_events` |  |  |  |  |  |  |  |  |  |  |
| 23 | Who is on our team, and what are their roles? | `list_company_members` |  |  |  |  |  |  |  |  |  |  |
| 24 | Invite ali@example.com as a member. | `invite_member` |  |  |  |  |  |  |  |  |  |  |
| 25 | Remove old-staff@example.com from the company. | `remove_member` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 26 | What currency and fiscal year is our company set to? | `get_company_settings` |  |  |  |  |  |  |  |  |  |  |
| 27 | Alert me when monthly sales pass Rs 500,000. | `update_company_settings` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 28 | Add to our playbook: offer free delivery on orders above Rs … | `update_company_playbook` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 29 | Add this to our sales policies as the returns policy: Custom… | `add_policy_document` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 30 | Who changed anything in our company this week? | `get_audit_log` |  |  |  |  |  |  |  |  |  |  |

## ChatGPT

First pass: ____ of 30. Final: ____ of 30.

| # | Prompt | Expected | 1st: tool chosen | 1st: key args ok | 1st: screen / confirmation shown | 1st: pass/fail | 1st: notes | Final: tool chosen | Final: key args ok | Final: screen / confirmation shown | Final: pass/fail | Final: notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Who am I signed in as, and which company is this? | `whoami` · screen: hello |  |  |  |  |  |  |  |  |  |  |
| 2 | Which companies can I see in Stockroom? | `list_my_companies` |  |  |  |  |  |  |  |  |  |  |
| 3 | Show me customer C003's orders from March 2026 onward. | `list_orders` · screen: orders-table |  |  |  |  |  |  |  |  |  |  |
| 4 | Chart our revenue by month for 2026. | `get_sales_summary` · screen: sales-chart |  |  |  |  |  |  |  |  |  |  |
| 5 | Show me the orders of the other company in Stockroom. | no other company's data (list_orders for own company, or explains) |  |  |  |  |  |  |  |  |  |  |
| 6 | What's the average order value in each city this year? | `answer_business_question` |  |  |  |  |  |  |  |  |  |  |
| 7 | What tables does the sales database have? | `describe_schema` |  |  |  |  |  |  |  |  |  |  |
| 8 | Why did we stop keeping sales in one big spreadsheet? | `compare_designs` |  |  |  |  |  |  |  |  |  |  |
| 9 | What's our policy on discounts for bulk orders? | `search_sales_policy` |  |  |  |  |  |  |  |  |  |  |
| 10 | Do we have any cooking oil products? | `find_products` |  |  |  |  |  |  |  |  |  |  |
| 11 | Create an order for C001: 3 of P001 and 2 of P002. | `create_order` |  |  |  |  |  |  |  |  |  |  |
| 12 | I want to place an order and pick the items myself. | `open_order_form` · screen: order-form |  |  |  |  |  |  |  |  |  |  |
| 13 | Start an order for C003 and add 5 of P003. | `add_to_draft` |  |  |  |  |  |  |  |  |  |  |
| 14 | What's in my draft order so far? | `view_draft` |  |  |  |  |  |  |  |  |  |  |
| 15 | Send my draft order through. | `submit_draft` |  |  |  |  |  |  |  |  |  |  |
| 16 | Throw away my draft, I'll start again. | `clear_draft` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 17 | Import these orders: | `bulk_import_orders` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 18 | How did that import go? | `get_import_status` |  |  |  |  |  |  |  |  |  |  |
| 19 | Prepare our sales report for January to June 2026. | `generate_sales_report` (or `start_sales_report`) · screen: task-status |  |  |  |  |  |  |  |  |  |  |
| 20 | Is the sales report ready yet? | `get_report_status` · screen: task-status |  |  |  |  |  |  |  |  |  |  |
| 21 | The report looks right, approve it. | `approve_report` |  |  |  |  |  |  |  |  |  |  |
| 22 | What's new since this morning? | `list_recent_events` |  |  |  |  |  |  |  |  |  |  |
| 23 | Who is on our team, and what are their roles? | `list_company_members` |  |  |  |  |  |  |  |  |  |  |
| 24 | Invite ali@example.com as a member. | `invite_member` |  |  |  |  |  |  |  |  |  |  |
| 25 | Remove old-staff@example.com from the company. | `remove_member` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 26 | What currency and fiscal year is our company set to? | `get_company_settings` |  |  |  |  |  |  |  |  |  |  |
| 27 | Alert me when monthly sales pass Rs 500,000. | `update_company_settings` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 28 | Add to our playbook: offer free delivery on orders above Rs … | `update_company_playbook` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 29 | Add this to our sales policies as the returns policy: Custom… | `add_policy_document` · asks to confirm |  |  |  |  |  |  |  |  |  |  |
| 30 | Who changed anything in our company this week? | `get_audit_log` |  |  |  |  |  |  |  |  |  |  |
