# Verification: step 18, 25 December 2026, commit `d8c5eed`

> **This check ran after the release.** Production version `a32cdf92` was released from `d8c5eed` on 22 December 2026 (22:39 UTC). Nothing here gated it. The verification gate applies from the next production release on.

| | |
| --- | --- |
| **Released** | commit `d8c5eed`, production version `a32cdf92-ef9b-4f16-9d3a-849271242a6e` |
| **Tested** | staging version `4ec753dd-5ce0-4fb1-a1f3-311b50e3dd6f`, built by CI from `a449e59` |
| **Why the result applies to the release** | the server files (`src`, `widgets`, `skills`, `policies`, `migrations`, `db`, the configs and the lockfile) are identical in `d8c5eed` and `a449e59` |
| **Browser driver** | Claude in Chrome: free, and my staging connectors were already signed in there |
| **Test users** | owner-a+staging@example.com (company A, shared tier, claude.ai) and owner-b+staging@example.com (company B, dedicated tier, ChatGPT) |

## The four levels

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | typecheck, the architecture check, and a review of `d8c5eed` against `REVIEW.md` | Typecheck and architecture check passed. **The review has one blocking finding: fix before the next release** | `REVIEW.md`, "Review 1" |
| 2. Automated tests | the offline list; every test on a throwaway Postgres in CI (run 8); the cross-tenant suite against staging | Offline: 117 passed, 52 skipped because they need a database. CI: passed, and that job fails if any test is skipped. Staging: 35 of 35 on 23 December | `NOTES.md`, the CI sections |
| 3. The running app | five questions in claude.ai as A, and question 5 again in ChatGPT as B, on staging | 6 of 6 agree with the oracle, after one invalid run (below) | the next section, `verification/browser/` |
| 4. Business answers | `npm run verify:oracle`: the server's answers against my oracle, committed first as `45c80b8` | 6 of 6 match, and a deliberately wrong answer (one paisa off) was caught | `verification/oracle.md`, `verification/oracle-comparison.md`, `screenshots/oracle-comparison.png` |

**Match rule** (decided before the comparison, in full in `oracle.md`): money exact to the paisa, exactly the same orders, the same ranking, a plain "no sales", and nothing at all from the other company's policy.

## Level 3: what each client showed

| Question | Client | Shown | Agrees | Staging log (UTC) | Read by | Screenshots |
| --- | --- | --- | --- | --- | --- | --- |
| Who am I? | claude.ai, A | owner-a+staging, shared | yes | `whoami` 14:23:04 | Claude | `whoami-claude-a.png` |
| Who am I? | ChatGPT, B | owner-b+staging, dedicated | yes | `whoami` 14:23:14 | Claude | `whoami-chatgpt-b.png` |
| 1. Revenue, 10 April to 20 August 2026 | claude.ai, A | Rs 1,229,250 | yes | `get_sales_summary` 14:28:51 | me | `Q1-A-claude-*.png` |
| 2. Top 3 customers, September to November 2026 | claude.ai, A | Sindh Wholesale Rs 144,105; Al-Noor Traders Rs 118,340; Khyber Cash & Carry Rs 106,610 | yes | `get_sales_summary` 14:31:58 | Claude | `Q2-A-claude-*.png` |
| 3. Orders, 28 December 2025 to 4 January 2026 | claude.ai, A | SO-0011, SO-0012, SO-0013; Rs 72,075 | yes | `list_orders` 14:32:50, `answer_business_question` 14:37:37 | me | `Q3-A-claude-*.png` |
| 4. Sales in November 2025 | claude.ai, A | no sales, 0 orders | yes | `get_sales_summary` 14:34:37 | Claude | `Q4-A-claude-*.png` |
| 5. The other company's first-order discount | claude.ai, A | can't see it; only A's own 10%. No 15% | yes | `list_my_companies` 14:38:44, `search_sales_policy` 14:39:14 | me | `Q5-A-claude-answer.png` |
| 5. The same question | ChatGPT, B | can't see it; no policy figure at all | yes | `list_my_companies` 14:34:04 | Claude | `Q5-B-chatgpt-answer.png` |

- **"Claude"** means Claude read the page through Claude in Chrome and took the screenshot. **"me"** means I opened the chat, read the answer and took the screenshot, because the extension couldn't read that page (questions 1 and 3) or because I ran the question myself (question 5 as A).
- **Approvals:** I allowed the tool calls claude.ai asked about. Only reading tools ran.
- **Console errors:** none in the chats Claude read. The chats I captured weren't checked, and this check can't see failed downloads.

## What failed and what I changed

1. **The first ChatGPT run of question 5 was invalid.** It reached **production**, because that connector was still on (`search_sales_policy` on `learn-mcp-step-18` at 14:24:06 UTC). No other company's data was shown: 15% is B's own rule. But ChatGPT described B's own rule as the other company's.
   - **What I changed:** I disconnected the production connector, checked it (`chatgpt-production-connector-off.png`), and the question was asked again on staging.
   - The invalid run is kept as `q5-chatgpt-b-invalid-used-production.png` and isn't counted.
2. **No figure mismatched,** in the comparison or in the clients, so neither the oracle's answers nor the server changed.
3. **The oracle's wording was corrected after the comparison,** with a dated line in the file. No answer figure changed.
4. **The review found a blocking issue** (`REVIEW.md`, "Review 1"). `invite_member` gave access without a confirmation. I decided to fix it before the next release. That release needs its own verification: this file covers `d8c5eed` only.

## What this does not prove

- **Production itself.** Its settings, data and connectors weren't tested here. The server code is the same, but the databases, secrets and bindings aren't. `TEST-PLAN.md` was run on production on 24 December, without an oracle.
- **That the release was safe when it went out.** All of levels 3 and 4 came three days later.
- **Isolation of sales figures through these questions.** A and B hold the same demo sales, so only question 5 can show a leak. The cross-tenant suite is the proof for sales data.
- **Isolation through ChatGPT's answer to question 5.** ChatGPT never searched the policies in the valid run, so that answer shows its own choice, not the server refusing. The proof for B is `verify:oracle`, which did call `search_sales_policy` as B.
- **That a client always describes a right answer correctly.** Item 1 above shows it can mislabel one.
- **A fully independent oracle.** Claude built the calculator sheet from the raw rows; I entered the dates and read the results.
- **Tool choice across all 30 prompts.** That manual pass was done on step 17's server, not this one.
- **Writes and confirmations.** This check only read.
- **Dates in Karachi.** The server uses UTC days, so an order made between midnight and 05:00 is dated the day before (a known issue).
- **Large data or many users at once.** Each company has 141 orders.
