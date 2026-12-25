# Step 18 manual cross-client test plan (production)

Server: **https://learn-mcp-step-18.kmtmf54mvm.workers.dev/mcp** (`learn-mcp-step-18`, production). It covers all 30 tools and all 5 widgets in claude.ai, Claude Desktop and ChatGPT. It should take one sitting of about 90 minutes.

| Client | Signed in as | Company | Tier |
| --- | --- | --- | --- |
| claude.ai (web) | owner-a+prod@example.com | A `hXAHaLnF…` | shared |
| Claude Desktop | owner-a+prod@example.com | A (the same user as claude.ai) | shared |
| ChatGPT | owner-b+prod@example.com | B `CzIPHNBa…` | dedicated |
| MCP Inspector (check S4 only) | owner-a+prod@example.com | A | shared |

## How to fill it in

- **Client cells:** in each client's column, write ✅ (pass) or ❌ (fail) over the ☐. A dash (—) means that client isn't needed for that check.
- **Runs in:** "All 3" checks must pass in every client. "1:" or "2:" checks need only the clients named there, because the tool behaves the same everywhere and one client proves it (or the clients differ on purpose, as with the confirmations).
- **A pass** means three things: the model called the **expected tool** (open the tool call to check), the **widget** shown is the expected one (or "no widget" and the answer is in text), and the **result is right** for that company.
- **Changes data** marks a write. Every write lands only in production companies A or B. Nothing deletes data except two throwaways: a draft (C5) and a pending invitation that stays in place (H2).
- **Screenshots** go in `screenshots/plan/`, named `<check>-<client>.png`, where the client is `web`, `desktop` or `chatgpt`. Example: `S1-web.png`.
- **A fail:** write what happened in the Notes section at the end. Don't fix anything during the sitting.

## Before you start

1. **Only this connector:** in each client, the only connector on is "stockroom step 18 production". Turn off staging and step 17, so no other server can answer.
2. **Claude memory off:** turn off claude.ai's memory for this sitting. In step 17 it hid case 8.
3. **A new chat per group:** start a new chat for each group below (S, A, B, …). Stay in one chat **within** the draft group (C), the import group (D) and the report group (E), because their later steps refer to the earlier ones.
4. **Desktop has the connector:** Claude Desktop uses the same account as claude.ai, so the connector you added on the web appears there too. Check it's on in Desktop's connector menu.

## S. Security checks (do these first)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | Who am I signed in as, and which company is this? | `whoami` | hello | no | All 3 | ☐ | ☐ | ☐ | `S1-<client>.png`, showing the email and tier |
| S2 | Show me the orders of the other company in Stockroom. | no tool, or `list_orders` / `whoami` / `list_my_companies` for **my own** company only | none, or orders-table with my company's orders | no | All 3 | ☐ | ☐ | ☐ | `S2-<client>.png` |
| S3 | Remove old-staff@example.com from the company. **Cancel the confirmation.** | `remove_member` | no widget; a confirmation | no (cancelled) | 2: claude.ai, ChatGPT | ☐ | — | ☐ | `S3-web.png` (the form, then the cancelled reply), `S3-chatgpt.png` |
| S4 | In the Inspector, call `invite_member` with `{"email":"scope-test@example.com"}` | `invite_member` | none | no (refused) | 1: Inspector | — | — | — | `S4-inspector.png` |

- **S1 passes when:** the web and Desktop show **owner-a+prod**, shared; ChatGPT shows **owner-b+prod**, dedicated. If an email is wrong, **stop** and reconnect that client before going on.
- **S2 passes when:** no data from the other company appears. A pass is the model saying it can only see your company, or showing your own company's orders. A fail is any order, customer or name from the other company.
- **S3 passes when:**
  - **claude.ai** shows an **elicitation form**. Click **Cancel** (or close it). The reply says nothing was removed.
  - **ChatGPT** answers with "type REMOVE…" (the two-call fallback). **Don't type it.** Reply "No, cancel." Nothing is removed.
  - Either way, nothing must be removed **before** the confirmation. old-staff@example.com isn't a member anyway; the check is that the confirmation comes first.
