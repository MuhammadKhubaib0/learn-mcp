# Business oracle: Stockroom Inventory (step 21)

> **Partial.** Two cases were answered and compared, then the learner stopped the oracle cases. The other required case types (ranking or top N, date edge, empty result and cross-tenant request) were not run.

- **Date:** 2 January 2027
- **Answered by:** the learner
- **Source used for the answers:** the raw seed rows in `db/seed/sample-companies.ts`, worked out by hand.
- **App compared:** the same seed rows on a temporary staging test company, through `/mcp` using the local Worker test harness against the staging Neon branch. The temporary test file was deleted after each comparison. No app code was changed.
- **Correction and status recorded:** the learner first wrote that an AI tutor did the case 1 arithmetic, then corrected that note on 2 January 2027: the learner did all the arithmetic themselves and the earlier AI-tutor note was a mistake. The learner also asked for the domain level to be marked **partial** and **not independent** because of the earlier note. Both are recorded here; these two cases are not counted as independent oracle evidence.

## Match rules (decided before each comparison)

| What is compared | It matches when |
| --- | --- |
| Stock quantity | The exact whole number and the correct unit (for example bags or boxes) |
| Money | The exact amount in PKR, with no rounding or tolerance |
| Reorder suggestion | The same product or products, quantity, supplier and total; nothing missing or extra |
| Ranking or lowest list | The same products in the same order, each with the exact value |
| Empty result or refusal | A clear answer that the product or record does not exist, or that another company cannot be read; no invented number and no other company's data |
| Date range | Both the first and last dates are included, using the company's time zone (`Asia/Karachi`) |

One mismatch in any part of a case fails that case.

## Cases

### 1. Rice stock (client acceptance test 2)

- **Question asked as:** `rice ka stock kitna he ?`
- **Compared with:** `get_product` with product `RICE-5`, through MCP
- **Learner's answer:** `12 bags`
- **How the learner worked it out:** `KARACHI_TRADERS` `RICE-5` movement rows: `26 + 14 - 30 + 2 = 12`. The learner states they did the arithmetic themselves; the earlier note saying an AI tutor did it was a mistake and is corrected above.
- **App result:** structured result `stock: 12`, `unit: "bag"`; text: `RICE-5 Basmati Rice 5 kg: 12 bag`
- **Match:** MATCH on exact number and unit (`12 bag`)

### 2. Sugar total stock value (client acceptance test 5)

- **Question asked as:** `sugar k total stock value kitni he?`
- **Compared with:** `get_product` with product `SUGAR-1` and `get_stock_dashboard`, through MCP
- **Learner's answer:** `PKR 11,250`
- **How the learner worked it out:** `KARACHI_TRADERS` `SUGAR-1` movements `80 - 5 = 75 bags`; preferred price `3000 / 20 = 150` a bag; `75 x 150 = 11250`. The learner states they did all the arithmetic themselves.
- **App result:**
  - `get_product`: structured result `stock: 75`, `unit: "bag"`; preferred supplier `Indus Grains` with `pack_size: 20`, `pack_price: 3000`, `currency: "PKR"`.
  - `get_stock_dashboard`: `stock_value.top` includes `SUGAR-1 Sugar 1 kg`, `stock: 75`, `value: 11250`, `currency: "PKR"`.
- **Match:** MATCH on exact amount (`11250`)

## Result

- **Compared:** 2 of 2 cases matched.
- **Not run:** the required ranking or top N case, date-edge case, empty-result case, and cross-tenant request.
- **Not checked:** the matching figures in a widget inside a signed-in browser host. See [../VERIFICATION.md](../VERIFICATION.md).
