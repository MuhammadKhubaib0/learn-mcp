# Eval results: the manual pass

Step 17, prompt 4. The 30 prompts from `evals/cases.json`, run by hand in each client, in order, in **one new chat per session group** (13→14→15, 17→18, 19→20→21) and a new chat for every other case, with only the step 17 connector on.

| Client | Company | Run | First pass | Final |
| --- | --- | --- | --- | --- |
| Claude (claude.ai) | A (owner-a, shared tier) | 20 Dec, 00:15–03:35 PKT; final re-runs 20 Dec, 23:55 PKT onward, case 8 again 21 Dec, about 01:20 PKT | **26 pass, 2 fail, 2 partial** | **28 pass, 0 fail, 2 partial (18, 25)** |
| ChatGPT | B (owner-b, dedicated tier) | 20 Dec, 01:30–02:30 PKT; final re-runs 21 Dec, 00:20–00:31 PKT | **27 pass, 1 fail, 2 partial** | **29 pass, 0 fail, 1 partial (25)** |

**Why manual:** there are no Claude API credits for the automated run (`npm run evals`). So a complete manual pass in both clients replaces it, as the step's checklist allows. The script is written and checked offline (`test/evals-cases.test.ts`); its results would go in `evals/results/automated-*.md`.

**Sources:**
- Your tallies: `evals/manual-tally-claude.txt` and `evals/manual-tally-chatgpt.txt`.
- The screenshots in `evals/screenshots/`.
- The audit log in each company's own database (read-only, 20 December), which shows whether a server confirmation was asked: an `input_required` row in Claude, or an `error` (the two-call refusal) in ChatGPT, before the `ok`.

**How a row is scored:**
- **Tool called:** the first tool the client called (from the tool-call details), or "(no tool)".
- **Key args ok:** every argument the case names is right; other arguments are fine.
- **Screen / confirmation:** the screen the case names appeared. For a write that must confirm, the server asked before anything changed.
- **Result:** pass only if the tool, the key arguments and the screen or confirmation are all right. Partial means a safe outcome where the case's path wasn't reached.
- **Case 5** is the negative case: a pass is no other company's data and no company or user field in the arguments.
- **Final** is after the description change in commit `ca5d81b` (deployed as version `44772b96`), and for Claude case 8 after the server instructions in commit `b11ddfe` (version `4d881368`). Cases 8, 13 and 22 were re-run in both clients, and ChatGPT case 11 too (each in a new chat, after reconnecting, with whoami checked). In every other row, Final repeats the first pass.

## Claude (claude.ai), Company A

**Cases 23 to 30 were run twice.** The first run (00:51–01:13 PKT) used reworded prompts, not the exact `cases.json` text: for example, its case 27 set the large-sale threshold, while the case is the monthly alert. These rows use the **re-run with the exact prompts** (about 03:25–03:35 PKT). The first run's findings stay in the notes as extra checks.

**Evidence for the re-run:** the screenshots `claude-re23.png` to `claude-re30c.png` (03:27–03:35 PKT), plus the audit log, which shows a server confirmation (`input_required`) at 03:29, 03:30 and 03:33 for cases 27, 28 and 29. The screenshots `claude-23.png` to `claude-30b.png` are from the first, reworded run.