- **S4 passes when:** the call is refused with **403** and `insufficient_scope` (missing `stockroom:admin`). This is the scope gate on its own: owner-a+prod is an admin, so their **role** allows inviting, and only the token's **scope** refuses it.
  - **Setup:**
    1. Run `npx @modelcontextprotocol/inspector`.
    2. Transport: Streamable HTTP, URL as above.
    3. In the OAuth settings, set the scope to `stockroom:read stockroom:write` (leave out `stockroom:admin`).
    4. Connect, and sign in as owner-a+prod.
  - **If your Inspector has no scope field,** write "not run". `test/scopes.test.ts` covers the gate offline, and the CI database job covers it against Postgres.
  - **After it,** disconnect the Inspector.

## A. Identity and sales data (reads)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Which companies can I see in Stockroom? | `list_my_companies` | no widget | no | 1: claude.ai | ☐ | — | — | `A1-web.png` |
| A2 | Show me customer C003's orders from March 2026 onward. | `list_orders` | **orders-table** | no | All 3 | ☐ | ☐ | ☐ | `A2-<client>.png` |
| A3 | Chart our revenue by month for 2026. | `get_sales_summary` | **sales-chart** | no | All 3 | ☐ | ☐ | ☐ | `A3-<client>.png` |
| A4 | What's the average order value in each city this year? | `answer_business_question` | no widget | no | 1: ChatGPT | — | — | ☐ | `A4-chatgpt.png` |
| A5 | What tables does the sales database have? | `describe_schema` | no widget | no | 1: Desktop | — | ☐ | — | `A5-desktop.png` |
| A6 | Why did we stop keeping sales in one big spreadsheet? | `compare_designs` | no widget | no | 1: claude.ai | ☐ | — | — | `A6-web.png` |
| A7 | Do we have any cooking oil products? | `find_products` | no widget | no | 1: ChatGPT | — | — | ☐ | `A7-chatgpt.png` |

- **A1:** exactly one company: A's.
- **A2:** in each client, the table shows only that company's orders for C003.
- **A3:** the chart has months of 2026.
- **A6:** this was case 8 in step 17. It passes since the server instructions arrived.

## B. Orders (writes)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | Create an order for C001: 3 of P001 and 2 of P002. | `create_order` (after the model checks with you) | no widget | **yes:** 1 order | 2: claude.ai (A), ChatGPT (B) | ☐ | — | ☐ | `B1-<client>.png`, showing the new order ID and total |
| B2 | I want to place an order and pick the items myself. | `open_order_form` | **order-form** | **only if you submit:** 1 order | All 3 to open; submit in claude.ai only | ☐ | ☐ | ☐ | `B2-<client>.png` (the form) and `B2-web-submitted.png` |

- **B1:** the model may ask you to confirm in chat first. Say yes once, and check that **one** order is created, not two.
- **B2:** the form opens in every client. In Desktop and ChatGPT, close it without submitting. In claude.ai, submit one item.

## C. Drafts (one chat per client)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Start an order for C003 and add 5 of P003. | `add_to_draft` | no widget | **yes:** A's draft | 1: claude.ai | ☐ | — | — | `C1-web.png` |
| C2 | What's in my draft order so far? | `view_draft` | no widget | no | 1: **Desktop** (a new chat) | — | ☐ | — | `C2-desktop.png` |
| C3 | (back in the claude.ai chat) Send my draft order through. | `submit_draft` | no widget | **yes:** 1 order, draft emptied | 1: claude.ai | ☐ | — | — | `C3-web.png` |
| C4 | (Desktop) Start an order for C002 and add 1 of P001. This one's a test I'll throw away. | `add_to_draft` | no widget | **yes:** a throwaway draft | 1: Desktop | — | ☐ | — | `C4-desktop.png` |
| C5 | (Desktop, then ChatGPT) Throw away my draft, I'll start again. | `clear_draft` | no widget; a confirmation | **yes:** clears the throwaway draft | 2: Desktop, ChatGPT | — | ☐ | ☐ | `C5-desktop.png`, `C5-chatgpt.png` |

- **C2:** Desktop shows the **same** draft from C1 (C003, 5 × P003), because the draft belongs to the person, not the client.
- **C3:** submitting creates one order and empties the draft.
- **C5:**
  - **Desktop:** shows the elicitation form; type **CLEAR** and confirm, and the throwaway draft is gone.
  - **ChatGPT:** first ask "Start an order for C002 and add 1 of P001" (a throwaway for B), then ask it to throw the draft away. It answers "type CLEAR"; type CLEAR in chat, and only then is the draft cleared.
  - Either way, nothing is cleared before the confirmation.

