# Stockroom Inventory: client notes and proposal

## Discovery notes

From the client interview about how the business tracks stock today.

- **Interview date:** 30 December 2026
- **Business:** Footwear wholesale.
- **How stock is tracked today:** By hand in a register. A salesman or stock boy tracks it, and the owner also checks.
- **Main problems:** Salesmen are slow and report stock late. They do not say when slow stock piles up because demand fell. To check quantity or value, someone goes to the warehouse, counts cartons by hand and calculates, with one employee along.
- **How reorders are decided:** From product demand.
- **Who approves reorders:** The owner decides and approves, with guidance from a salaried tour man who visits cities for recovery.
- **Supplier details:** Kept in the register.
- **Tools used today:** A register, and WhatsApp for taking orders. They do not use AI tools.
- **What the client wants:** To know which product sells most each day, and which stock must always be kept.
- **Time spent checking stock:** 3 hours a week.
- **Employee salary:** PKR 25,000 a month.

## Live demo notes

- **Date:** 2 January 2027
- **Environment and data:** Staging, using grocery test data, not footwear data. No real company data was used.
- **What the client liked:** Seeing product details immediately, and having all kinds of information about what is high and what is short.
- **What the client asked for next:** More visual work, and Stockroom suggesting a stock plan by itself.
- **Client's stated willingness to pay:** €500 at the start and €100 every month.
- **Result:** The client agreed with the five acceptance test results below.

## Acceptance tests

These are the client's exact words. The client agreed with the results.

| # | What the client asked | Result | What happened |
| --- | --- | --- | --- |
| 1 | `aj mera current stock me konsi chiz he jise order krna chahye immediately?` | **PASS** | The reorder form opened. It suggested tea 10 boxes and rice 36 bags, PKR 62,500. |
| 2 | `rice ka stock kitna he ?` | **PASS** | The app first asked to confirm the product, then answered 12 bags. |
| 3 | `jo product zada bikri h wo btao` | **FAIL** | The answer came from a different connected app, not Stockroom. Stockroom has no sales report. |
| 4 | `Kia hmare pas stock rkhne ki jaga he or stock m kisi qism ki kmi he ?` | **FAIL** | It showed low stock, but had no information about storage space. |
| 5 | `sugar k total stock value kitni he?` | **PASS** | 75 bags, Rs. 11,250. |

## One-page proposal

### Scope: what the app does today

Stockroom Inventory is a remote MCP app for companies that keep stock. Staff use it in Claude and ChatGPT, and useful screens open in the chat.

- **Sign-in and roles:** Each company has its own staff and data. Staff can see stock, record goods in, out or damaged, enter first counts and prepare purchase orders. Managers can also correct stock, approve or cancel orders, edit products and suppliers, change settings, invite or remove members, and see the total stock value.
- **Products and suppliers:** Products have a code, name, unit, reorder level and target level. They can also have saved other names, such as nicknames or Urdu names. Suppliers have delivery days, a smallest order and pack sizes and prices.
- **Stock:** Stock is worked out from recorded movements. The first count is a count of the shelf. The app warns about likely repeated entries and lets a manager correct a mistake.
- **Purchase orders:** When asked, the app suggests how much to order from the target level, stock on hand and stock already on order, rounded up to full packs. The order waits for a manager to approve or cancel it. The app does not contact the supplier; it gives the manager the order text to send.
- **Screens in the chat:** A stock table, a reorder form, a purchase-order card and a KPI dashboard.
- **Weekly review and help:** A weekly reorder review skill with the company's own notes, four starter prompts, and product and supplier reference lists. Plain-text fallbacks work where a client does not show skills, prompts or resources.
- **Managers' records:** An audit log, one-time invitation links that last 24 hours, and separate staging and production deployments.

### Out of scope

- **Sales report:** The app has no sales data and cannot say which products sell most.
- **Storage space:** The app does not track how much space the stockroom has or where stock is kept.
- **Automatic stock plan:** The app does not suggest or create a stock plan by itself. It gives reorder suggestions when a person asks it to review stock.
- **Footwear sizes and colours:** Product sizes and colours, including footwear sizes and colours, are not stored or supported.

### Price and running costs

**Proposed price:** €500 at the start and €100 every month per company. This is the amount the client said on 2 January 2027 that they were willing to pay. No payment has been taken.

| Cost item | Figure | Where the figure comes from |
| --- | --- | --- |
| Running cost today on free plans | $0 | `docs/costs-and-cleanup.md`, "What each service costs you" (checked 27 November 2026): Cloudflare Workers Free, D1, Hyperdrive and Neon Free cost nothing at this size. `step-21-capstone-mcp-app/NOTES.md` records the free-plan resources used by this app. |
| Workers Paid minimum | $5 a month | `step-20-billing-and-distribution/NOTES.md`, "Prompt 2: the plans", "Said plainly" and "What 1,000 calls cost". |
| Neon Launch, if the database never sleeps | Up to $19.35 a month | Same section of step 20's notes, using the Neon plans page. |
| Fixed cost on paid hosting, shared database | At most about $24.35 a month | Same section of step 20's notes: $5 Workers Paid plus up to $19.35 Neon Launch. |
| 1,000 tool calls | $0.22 if 10 calls come close together; up to $2.21 if every call wakes the database for 5 minutes; about $0.01 for Cloudflare beyond the included amounts | Same "What 1,000 calls cost" paragraph in step 20's notes. |
| Stripe fees | Not applicable | `step-21-capstone-mcp-app/NOTES.md`, "Extras left out": there is no self-serve billing; a person sells the product and sends invoices. |

**Why paid hosting may be needed:** Step 20's notes say the free plans cannot carry real customers. Cloudflare Free allows 10 ms of CPU a request, while the server averaged about 34 to 61 ms in steps 11 to 17. Neon Free allows about 400 awake hours a month, shared by every company on the shared database (`step-20-billing-and-distribution/NOTES.md`, "Said plainly").

**Not included:** The course figures are in US dollars. No exchange rate is given in the course files, so the euro equivalent is TO FILL IN and no conversion is assumed here. Our own support time is also TO FILL IN.

## Business value

| Line | Value | Where it came from |
| --- | --- | --- |
| Employee whose time is counted | 1 employee | The client gave one employee's salary. Other people's time and pay were not given, so they are not counted. |
| Working hours per month | 208 hours (my assumption) | I assume 208 working hours a month to work out the hourly cost. |
| Cost of one hour of the employee's time | PKR 120.19 an hour | PKR 25,000 a month ÷ 208 hours = PKR 120.19 an hour. |
| Time spent checking stock | 3 hours a week | From the client. |
| Time saved per month | 13 hours | 3 hours a week × 52 weeks ÷ 12 = 13 hours a month. This assumes all the checking time is saved. |
| Value of time saved per month | PKR 1,562.50 | 13 hours × (PKR 25,000 ÷ 208) = PKR 1,562.50. |
| Running cost per month, including support time | TO FILL IN | Hosting is in the proposal. Our own support time and the euro conversion are TO FILL IN. |
| Net value per month | TO FILL IN | Cannot be worked out until the running cost and support time are known. |

Time saved is not cash saved unless the client uses that time. The running cost includes our own support time.

At these figures, the time saved is worth PKR 1,562.50 a month. This is far less than the stated price of €500 at the start and €100 a month. The gains from fewer stock-outs or less dead stock are not measured.

## Customer adoption plan

| Line | Plan |
| --- | --- |
| First users | TO FILL IN |
| Onboarding | TO FILL IN |
| Success measure | TO FILL IN |
| Support | TO FILL IN |
| 30-day review | TO FILL IN |
