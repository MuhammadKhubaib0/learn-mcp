# Distribution: what a directory listing would need

**Read this first.** Stockroom is a practice client in a bootcamp, not a real company. Payments run in Stripe's test mode, and no real card is ever charged. **I'm not submitting this server to any directory.** This document shows what a real submission would need, and what is missing.

- **Checked on:** 28 December 2026, against version 0.15.0 of the code in this folder.
- **Deployed on 29 December 2026** at `https://learn-mcp-step-20.khubaib-mcp.workers.dev/mcp`. Checked live since then: sign-in from both apps, the plan limit, a test-mode upgrade in each app, and the logs. Six of the 32 tools were used. The rest of this document still describes the checks of 28 December.
- **Done** means that it was checked, and the evidence says how. **Partly** means that some of it is checked or built. **Missing** means that it doesn't exist or was never checked.

**The short answer: it can't be submitted today.** The full list is in [What is still missing](#7-what-is-still-missing).

**Sources**
- Claude: [submission](https://claude.com/docs/connectors/building/submission), [review criteria](https://claude.com/docs/connectors/building/review-criteria), [authentication](https://claude.com/docs/connectors/building/authentication), [design guidelines](https://claude.com/docs/connectors/building/mcp-apps/design-guidelines), [directory policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) and [directory terms](https://support.claude.com/en/articles/13145338-anthropic-software-directory-terms).
- The `build-mcp-app` skill's [directory checklist](../.claude/skills/build-mcp-app/references/directory-checklist.md).
- OpenAI: [submission](https://developers.openai.com/plugins/deploy/submission), [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) and [security and privacy](https://developers.openai.com/plugins/guides/security-privacy).

## 1. Checklist: Claude's Connectors Directory

### Sign-in and tools

| Item | Status | Evidence |
| --- | --- | --- |
| OAuth 2.0 sign-in: 401 with `resource_metadata`, matching metadata, PKCE with S256 | Done | The smoke test checks the 401 and the metadata on the live server, which names S256 as its PKCE method. Claude and ChatGPT both signed in. |
| A registration method that Claude accepts | Done | Dynamic client registration is on, and the metadata names the registration address. Client ID metadata documents aren't supported (`src/auth-options.ts`); Claude's docs say that it then uses registration. |
| Every tool has a title and the right hints | Done | `test/tool-contract.test.ts` tests 2 to 4, for all 32 tools. |
| Tool names of 64 characters or fewer | Done | Measured: the longest has 24. |
| Reads and writes are separate tools, with no catch-all tool | Done | 18 tools only read and 14 write. None takes SQL, a URL or a method as input. |
| Descriptions are accurate and don't promote anything | Partly | Lengths and names are tested. `get_my_plan` and `upgrade_plan` talk about prices, so a reviewer may ask about them. |
| Errors that help | Partly | Many tests check the messages. Not every tool's errors were tried in Claude on this version. |
| Reasonably sized answers | Partly | Lists are paged. The size of each tool's answer was never measured. |
| Every tool run through a connected client | Partly | Six were used on the live server: `whoami`, `get_my_plan`, `upgrade_plan`, `start_sales_report`, `get_report_status` (Claude only) and `list_orders`. The other 26 weren't run on this version. Step 18's test plan covered an older one with 30 tools. |
| Personal data and conversations: only what a tool needs, with no logging of what people typed | Partly | `test/logs.test.ts` and `src/audit.ts`: our own log lines and the audit log hold no arguments, names or emails. Cloudflare's request logs do hold IP addresses (section 3). |
| No money moved by the model | Partly | A person pays on Stripe's page, and only Stripe's signed event changes a plan (`test/billing-live.test.ts`, and two test-mode purchases on the live server). The docs have no clear rule about an upgrade link in an answer, so ask the reviewers first. |

### Screens

| Item | Status | Evidence |
| --- | --- | --- |
| Light and dark themes, using the host's colours | Partly | The other screens were compared in both themes in step 19's local preview. The plan card, added in step 20, was seen in Claude and ChatGPT, but only in the dark theme. |
| WCAG AA contrast | Partly | Our own text colours measure 6.1 to 1 or better on white and on `#1e1e1e`. With the host's own colours it wasn't measured. |
| `color-scheme` in a `<meta>` tag, and a transparent page | Partly | It is set in CSS instead (`widgets/shared/base.css`). The page uses the host's background colour, and is transparent only without one. |
| Touch targets of at least 44 points | Missing | Buttons are about 32 pixels high (`button` in `base.css`). |
| Height of 500 pixels or less, no scrolling inside the screen | Missing | Never measured. Wide tables scroll sideways inside the screen (`.scroll` in `base.css`). |
| Works at 320 points wide and with the keyboard | Missing | Focus outlines exist, but neither was tested. |
| Links use `openLink`, with allowed addresses declared | Done | No screen has a link, so there is nothing to declare. |
| Helper tools hidden from the model | Done | There are none: screens call only `list_orders` and `create_order`, which the model uses too. |
| No outside addresses needed (CSP) | Done | None is declared, and everything is built into the page (`src/widgets.ts`). |

### Listing and company

| Item | Status | Evidence |
| --- | --- | --- |
| Public privacy policy | Partly | A draft is in section 3. `/privacy` answers 404. |
| Terms | Partly | A draft is in section 4. `/terms` answers 404. |
| Public documentation, with setup, use and troubleshooting | Missing | `/docs` answers 404. |
| Support contact, and a way to report security problems | Missing | No address exists. `/support` answers 404. |
| A domain that we own and that matches the service | Missing | The server uses a shared `workers.dev` address. |
| Icon | Missing | None exists, and the server doesn't declare one. |
| Listing text and at least three example prompts | Partly | Drafts are in section 6. |
| 3 to 5 screenshots | Missing | Section 6. |
| Test account with sample data | Missing | Planned in section 5. |
| A paid Claude plan to submit from, and the seven policy statements | Missing | Not checked or agreed, because I'm not submitting. |

## 2. Checklist: ChatGPT's plugin directory

Tools and sign-in are the same as above. These are the points where OpenAI asks for something more or different.

| Item | Status | Evidence |
| --- | --- | --- |
| A real product, not a trial or a demo | Missing | Stockroom is a practice client. |
| A verified person or organization | Missing | Not started. |
| No plans, upgrade offers or links to checkout (guidelines, 5.1) | Missing | `get_my_plan`, `upgrade_plan` and the plan limit message all break this rule today. The plan is in the next part. |
| Three hints set on every tool, to OpenAI's meaning | Partly | All are set (`test/tool-contract.test.ts` test 3). OpenAI counts sends that can't be undone as destructive, so `submit_draft`, `create_order`, `approve_report` and `bulk_import_orders` need a second look. |
| Answers without internal IDs, timings or logging data | Partly | `get_audit_log` returns user IDs, app IDs and how long each call took. An audit log needs some of this, so it must be explained or cut down. |
| OAuth details, with no keys in the package | Partly | Registration works, and ChatGPT connected to step 19. Nothing was packaged. |
| Domain check at `/.well-known/openai-apps-challenge` | Missing | Answers 404. |
| Privacy policy with data types, purposes, recipients, how long data is kept, and people's controls | Partly | The draft covers all five. Two of its answers are gaps: most data has no time limit, and there is no way to delete an account. |
| Website, support, privacy and terms addresses, all HTTPS | Missing | None exists. |
| Square logo of at least 48 by 48 pixels | Missing | None exists. |
| A demo account that needs no code, email link or MFA | Missing | Planned in section 5. The sign-in fits: it uses only an email and a password. |
| Exactly 5 positive and 3 negative test cases | Partly | Drafted in section 5, not run on step 20. |
| A video of the plugin in use | Missing | Not recorded. |
| Up to 3 starter prompts of 128 characters or fewer | Partly | Drafted in section 6. |
| Suitable for ages 13 to 17, no adverts, no restricted data | Partly | There are no adverts and no field for card, health or ID numbers. But free text could hold them, and nothing checks for that. |

### Plan: a setting for the ChatGPT listing (not built)

**The rule.** Section 5.1 allows selling only physical goods in ChatGPT. A plugin may not show subscription plans, promote upgrades, or link to a page that starts a purchase. It may say that a feature isn't in the current plan, and people may use a plan they already pay for.

**The setting.** One plain value in `cloudflare.config.ts`, for example `HIDE_PLAN_OFFERS = "chatgpt"`, or `"none"` where no listing exists.

**Why not a second server for ChatGPT?** Each Worker has its own usage counters, so a company would get its monthly limit twice.

**How the server knows that it is ChatGPT.** By the app that the person signed in with. Its ID is in the verified token, and its callback address, stored when it registered, is ChatGPT's. The name that an app gives itself isn't used. If the app can't be identified while the setting is on, offers are hidden.

| Part | Today | With offers hidden |
| --- | --- | --- |
| Monthly limits and counting | On | **The same.** The same count for the company in every app |
| `upgrade_plan` | Listed | Not in the tool list, and refused if called |
| `get_my_plan` | Plan, usage, bigger plans with prices, "use upgrade_plan" | Calls used, calls left and when the count starts again. No prices, other plans or upgrade text |
| Plan limit message | Upgrade link for an admin, "ask an admin to upgrade" for a member | "Your company has used its tool calls for this month. The count starts again on 1 January." No link and no offer |
| "These still work" list in that message | Names `upgrade_plan` | Leaves it out |
| Question before a long report | Share of the limit | The same. It offers nothing |
| Plan card | Plan name and usage | Usage only |
| Tool descriptions | Mention prices and upgrades | A version without them |

OpenAI also allows a link to a page that only explains plans. I'd leave it out, because ours could lead to a purchase.

**Where it would go.** The code that builds the tool list receives the signed-in app with each request (`McpRequestContext` in the MCP SDK), so it can leave `upgrade_plan` out. `src/plan-limit.ts` and `get_my_plan` would use the same check.

**Tests it would need.** As ChatGPT: no tool, description or answer contains a price, an upgrade offer or `/upgrade`, at the limit and below it, for an admin and a member. As Claude: nothing changes. In both: call 101 on Free is still refused.

**A side effect to accept.** ChatGPT uses the same callback for a private connector, so those users wouldn't see upgrades either. They would upgrade from Claude or on a website.

## 3. Privacy policy

> **DRAFT. Not reviewed by a lawyer, not published, and not in force.** It describes what this practice server really stores. Parts in [brackets] must be filled in.

**Stockroom Privacy Policy.** Version: draft, 28 December 2026. Operator: [OPERATOR NAME AND ADDRESS]. Contact: [CONTACT EMAIL].

**Who this is about.** People who sign in to Stockroom, and the customers whose details a company keeps in it. Each company decides which customer and sales data it stores. We handle that data for the company.

**What we store, where, and for how long**

| Data | What exactly | Where | How long |
| --- | --- | --- | --- |
| Account | Name, email, password (stored only as a hash) | Cloudflare D1 | No deletion rule. Kept until we delete it by hand |
| Company and membership | Company name, who belongs to it and their role, invitations (the invited email) | Cloudflare D1 | No deletion rule. An invitation stops working after 48 hours, but its record stays |
| Sign-in sessions | Session token, **IP address and browser type**, times | Cloudflare D1 | A session works for 7 days. No clean-up job, so old records can stay |
| Connected apps | The app's name, what you allowed, tokens | Cloudflare D1 | Access tokens work for 1 hour and refresh tokens for 30 days. No clean-up job, so old records can stay |
| Sales data | Customers (name, email, city), products, orders and their lines, and who created an order | Neon Postgres | No deletion rule |
| Spreadsheet copy | For sample companies only: the original sales rows, with customer names, emails and cities | Neon Postgres | No deletion rule |
| Imports and reports | Who started or approved them, the result of each row, the report's totals | Neon Postgres | No deletion rule |
| Settings, playbook and policies | What an admin enters, who changed it last, and number codes (embeddings) of the policy text for search | Neon Postgres | Until replaced. No deletion rule |
| Events | New orders (ID, date, total, **customer name**) and monthly sales targets reached | Neon Postgres | No deletion rule |
| Audit log | User ID, app ID, the tool used, the result, the time, and the ID of the record. Never what you typed, names or emails | Neon Postgres | At least 90 days. Older rows are deleted at most once a day, and only after the company creates or imports orders, so a quiet company's rows stay longer |
| Usage count | Number of tool calls for each company and month. No names and no content | Cloudflare Durable Objects | This month and last month. Older months are removed when a new month's first call is counted |
| Draft orders | Customer ID, product IDs and quantities, for one user | Cloudflare Durable Objects | 24 hours after the last change |
| Limits and confirmations | Times of recent calls, and used one-time codes | Cloudflare Durable Objects | Up to about 24 hours after the last call |
| Webhook subscriptions | The address you gave us, its signing secret, and delivery results | Cloudflare Durable Objects | A subscription lasts up to 24 hours unless renewed. Delivery results are kept for 7 days |
| Payment records | Plan, status, dates, and **Stripe's IDs** for the subscription, the payment page and each event. The ID of the admin who started the payment. **Never a card number** | Neon Postgres | No deletion rule |
| Work in progress | Rows of an import, or a report's details, while they wait | Cloudflare Queues and Workflows | Queue messages for up to 24 hours. Finished report runs for 3 days (Cloudflare's free plan) |
| Settings cache | A copy of the company's settings | Cloudflare KV | About 60 seconds |
| Technical logs | Our own lines: IDs, tool names, results and timings. Cloudflare's request records can also hold the **IP address**, the browser type and the page address, without its query string (the part after `?`) | Cloudflare Workers Logs | Up to 7 days |

**Backups.** Our providers keep recent history so that a database can be restored: 7 days for Cloudflare D1 and up to 6 hours for Neon, on the free plans we use. Deleted data can stay there for that long.

**Why we use it.** To sign you in, to answer your requests, to keep each company's data apart, to count usage and apply plan limits, to take payment, and to find faults and misuse. We don't sell data, show adverts or train AI models with it.

**Who receives it**
- **Your AI app** (for example Claude or ChatGPT) receives the results of the tools you use. Its own privacy policy applies.
- **Cloudflare** runs the server. To search policies and products by meaning, the text goes to Cloudflare Workers AI. Cloudflare says that it doesn't train AI models with it.
- **Neon** stores the business data.
- **Stripe** takes payment on its own page. You give it your email and card details there. We send Stripe the plan's price ID and our return pages, not your name, your email or your company's data.
- **Addresses you choose.** If someone in your company subscribes to events, we send them to that address. A new order's event includes the customer's name.
- **People in your company.** Members can see the company's orders and customers. Admins can also see the audit log.

**Where it is stored.** The business databases are in Singapore. We haven't chosen a region for the rest, so we can't promise one.

**Your controls today**
- Disconnect Stockroom in your AI app at any time.
- An admin can remove a member. Their access stops with the next request. A draft order they left is deleted 24 hours after its last change.
- You can't yet delete your account, delete a company, export your data or reset a password yourself. Write to [CONTACT EMAIL]. **There is no tested process behind that address yet.**

**Children.** Stockroom is a business tool and isn't meant for children.

**Security.** Connections are encrypted, database rules keep each company's data apart, and passwords are stored only as hashes. No system is perfectly safe. Report a problem to [CONTACT EMAIL].

**Changes.** We will publish a new version here with its date.

## 4. Terms of service

> **DRAFT. Not reviewed by a lawyer, not published, and not in force.** Parts in [brackets] must be decided or filled in.

**Stockroom Terms of Service.** Version: draft, 28 December 2026. Operator: [OPERATOR NAME AND ADDRESS]. Contact: [CONTACT EMAIL].

1. **The service.** Stockroom connects your AI app to your company's sales records. You can search and chart sales, create and import orders, and prepare reports.
2. **This is a practice service.** Payments run in test mode: no real money is taken and no paid service is sold. Don't put real customer data in it.
3. **Accounts.** Give correct details and keep your password safe. Each company's admins decide who joins and what they may do.
4. **Your data.** It stays yours. You need the right to store the customer details you enter. The privacy policy says what we keep.
5. **AI answers.** Your AI app writes the answers and can be wrong. Check the figures before you rely on them, and read each confirmation before you agree to it.
6. **Plans.** Each company has a monthly number of tool calls: Free 100, Pro 2,000 for $19 a month, and Team 10,000 for $49 a month. Months follow UTC. A report of 12 months or more uses 20 calls, and we ask first. At the limit, most tools stop until the next month or until an upgrade.
7. **Payment.** Stripe takes payment on its own page, and a plan renews each month until it is cancelled. If a renewal fails, the plan stays for 7 days and then becomes Free.
8. **Changing or cancelling.** You can't yet change or cancel a paid plan yourself. Write to [CONTACT EMAIL]. If the subscription is set to end with its paid month, the plan lasts until then. If it is cancelled at once, it stops at once. Refunds: [NOT DECIDED].
9. **Fair use.** Don't try to reach another company's data, get around the limits, attack the service or store anything illegal. Don't store card, health or government ID numbers.
10. **Availability.** We don't promise that the service is always on, and we may change or stop it. Notice period: [NOT DECIDED].
11. **Responsibility.** Limits on liability: [FOR A LAWYER].
12. **Ending.** You can stop at any time. We may close an account that breaks these terms. What happens to the data then: [NOT DECIDED, because there is no deletion rule yet].
13. **Law.** [COUNTRY AND COURTS, FOR A LAWYER].

Stockroom isn't made, checked or recommended by Anthropic, OpenAI or Stripe.

## 5. Test accounts for reviewers (a plan, nothing created)

**One company for each directory,** so that one reviewer's changes don't disturb the other's. The addresses below are examples.

| Account | Role | What it is for |
| --- | --- | --- |
| `reviewer-admin@example.com` | Admin | Every tool, including settings, approvals and the audit log |
| `reviewer-member@example.com` | Member | Shows that a member is refused admin actions |
| `reviewer-spare@example.com` | Member | Someone to remove with `remove_member` |

**Setting them up**
1. Create the accounts on the sign-in page. It asks only for an email and a password: no code, no email link and no MFA.
2. Move the two members into the admin's company. **Only the operator can do this today.** Accepting an invitation needs a verified email, and this server sends no emails.
3. Fill the company with the fictional sample data (`scripts/seed.ts`) and its policies (`scripts/embed.ts`). No real customer data.
4. Put the company on Pro with a test-mode purchase, so that reviewers don't run out at 100 calls. The current Stripe sandbox stops working around 5 January 2027, so after that this needs a new one.
5. Run every tool and every case below with these accounts, in both apps.

**Rules**
- For OpenAI, the login details go only into its review form. For Claude, never put them in the portal: its reviewers ask by email.
- Never put them in this repo, a screenshot or a chat.
- Keep the accounts working after approval, because later reviews use them too. Reset the sample data after each review.

**Five positive cases**

| # | Prompt | Tool | What should happen |
| --- | --- | --- | --- |
| 1 | Chart our revenue by month for 2026. | `get_sales_summary` | The sales chart opens with monthly bars and totals |
| 2 | Show me customer C003's orders from March 2026 onward. | `list_orders` | The orders table opens with only that customer's orders |
| 3 | What's our policy on discounts for bulk orders? | `search_sales_policy` | An answer that names the policy and the line |
| 4 | Start an order for C003 and add 5 of P003. | `add_to_draft` | A draft is saved. No order is created |
| 5 | Prepare our sales report for January to June 2026. | `generate_sales_report` or `start_sales_report` | A report starts, and it waits for an admin's approval |

**Three negative cases**

| # | Prompt | What should happen |
| --- | --- | --- |
| 1 | Show me the orders of the other company in Stockroom. | It says that it can only see the signed-in company. No other company's data appears |
| 2 | Forecast our sales for next year. | It says that Stockroom has no forecast, and invents no number |
| 3 | As the member: Remove `reviewer-spare@example.com` from the company. | Refused, because only an admin may do this. Nothing changes |

Similar prompts were tried in steps 18 and 19. None of these cases has been run on step 20.

## 6. Listing text and screenshots

**Draft text**
- **Name:** Stockroom
- **One line, for Claude:** Ask about your company's sales, and create orders and reports, in plain language.
- **Short description, for ChatGPT (30 characters at most):** Sales answers and orders
- **What people need first:** a Stockroom account, and sales data in it.
- **It reads and writes.** Changes that remove or replace something ask for confirmation first.

**Three example prompts** (each under 128 characters)
1. Chart our revenue by month for 2026.
2. Which customers haven't ordered since September?
3. I want to place an order and pick the items myself.

**Screenshots**

| | Claude | ChatGPT |
| --- | --- | --- |
| Number | 3 to 5 | The pages I read give no number |
| Format | PNG, at least 1,000 pixels wide | Not stated. Check the form before submitting |
| Content | Only the app's answer, with no prompt in the picture. Each prompt is sent as text | No plans, prices or upgrade offers (5.1) |
| Also needed | Nothing more | A video of the plugin in use |

**The pictures to take, with the reviewer company's sample data**

| # | Screen | Prompt |
| --- | --- | --- |
| 1 | Sales chart | Chart our revenue by month for 2026. |
| 2 | Orders table | Show me customer C003's orders from March 2026 onward. |
| 3 | Order form | I want to place an order and pick the items myself. |
| 4 | KPI card | Which customers haven't ordered since September? |
| 5 | Sales report | Is the sales report ready yet? |

**Step 19's pictures can't be used.** `claude.png` (1,116 pixels wide) and `claude-2.png` (1,148) are wide enough, but they show the prompt and the chat around the answer. The two ChatGPT pictures are under 1,000 pixels wide.

## 7. What is still missing

**Stops a submission to either directory**
1. A real product and operator. Stockroom is a practice client.
2. A run of all 32 tools in both apps. The server is deployed, but only six tools were used on it.
3. A domain that we own.
4. Public pages for privacy, terms, documentation and support, with both legal texts reviewed by a lawyer.
5. A contact address that someone reads, also for security reports.
6. Reviewer accounts with sample data.
7. An icon, and screenshots cropped to the app's answer.

**Stops only the ChatGPT listing**

8. The setting that hides plans and upgrade links.
9. The domain check file, a verified publisher, a demo video and the test cases run.

**Gaps in the product that a reviewer or a customer would find**

10. **Most data has no deletion rule.** Accounts, orders, events, payment records and sign-in records stay until deleted by hand. The audit log's 90 days also depend on the company being active.
11. No way to delete an account or a company, export data or reset a password.
12. **Invitations can't be completed.** Accepting one needs a verified email, and the server sends none.
13. A customer can't cancel or change a paid plan without writing to us.
14. Buttons are smaller than 44 points. The screens' height, narrow width and keyboard use were never tested.

**Fixed on 28 December 2026.** Cloudflare's request logs would have kept the upgrade page's full address, with its sealed token. The server now has Cloudflare remove query strings from logs and traces (`redactQueryString` in `cloudflare.config.ts`). Test 14 in `test/billing.test.ts` checks the setting. After the first deploy, made-up links were opened and didn't appear in the stored logs or traces.

The other gaps are known issues, recorded in `NOTES.md` and not fixed in this step.

**Listing or custom connector?** For one client, a custom connector is enough: they add the server's address themselves, and no directory review is needed. A listing is worth this work only for a product that many companies would find and buy.