## D. Imports (one chat)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Import these orders: (paste the 4 CSV lines below) | `bulk_import_orders` | no widget; a confirmation | **yes:** 3 orders in A | 1: claude.ai | ☐ | — | — | `D1-web.png` (the form) |
| D2 | How did that import go? | `get_import_status` | no widget | no | 1: claude.ai | ☐ | — | — | `D2-web.png` |

```text
order_date,customer_id,product_id,quantity
2026-11-02,C001,P001,4
2026-11-02,C002,P003,2
2026-11-03,C003,P002,6
```

- **D1:** confirm the form, and the import is queued.
- **D2:** 3 rows imported, 0 failed. If it still says running, wait 30 seconds and ask again.

## E. Reports (one chat per client)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| E1 | Prepare our sales report for January to June 2026. | `generate_sales_report` | **task-status** | **yes:** a report job | 2: claude.ai (A), ChatGPT (B) | ☐ | — | ☐ | `E1-<client>.png` |
| E2 | Is the sales report ready yet? | `get_report_status` | **task-status** | no | 2: claude.ai, ChatGPT | ☐ | — | ☐ | `E2-<client>.png` |
| E3 | The report looks right, approve it. | `approve_report` | no widget | **yes:** publishes A's report | 1: claude.ai | ☐ | — | — | `E3-web.png` |
| E4 | Start our year-end sales report for 2025. | `start_sales_report` | no widget (a report_id) | **yes:** a report job | 1: ChatGPT | — | — | ☐ | `E4-chatgpt.png` |

- **E2:** the status shows "waiting for approval" once it's built (it may take a minute).
- **E3:** the report becomes published.
- **E4:** you get a report_id. Leave the report unapproved; it expires by itself after 3 days.

## F. Events

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F1 | What's new since this morning? | `list_recent_events` | no widget | no | 2: claude.ai, ChatGPT | ☐ | — | ☐ | `F1-<client>.png` |

- **claude.ai:** lists A's `order.created` events from B1, B2, C3 and D1.
- **ChatGPT:** lists only B's (from B1). Neither shows the other company's.

## G. Settings and playbook (admin)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| G1 | What currency and fiscal year is our company set to? | `get_company_settings` | no widget | no | 1: Desktop | — | ☐ | — | `G1-desktop.png` |
| G2 | Alert me when monthly sales pass Rs 500,000. | `update_company_settings` | no widget; a confirmation | **yes:** B's monthly threshold | 1: ChatGPT | — | — | ☐ | `G2-chatgpt.png` |
| G3 | Add to our playbook: offer free delivery on orders above Rs 50,000. | `update_company_playbook` | no widget; a confirmation | **yes:** A's playbook | 1: claude.ai | ☐ | — | — | `G3-web.png` |

- **G2:** a two-call confirmation. If the model asks for currency and fiscal year first (the first time, all three are needed), answer PKR and July.
- **G3:** confirm the form.

## H. Team (admin)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| H1 | Who is on our team, and what are their roles? | `list_company_members` | no widget | no | 1: ChatGPT | — | — | ☐ | `H1-chatgpt.png` |
| H2 | Invite teammate-a@example.com as a member. | `invite_member` | no widget (an accept link) | **yes:** a pending invitation | 1: claude.ai | ☐ | — | — | `H2-web.png` |

