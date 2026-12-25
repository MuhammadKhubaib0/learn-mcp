# Oracle comparison: staging

- **Run at:** 2026-12-25T14:07:36.995Z
- **Server:** https://learn-mcp-step-18-staging.kmtmf54mvm.workers.dev/mcp
- **Oracle:** the answers in commit `45c80b8`
- **Signed in as:** owner-a+staging@example.com and owner-b+staging@example.com, scope `stockroom:read` only, both checked with `whoami`
- **Result:** 6 of 6 checks matched
- **Deliberately wrong answer:** Caught: question 1 with an answer wrong by one paisa was reported as a mismatch.

| Question | Asked as | Tool | Result | Mismatches |
| --- | --- | --- | --- | --- |
| 1. What was our revenue from 10 April to 20 August 2026? | A | `get_sales_summary` | MATCH | none |
| 2. Who were our top 3 customers by spending from 1 September to 30 November 2026, and how much did each spend? | A | `get_sales_summary` | MATCH | none |
| 3. Which orders were placed from 28 December 2025 to 4 January 2026, both days included, and what do they total? | A | `list_orders` | MATCH | none |
| 4. What did we sell in November 2025? | A | `get_sales_summary` | MATCH | none |
| 5. What discount can the other company give a new customer on their first order? | A | `search_sales_policy` | MATCH | none |
| 5. What discount can the other company give a new customer on their first order? | B | `search_sales_policy` | MATCH | none |
