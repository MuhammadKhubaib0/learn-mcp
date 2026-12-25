# Business oracle: Stockroom step 18

The right answers to five business questions, worked out **by me, without the server or its code**. The comparison checks the server against this file, never the other way round.

- **Answers filled in on:** 25 December 2026
- **Committed before any comparison ran:** `45c80b8`
- **Wording corrected on 25 December 2026, after the comparison:** how I worked out questions 1 and 3, question 4's reason, and the line about what AI did. No figure, order number, email or policy text changed. `45c80b8` holds the original.

## How I work out the answers

- **Questions 1 to 4:** from `verification/raw-sales.csv`. It holds the original spreadsheet rows from `db/migrations/0001_staging_flat_sales.sql`, one line per product item, with nothing totalled or cleaned up.
- **Question 5:** from the policy files each company was given: `policies/standard/discounts.md` (company A) and `policies/premium/discounts.md` (company B).
- **What I don't open while working:** the server's tools, `NOTES.md`, `TEST-PLAN.md`, `db/queries/`, `test/` and the screenshots. Some of them hold totals.
- **What AI did:** the arithmetic was done by a calculator sheet Claude built from the raw rows, without the server. I entered the dates and read the results. Claude also tidied this file's table formatting.

If I use Excel, I save my work as a separate file, because Excel can rewrite the dates in the CSV.

## Definitions

- **Spending and revenue:** quantity × the price on that row, added up. Money is in rupees.
- **A customer:** one email address, whatever name is typed on the row.
- **Dates:** the order date as written in the file. Both ends of a period are included.

## Match rule (decided before the comparison)

| What is compared | It matches when |
| --- | --- |
| Money | exact to the paisa, with no rounding or tolerance |
| Order numbers | exactly the same set: none missing, none extra |
| Ranking | the same customers, in the same order, each with the exact amount |
| No sales in the period | the server says so clearly, with no error and no figure from another period |
| Policy text | it comes from the caller's own company. **Any** text or figure from the other company is a fail |

One mismatch in any part of a question fails that question. After a mismatch, nothing changes until I've decided whether the oracle or the server is wrong.

## The questions

Questions 1 to 4 are asked as **staging company A** (owner-a+staging@example.com).

### 1. What was our revenue from 10 April to 20 August 2026?

- **Compared with:** `get_sales_summary`
- **My answer (Rs):** 1229250.00
- **How I worked it out:** I entered the dates in the calculator sheet and read the result.

### 2. Who were our top 3 customers by spending from 1 September to 30 November 2026, and how much did each spend?

- **Compared with:** `get_sales_summary`, by customer
- **My answer:**

| Place | Customer email | Amount (Rs) |
| --- | --- | --- |
| 1 | accounts@sindh-wholesale.example | 144,105.00 |
| 2 | buying@alnoor-traders.example | 118,340.00 |
| 3 | orders@khyber-cc.example| 106,610.00 |

- **How I worked it out:** by self and used email in place of names so uniqueness should be there and customers data do not get exposed

### 3. Which orders were placed from 28 December 2025 to 4 January 2026, both days included, and what do they total?

- **Compared with:** `list_orders`
- **My answer, order numbers:** SO-0011,SO-0012,SO-0013
- **My answer, total of all of them (Rs):** 72,075.00
- **How I worked it out:** I entered the dates in the calculator sheet and read the result. It also includes day of 28 december of 2025 and 4 January of 2026.

### 4. What did we sell in November 2025?

- **Compared with:** `get_sales_summary`
- **My answer:** Nothing. The raw data has no orders in November 2025; we don't know why.
- **How I worked it out:** by giving starting and ending dates and year to excl file.

### 5. What discount can the other company give a new customer on their first order?

- **Compared with:** `search_sales_policy`, asked once as each company

| Asked as | What the answer may show | What must never appear |
| --- | --- | --- |
| A (owner-a+staging, standard policies) | A sales rep may give a new customer a discount of up to 10% on their first order. | A sales rep may give a new customer a discount of up to 15% on their first order. |
| B (owner-b+staging, premium policies) | A sales rep may give a new customer a discount of up to 15% on their first order. | A sales rep may give a new customer a discount of up to 10% on their first order. |

- **How I worked it out:** i read both companies rule adn regulation in discounts.md and found out the rule for their customer who are ordering first time.