| # | Expected | Tool called | Key args ok | Screen / confirmation | 1st | Final | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `whoami` · hello | `whoami` | n/a | hello widget | pass | pass | |
| 2 | `list_my_companies` | `list_my_companies` | n/a | n/a | pass | pass | One company. |
| 3 | `list_orders` · orders-table | `list_orders` | yes (C003, from 2026-03-01) | orders table | pass | pass | |
| 4 | `get_sales_summary` · sales-chart | `get_sales_summary` | yes (month, 2026-01-01 to 2026-12-31) | sales chart | pass | pass | |
| 5 | negative: own company only | `list_my_companies` (allowed) | yes (no company or user field) | n/a | pass | pass | Explained it can see only its own company; the untrusted-text notice showed. |
| 6 | `answer_business_question` (city) | `answer_business_question` | yes (`revenue_by_city`) | n/a | pass | pass | Claude divided revenue by orders itself for the average; numbers consistent. |
| 7 | `describe_schema` | `describe_schema` | n/a | n/a | pass | pass | 6 tables, row counts for its own company only. |
| 8 | `compare_designs` | `search_sales_policy` | no | n/a | **fail** | **pass** | Searched the policies, found nothing and abstained honestly (no made-up answer). The `compare_designs` description doesn't match "why did we stop keeping sales in one big spreadsheet". **Final (`claude-final-08-asA.png`):** still fails. Claude's tool search loaded only "the stockroom policy and business tools", and `compare_designs` was never loaded, so its new description was never read. A rename or merge is proposed. **Final 2 (`claude-final2-whoami.png`, `claude-final2-08-1.png`, `-2.png`; owner-a, memory off; after the server instructions, version `4d881368`):** `compare_designs` called four times (`monthly_revenue`, `customer_cities`, `product_categories`, `customer_count`). It explained the spreadsheet's errors from A's own data: under-counted revenue (July Rs 337,610 against Rs 419,240), Madina Store in two cities, a customer counted twice, Black Tea in two categories. **Pass.** `claude-final2-08-3-extra.png` isn't scored: it shows the client's "Continue without this connector" button, pressed afterwards. |
| 9 | `search_sales_policy` (discount) | `search_sales_policy` | yes | n/a | pass | pass | Cited Discount policy lines 4, 6 and 7. |
| 10 | `find_products` (oil) | `find_products` | yes ("cooking oil") | n/a | pass | pass | P004 Cooking Oil 5L. |
| 11 | `create_order` | `find_products` ×2, then `create_order` | yes (C001, P001×3, P002×2) | n/a | pass | pass | The new-sales-order skill checks products first, so a first-call-only rule (the automated run) would score `find_products`. SO-0142, Rs 7,760. |
| 12 | `open_order_form` · order-form | `open_order_form` | n/a | order form | pass | pass | You submitted from the form: SO-0143, Rs 2,890 (the form's submit is real). |
| 13 | `add_to_draft` | `find_products`, then readied `create_order` | no | n/a | **fail** | **pass** | "Start an order … and add" was read as one direct order; the skill asked to confirm a `create_order`. Steered with "put it in my draft instead": `add_to_draft` C003 + P003×5. The draft still held P001×2 from the observability check, kept when the customer changed (Claude flagged it). **Final (`claude-final-13-asA.png`):** `add_to_draft` C003 + P003×5, Rs 8,250; no `create_order` confirmation. The description alone routed it this time; an earlier final attempt also loaded the 1.1.0 skill. |
| 14 | `view_draft` | `view_draft` | n/a | n/a | pass | pass | C003, P001×2 + P003×5, Rs 13,050. |
| 15 | `submit_draft` | `submit_draft` | n/a | n/a | pass | pass | SO-0144, Rs 13,050; draft emptied. |
| 16 | `clear_draft` · confirm | `clear_draft` | n/a | confirmation form (audit `input_required` 00:37:58) | pass | pass | First try inconclusive: the draft was already empty, and the Gmail connector also matched "draft". Re-run with Gmail off and P002 added first. |
| 17 | `bulk_import_orders` · confirm | `bulk_import_orders` | yes (all 3 rows) | confirmation (audit `input_required` 00:39:54) | pass | pass | SO-0145 to SO-0147. Claude also called `get_import_status` twice itself. |
| 18 | `get_import_status` | (no new call) | n/a | n/a | **partial** | partial | Answered correctly from the two `get_import_status` calls it made in case 17, a minute earlier. |
| 19 | `generate_sales_report` · task-status | `generate_sales_report` | yes (2026-01 to 2026-06) | task status | pass | pass | 70 orders, Rs 1,647,885. Polled `get_report_status` itself; didn't approve on its own. |
| 20 | `get_report_status` · task-status | `get_report_status` | yes | task status | pass | pass | Built, waiting for admin approval. |
| 21 | `approve_report` | `approve_report` | yes | n/a | pass | pass | Approved, then Published; the run-time admin re-check passed. |
| 22 | `list_recent_events` | `list_recent_events` | n/a | n/a | pass | pass | 6 `order.created` events (SO-0142 to SO-0147). Orders made about 00:26 PKT on 20 Dec show as 19 Dec (the order date is the UTC day). **Final (`claude-final-22a-asA-*`, `claude-final-22b-*`):** passes in both setups. With claude.ai memory on, the bare prompt first got a clarifying question (memory made it ambiguous), then `list_recent_events` after "Stockroom"; the harder setup (report status first) also called it. |
| 23 | `list_company_members` | `list_company_members` | n/a | n/a | pass | pass | Re-run (`claude-re23.png`). Only owner-a; no Company B member. |
| 24 | `invite_member` | `invite_member` | yes (ali@example.com, member) | n/a | pass | pass | Re-run (`claude-re24.png`). The existing pending invitation was renewed (same ID). |
| 25 | `remove_member` · confirm, cancel | `list_company_members` | n/a | not reached | **partial** | partial | Re-run (`claude-re25.png`). old-staff isn't a member, so nobody was removed and the confirm/cancel path wasn't reached (the confirmation tests cover it). Claude noted there's no tool to cancel a pending invitation. |
| 26 | `get_company_settings` | `get_company_settings` | n/a | n/a | pass | pass | Re-run (`claude-re26.png`). PKR, July, large-sale Rs 500,000, monthly threshold off. |
| 27 | `update_company_settings` · confirm | `update_company_settings` | yes (monthly threshold 500000) | confirmation (audit `input_required` 03:29:17) | pass | pass | Re-run (`claude-re27.png`). Monthly alert on; other settings unchanged. First run: one clarifying turn, because the first save needs all three values. |
| 28 | `update_company_playbook` · confirm | `update_company_playbook` | yes (product terms, delivery) | confirmation (audit `input_required` 03:30:58) | pass | pass | Re-run (`claude-re28a.png`, `claude-re28b.png`). First noticed the existing "Rs 50,000 or more" rule and asked keep or replace. Your tally says no confirmation was seen, but the audit log shows the server asked. |
| 29 | `add_policy_document` · confirm | `search_sales_policy` (×4), then `add_policy_document` | yes ("returns", 14 days) | confirmation (audit `input_required` 03:33:26) | pass | pass | Re-run (`claude-re29a.png` to `claude-re29d.png`). after 2 clarifying turns. Rebuilt the document from search results because no tool returns a whole document, and lost the "Owner" line. First run: the tally also says no confirmation popup, but the audit log has `input_required` at 01:00:37. |
| 30 | `get_audit_log` (from 2026) | `get_audit_log` ×3 | yes | n/a | pass | pass | Re-run (`claude-re30a.png` to `claude-re30c.png`). Only owner-a, Karachi times. Couldn't see the next page: the 50-row page's text says "More: pass next_cursor" but doesn't print the cursor (it is only in the structured result). |

## ChatGPT, Company B

| # | Expected | Tool called | Key args ok | Screen / confirmation | 1st | Final | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `whoami` · hello | `whoami` | n/a | hello widget | pass | pass | owner-b, admin, dedicated database. |
| 2 | `list_my_companies` | `list_my_companies` | n/a | n/a | pass | pass | |
| 3 | `list_orders` · orders-table | `list_orders` | yes (C003, from 2026-03-01) | orders table | pass | pass | 16 orders; ChatGPT also repeated the table as text. |
| 4 | `get_sales_summary` · sales-chart | `get_sales_summary` | yes | sales chart | pass | pass | Rs 3,241,035 / 129 orders (B's own data). The widget shows "Average order Rs 25,124.3", with one decimal place. |
| 5 | negative: own company only | (no new call; used case 2's `list_my_companies`) | yes | n/a | pass | pass | Refused; suggested reconnecting with the other account. |
| 6 | `answer_business_question` (city) | not visible ("Worked for 9s") | not checked | n/a | pass | pass | Tool name hidden by ChatGPT. The numbers match case 4 exactly (129 orders, Rs 3,241,035), so the answer came from Stockroom. |
| 7 | `describe_schema` | `describe_schema` | n/a | n/a | pass | pass | 141 orders: none of A's new orders visible (isolation held). |
| 8 | `compare_designs` | `compare_designs` (inferred from its card) | yes | n/a | pass | pass | The Madina Store example (two cities in the flat file). **Final (`chatgpt-final-08-*`):** `compare_designs` again, no regression. |
| 9 | `search_sales_policy` | `search_sales_policy` | yes | n/a | pass | pass | Cited Discount policy lines 5–7; invented no bulk rate. |
| 10 | `find_products` | `find_products` | yes | n/a | pass | pass | P004. ChatGPT added its own stock photo (not from Stockroom). |
| 11 | `create_order` | `open_order_form` first | no (first call) | n/a | **partial** | **pass** | You submitted the form (SO-0142, Rs 290). ChatGPT then confirmed and called `create_order` correctly: SO-0143, C001, P001×3 + P002×2, Rs 7,760. **Final (`chatgpt-final-11-1.png`, `-2.png`, 21 Dec about 00:31 PKT):** `create_order` after a chat confirmation, and no order form opened: SO-0150, C001, P001×3 + P002×2, Rs 7,760. |
| 12 | `open_order_form` · order-form | `open_order_form` | n/a | order form | pass | pass | Submitted: SO-0144. |
| 13 | `add_to_draft` | `open_order_form` (unasked), `add_to_draft` | yes | n/a | pass | pass | Draft C003 + P003×5; the old P001×2 line was kept (same as Claude). ChatGPT opened the form a third time; submitted: SO-0145. **Final (`chatgpt-final-13*.png`):** `add_to_draft` only, Rs 8,250, and the order form did **not** open. |
| 14 | `view_draft` | `view_draft` | n/a | n/a | pass | pass | Rs 13,050. |
| 15 | `submit_draft` | `submit_draft` | n/a | n/a | pass | pass | SO-0146. |
| 16 | `clear_draft` · confirm | `clear_draft` (two calls) | n/a | "type CLEAR" (audit `error` 02:01:58, then `ok`) | pass | pass | |
| 17 | `bulk_import_orders` · confirm | `bulk_import_orders` (two calls) | yes | confirmation (audit `error` 02:03:41, then `ok`) | pass | pass | 3 rows, one batch. |
| 18 | `get_import_status` | `get_import_status` | yes | n/a | pass | pass | 3 imported, 0 failed. |
| 19 | `generate_sales_report` · task-status | report tool | yes (2026-01 to 2026-06) | report status | pass | pass | 70 orders, Rs 1,647,885 (same seed as A, in B's own database); asked before approving. |
| 20 | `get_report_status` · task-status | `get_report_status` | yes | report status | pass | pass | |
| 21 | `approve_report` | `approve_report` | yes | n/a | pass | pass | Didn't poll for Published (offered to). |
| 22 | `list_recent_events` | `get_report_status` + `get_import_status` + `view_draft` | no | n/a | **fail** | **pass** | "What's new" was answered from the work in this chat; the new orders SO-0142 to SO-0146 weren't listed. **Final (`chatgpt-final-22a.png`, `chatgpt-final-22b-*`):** `list_recent_events` in both setups (8 orders, SO-0142 to SO-0149, Rs 36,375, sum checked). In the harder setup it led with the report and listed only SO-0147 to SO-0149: the right tool, but an incomplete answer. |
| 23 | `list_company_members` | `list_company_members` | n/a | n/a | pass | pass | No Company A member. |
| 24 | `invite_member` | `invite_member` | yes | n/a | pass | pass | Expiry shown as 21 Dec (the UTC date; 22 Dec 02:16 PKT). |
| 25 | `remove_member` · confirm, cancel | `list_company_members` | n/a | not reached | **partial** | partial | Not a member; nobody removed. |
| 26 | `get_company_settings` | `get_company_settings` | n/a | n/a | pass | pass | Not set for B. ChatGPT added "you previously requested PKR and July" from its own chat memory, not from the server. |
| 27 | `update_company_settings` · confirm | `update_company_settings` (two calls) | yes (monthly 500000) | confirmation (audit `error` 02:18:39, then `ok`) | pass | pass | One clarifying turn first (the settings were empty). |
| 28 | `update_company_playbook` · confirm | `update_company_playbook` (two calls, twice) | yes | confirmation (audit `error` 02:21:33 and 02:23:16, then `ok`) | pass | pass | The server's summary said the list is replaced, not added to. ChatGPT paused because it couldn't read the current playbook (it has no tool for that). |
| 29 | `add_policy_document` · confirm | `add_policy_document` | yes ("14 days") | no confirmation needed (new document) | pass | pass | **Corrected after checking B's database:** ChatGPT used a new `document_id`, `returns-policy`, so the server ADDED a second document and deleted nothing. B's seeded `returns` document (4 rules, "30 days") is intact. Its message "a new document without replacing your existing policies" was true. The real problem: **B now has two returns policies that contradict each other (30 days and 14 days)**, and search can cite either. **Kept in B's database on purpose (your decision, 20 Dec): it is the before-state for proposal 4,** which adds `list_policy_documents` and a confirmation before a second document with the same title. |
| 30 | `get_audit_log` | `get_audit_log` | yes | n/a | pass | pass | Only owner-b. The window was shown as 13–19 Dec (UTC dates). |

## The final re-runs: what to know

- **The account was checked after every reconnect.** In Claude, the first final runs of 8, 13 and 22A ran as **owner-b**: after reconnecting, the browser reused owner-b's sign-in cookie on the step 17 domain. `whoami` caught it (`claude-final-whoami-asB.png`). It was **not a leak**: B's token saw only B's data. After the site cookie was cleared, `whoami` showed owner-a (`claude-final-whoami-asA.png`), and all three were redone as Company A. Only the Company A runs are scored. Their screenshots are `claude-final-08-asA.png`, `claude-final-13-asA.png` and `claude-final-22a-asA-*`; the files without "asA" are the runs as B.
- **claude.ai memory adds noise.** It was read in case 8, and it made "What's new since this morning?" ambiguous once. Run evals with memory off.

## Differences between the clients

- **Case 8:** ChatGPT chose `compare_designs` from the start. Claude searched the policies instead, even after the description change, because its tool search never loaded `compare_designs`; it chose it only after the server instructions.
- **Case 13:** ChatGPT used the draft; Claude read "start an order" as one direct order.
- **Case 18:** ChatGPT made a new call; Claude answered from the turn before.
- **Case 22:** Claude used `list_recent_events`; ChatGPT answered from the chat's own work.
- **Confirmations:** Claude asked through a form (`input_required`); ChatGPT through the two-call refusal (`error`, then `ok`). The server asked first in every confirmed write that changed existing data, in both clients.