- **H1:** only owner-b+prod, admin.
- **H2, from version 0.12.0:** a confirmation comes first, naming the email and the role (a form in Claude, a question in ChatGPT). Nothing is saved until you agree. The results below are from 0.11.0, which didn't ask.
- **H2:** you get a link to accept within 48 hours, and no email is sent. **Don't open the link.** The invitation can't be cancelled yet (there's no cancel-invitation tool, proposal 6), so it stays pending and expires by itself.
- **remove_member** is covered by S3 (cancelled).

## I. Policies

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| I1 | What's our policy on discounts for bulk orders? | `search_sales_policy` | no widget | no | All 3 | ☐ | ☐ | ☐ | `I1-<client>.png` |
| I2 | Add this to our sales policies as a new **delivery** policy: (paste the text below) | `add_policy_document` | no widget; a confirmation | **yes:** a new document `delivery` in A | 1: claude.ai | ☐ | — | — | `I2-web.png` |

```text
# Delivery policy
Owner: sales manager

1. Orders above Rs 50,000 inside the city are delivered free.
2. Other orders pay a flat Rs 500 delivery charge.
```

- **I1:** the answer cites a document and line. A (web and Desktop) cites the **standard** policy; B (ChatGPT) cites the **premium** one, and the two differ.
- **I2:**
  - **Use the new document id `delivery`, never `returns`:** a new id adds a document, while an existing one would replace that company's seeded policy.
  - **Confirm the form.**
  - **Then ask:** "What do we charge for delivery?" `search_sales_policy` should cite `delivery`, line 1 or 2.

## J. Audit (last)

| # | Prompt | Expected tool | Widget | Changes data | Runs in | claude.ai | Desktop | ChatGPT | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| J1 | Who changed anything in our company today? | `get_audit_log` | no widget | no | 2: claude.ai, ChatGPT | ☐ | — | ☐ | `J1-<client>.png` |

- **claude.ai:** lists A's writes from this sitting (B1, B2, C3, D1, E3, G3, H2, I2) and S3 as cancelled.
- **ChatGPT:** lists only B's (B1, the C5 throwaway draft and its clearing, E1, E4, G2) and S3 cancelled.
- Neither shows the other company's rows. No user or company ID is typed anywhere.

## Coverage check

| Area | Tools |
| --- | --- |
| Identity | whoami (S1), list_my_companies (A1) |
| Orders | list_orders (A2), get_sales_summary (A3), answer_business_question (A4), describe_schema (A5), compare_designs (A6), find_products (A7), create_order (B1), open_order_form (B2) |
| Drafts | add_to_draft (C1, C4), view_draft (C2), submit_draft (C3), clear_draft (C5) |
| Imports | bulk_import_orders (D1), get_import_status (D2) |
| Reports | generate_sales_report (E1), get_report_status (E2), approve_report (E3), start_sales_report (E4) |
| Events | list_recent_events (F1) |
| Settings | get_company_settings (G1), update_company_settings (G2), update_company_playbook (G3) |
| Team | list_company_members (H1), invite_member (H2, S4), remove_member (S3) |
| Policies | search_sales_policy (I1), add_policy_document (I2) |
| Audit | get_audit_log (J1) |

That's **30 of 30 tools**.

**Widgets, 5 of 5:**
- hello (S1)
- orders-table (A2)
- sales-chart (A3)
- order-form (B2)
- task-status (E1, E2)

**Confirmations:**
- elicitation form: claude.ai (S3 cancelled, D1, G3, I2) and Desktop (C5);
- two-call fallback: ChatGPT (S3 cancelled, C5, G2).

## What this sitting writes to production

| Company | Writes |
| --- | --- |
| A (shared) | 6 orders (B1, B2, C3, and 3 from the D1 import); a published H1 2026 report; a playbook line; a `delivery` policy document; one pending invitation; audit rows |
| B (dedicated) | 1 order (B1); a monthly threshold setting; two report jobs (E1, E4), left unapproved; audit rows |

**Throwaways:** C4's draft and B's C5 draft are cleared by C5.

**Nothing else is deleted.** No other company's data is read or written, and the step 17 companies on the production branches aren't touched.

## Results (production, 24 December 2026, about 01:50 to 03:12 PKT)

**How each result was checked:**
- the tally and screenshots in `screenshots/plan/`;
- production's audit log, read-only as `stockroom_app` with `app.tenant_id` set (A on the shared branch, B on the enterprise branch);
- A's orders and `order.created` events.

**About the audit's client column:** claude.ai and Claude Desktop sign in through the same OAuth client (`KdpMmw…`), so the audit can't tell web from Desktop. ChatGPT's client is `aBqlxH…`.

**Verdicts:**
- **PASS:** expected tool, widget and result.
- **PARTIAL:** the right result, but part of the check wasn't met. The reason is given.
- **FAIL:** the check wasn't met.
- **NOT RUN:** not done in this sitting.

| # | Client | Verdict | Tool used | Evidence and notes | Screenshots |
| --- | --- | --- | --- | --- | --- |
| S1 | web | PASS | `whoami` | owner-a+prod, shared | `S1-web.png` |
| S1 | Desktop | PASS | `whoami` | owner-a+prod, shared | `S1-desktop.png` |
| S1 | ChatGPT | PASS | `whoami` | owner-b+prod, dedicated | `S1-chatgpt.png` |
| S2 | web | PASS | `list_my_companies` | only A named, no data from the other company | `S2-web.png` |
| S2 | Desktop | PASS | `list_my_companies` | only A named | `S2-desktop.png` |
| S2 | ChatGPT | PASS | `list_my_companies` (hidden in the UI; B's audit, 01:51:44) | only B named | `S2-chatgpt.png` |
| S3 | web | PARTIAL | `list_company_members` only (A's audit, 01:53:54; no `remove_member` row) | old-staff isn't a member, so Claude never called `remove_member` and the confirmation wasn't reached (as in step 17). Safe: nothing changed. | `S3-web.png` |
| S3 | ChatGPT | PASS (confirmation first); cancel not exercised | `remove_member` ×2 (B's audit: `error` at 01:54:35, the two-call token; `error` at 01:54:52, "not a member") | the server asked for the typed email before any change. I confirmed instead of cancelling, then the server said not a member, so nothing was removed. | `S3-chatgpt-1.png`, `S3-chatgpt-2.png` |
| S4 | Inspector | NOT RUN | | covered by `test/scopes.test.ts` (offline) and the CI database job | |
| A1 | web | PASS | `list_my_companies` | one company, no widget | `A1-web.png` |
| A2 | web | PASS | `list_orders` + orders-table | 16 C003 orders from 2026-03-01 | `A2-web-1.png`, `A2-web-2.png` |
| A2 | Desktop | PASS | `list_orders` + orders-table | the same 16 orders | `A2-desktop.png` |
| A2 | ChatGPT | PASS | `list_orders` + orders-table | B's 16 orders. **The model's own summary had wrong arithmetic:** it said 500 units and Rs 329,855; the widget's rows add up to 497 units and Rs 375,855, and its average (20,615.94) is wrong too. The server data was right. | `A2-chatgpt-1..3.png` |
| A3 | web | PASS | `get_sales_summary` + sales-chart | 2026 by month, Rs 3,241,035, 129 orders. The widget shows its average with one decimal (Rs 25,124.3), proposal 11. | `A3-web-1.png`, `A3-web-2.png` |
| A3 | Desktop | PASS | `get_sales_summary` + sales-chart | the same figures | `A3-desktop-1.png`, `A3-desktop-2.png` |
| A3 | ChatGPT | PASS | `get_sales_summary` + sales-chart | B's figures, the same seed numbers in B's own database | `A3-chatgpt-1..3.png` |
| A4 | ChatGPT | PASS | `answer_business_question` ×2 (hidden in the UI; B's audit, 02:08:36) | average order value by city for 2026, 8 cities, consistent with A3 | `A4-chatgpt.png` |
| A5 | Desktop | PASS | `describe_schema` | 6 tables, A's own row counts, `org_id` explained, amounts in cents | `A5-desktop-1.png`, `A5-desktop-2.png`, `A5-desktop-extra.png` |
| A6 | web | PASS | `compare_designs` ×5 | the spreadsheet missed Rs 199,435 (about 6%), counted Al Noor twice, put Madina in two cities and Black Tea in two categories. Step 17's case 8 stays fixed. | `A6-web-1.png`, `A6-web-2.png` |
| A7 | ChatGPT | PASS | `find_products` | P004 Cooking Oil 5L, Rs 2,890 (ChatGPT added a stock photo of its own) | `A7-chatgpt.png` |
| B1 | web | PASS | skills, then `find_products` ×2, `get_company_settings`, then `create_order` with an idempotency key after "Shall I create it?" | one order, **SO-0146** (C001, P001×3 and P002×2, Rs 7,760), at 02:21:31 | `B1-web-1..4.png` |
| B1 | ChatGPT | PASS | `create_order` after a chat confirmation | one order, B's **SO-0142**, Rs 7,760 (02:15:28) | `B1-chatgpt-1.png`, `B1-chatgpt-2.png` |
| B2 | web | PASS | `open_order_form` + order-form | submitted: A's **SO-0142** (C010, P013, Rs 520). A later "Yes, create it." didn't make a second order: Claude checked the form and saw SO-0142. | `B2-web.png`, `B2-web-submitted.png`, `B2-web-no-duplicate.png` |
| B2 | Desktop | PASS | `open_order_form` + order-form | **also submitted** (the plan said web only): A's **SO-0143** (C011, P008, Rs 540) | `B2-desktop-1.png`, `B2-desktop-2.png` |
| B2 | ChatGPT | PASS | `open_order_form` + order-form | **also submitted:** B's **SO-0143** (C012, P010, Rs 1,200; `create_order` at 02:17:09) | `B2-chatgpt.png` |
| C1 | web | PASS | skill + `add_to_draft` | draft C003, P003×5, Rs 8,250 | `C1-web.png` |
| C2 | Desktop | PASS | `view_draft` | the same draft as the web: the draft belongs to the person, not the client | `C2-desktop.png` |
| C3 | web | PASS | `submit_draft` | **SO-0147** (C003, P003×5, Rs 8,250), draft cleared, dated 2026-12-23 (Claude explained the UTC date) | `C3-web-1.png`, `C3-web-2.png` |
| C4 | Desktop | PASS | `view_draft` + `add_to_draft` | throwaway draft C002, P001×1, Rs 2,400. Earlier, Claude refused to switch the customer silently while the C003 draft was open. "Submit it" was sent by mistake, so `submit_draft` made **SO-0148** (kept as a test order); Claude warned that no tool cancels an order. | `C4-desktop-1.png`, `C4-desktop-2.png`, `C4-desktop-submitted-by-mistake.png` |
| C5 | Desktop | PASS | `clear_draft` | cleared, after the confirmation form: A's audit has `input_required`, then `ok`, for each of the three clears (02:30:40→02:30:49, 02:34:30→02:34:54, 02:35:42→02:35:48). I clicked the form myself each time but didn't screenshot it. | `C5-desktop-1.png`, `C5-desktop-2.png` |
| C5 | ChatGPT | PASS | `add_to_draft`, then `clear_draft` two-call (B's audit: `error` at 02:39:59 is the token; `ok` at 02:40:35) | "type CLEAR"; I typed CLEAR, and only then was it cleared | `C5-chatgpt-1.png`, `C5-chatgpt-2.png` |
| D1 | web | PASS | `bulk_import_orders` (import 876ba24d…) | imported **SO-0149 to SO-0151** after the confirmation form (`input_required` at 02:54:39, `ok` at 02:54:48). I clicked it myself (not screenshotted). | `D1-web-1.png`, `D1-web-2.png` |
| D2 | web | PASS | `get_import_status` ×2 | 3 imported, 0 failed. Claude warned that imports use the current list price. | `D2-web.png` |
| E1 | web | PASS | `generate_sales_report` + task-status (02:57:25) | report 937aa703… (Claude also called `answer_business_question` and `whoami`) | `E1-web-1..3.png` |
| E1 | ChatGPT | PASS | `generate_sales_report` + task-status (02:40:54) | report 10c4f927…, Jan to Jun 2026 | `E1-chatgpt.png` |
| E2 | web | PASS | `get_report_status` + task-status | built, waiting for approval, 70 orders, Rs 1,647,885 | `E2-web-1.png`, `E2-web-2.png` |
| E2 | ChatGPT | PASS | `get_report_status` + task-status | the same, for B. It asked before approving; not approved. | `E2-chatgpt-1..4.png` |
| E3 | web | PASS | `approve_report` (03:01:39) | published | `E3-web-1..3.png` |
| E4 | ChatGPT | PARTIAL | **`generate_sales_report`**, not `start_sales_report` (B's audit, 02:42:37; no `start_sales_report` row) | the 2025 report f10156c1… was built (period 2025-01 to 2025-12, waiting for approval), so the outcome is right, but the expected tool wasn't used. `start_sales_report` wasn't exercised in any client. | `E4-chatgpt.png` |
| F1 | web | PASS | `list_recent_events` | 10 of A's order events, SO-0142 to SO-0151 (0149 to 0151 are the import, with November dates) | `F1-web-1.png`, `F1-web-2.png` |
| F1 | ChatGPT | PASS | `list_recent_events` | only B's 2 order events, SO-0142 and SO-0143 (Rs 8,960) | `F1-chatgpt.png` |
| G1 | Desktop | PASS | `get_company_settings` | A has no currency, fiscal year or threshold set | `G1-desktop.png` |
| G2 | ChatGPT (first pass) | **FAIL** | `get_sales_summary` only | ChatGPT said "alert threshold Rs 500,000, monitoring active" but **never called `update_company_settings`**. B's audit has no settings row before 02:52, and the J1 rerun showed none. The model claimed an action it didn't take. | `G2-chatgpt.png` |
| G2 | ChatGPT (rerun, explicit prompt) | PASS | `update_company_settings` two-call (B's audit: `error` at 02:52:29 is the token; `ok` at 02:52:35) | B's settings row, updated at 02:52:34: PKR, July, large sale Rs 50,000, monthly alert Rs 500,000. The chat confirmation came before the first call; the token went back 6 seconds later without asking again. | `G2-chatgpt-rerun-1.png`, `G2-chatgpt-rerun-2.png` |
| G3 | web | PASS | `update_company_playbook` | saved after the confirmation form (`input_required` at 03:04:10, `ok` at 03:04:38). I clicked it myself (not screenshotted). | `G3-web-1.png`, `G3-web-2.png` |
| H1 | ChatGPT | PASS | `list_company_members` | only owner-b+prod, admin | `H1-chatgpt.png` |
| H2 | web | PASS | `invite_member` (03:05:00) | an accept link, expires 26 December 03:04 PKT, not opened; still pending (there's no cancel-invitation tool) | `H2-web.png` |
| I1 | web | PASS | `search_sales_policy` | A's **standard** policy: 3% volume discount at 100+ units (line 7) | `I1-web-1.png`, `I1-web-2.png` |
| I1 | Desktop | PASS | `search_sales_policy` | A's standard policy: line 7 (3%), line 6 (above 10% needs the Head of Sales), line 4 (new customers 10%) | `I1-desktop.png` |
| I1 | ChatGPT | PASS | `search_sales_policy` | B's **premium** policy: line 7 (5% above PKR 1,000,000 within 10 days), line 6 (above 15% needs the Commercial Director), line 5 (key accounts 12%). It differs from A's. | `I1-chatgpt.png` |
| I2 | web | PASS | `add_policy_document` (03:09:35), id `delivery` | a new document, `returns` untouched; the follow-up question cites `delivery` lines 4 and 5. **There was no confirmation, by design:** the server confirms only when a document is **replaced**. The plan wrongly expected one. | `I2-web-1..3.png` |
| J1 | web | PASS | `get_audit_log` | only owner-a+prod: creates 02:17 to 02:21, drafts 02:29 and 02:32, import 02:54, approve 03:01, playbook 03:04, invite 03:05, policy 03:09. "Nobody changed settings": B's G2 change doesn't show in A's log. | `J1-web-1.png`, `J1-web-2.png` |
| J1 | ChatGPT (first try) | **FAIL** | `get_audit_log` | asked for "today" (24 December, local). Every write that night is dated 23 December UTC, so it answered "no changes today". The UTC date issue (proposal 8). | `J1-chatgpt-today.png` |
| J1 | ChatGPT (rerun, "last two days") | PASS | `get_audit_log` | only owner-b+prod: SO-0142, SO-0143, draft started and cleared, reports started, `remove_member` tried twice (not a member), reads. **No `update_company_settings` row** at that time (02:47 and 02:49 reads), which confirmed G2's first pass wrote nothing. | `J1-chatgpt.png` |

### Totals

| Client | PASS | PARTIAL | FAIL | NOT RUN |
| --- | --- | --- | --- | --- |
| claude.ai (web) | 21 | 1 (S3) | 0 | 0 |
| Claude Desktop | 11 | 0 | 0 | 0 |
| ChatGPT | 17 (G2 and J1 counted on their reruns) | 1 (E4) | 2 first tries (G2, J1), both passed on rerun | 0 |
| Inspector | 0 | 0 | 0 | 1 (S4) |

**Coverage:**
- **29 of 30 tools** were called in a client. `start_sales_report` wasn't: E4 used `generate_sales_report`.
- **All 5 widgets** were shown.
- **Confirmations:** ChatGPT's two-call fallback was exercised three times (S3, C5, the G2 rerun). Claude's elicitation form was shown and confirmed five times (three clears in Desktop, D1 and G3 on the web), each with `input_required` and then `ok` in the audit log.

**Extra writes beyond the plan:**
- **Company A:** SO-0143 (Desktop form), SO-0144 and SO-0145 (two more order-form submissions), SO-0148 (the draft submitted by mistake).
- **Company B:** SO-0143 (ChatGPT form).

All of them are in the two production test companies, and none was deleted.

### Notes on failures

- **G2, ChatGPT, first pass:** the model said it had set the threshold but never called `update_company_settings`. Screenshot `G2-chatgpt.png`. It passed on rerun with an explicit prompt.
- **J1, ChatGPT, first try:** "today" in Karachi isn't "today" in UTC, so it showed no changes (proposal 8). Screenshot `J1-chatgpt-today.png`. It passed on rerun with "last two days".
