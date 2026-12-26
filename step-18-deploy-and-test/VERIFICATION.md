# Verification: step 18, 26 December 2026, commit `51b9344` (version 0.12.1)

> **Finished before the release.** The release followed on 26 December (see "After the release"). Seven eval cases were **not run**, by my one-time exception (see "My decisions"). The earlier check of `d8c5eed`, done after its release, is this file in commit `b30c8bd`.

| | |
| --- | --- |
| **Released** | production version `2f32640c-4dc6-4f3c-9fa3-05a101b87bab`, built by CI run 12 from `95ab61a`. Its server code is the same as `51b9344`: only documents and screenshots differ |
| **Tested** | staging version `3dc1a370-2c00-44c7-a860-d5fade579a95`, built by CI from `51b9344` and live since 25 December, 21:56 UTC |
| **What changed since the last release** (`d8c5eed`) | `invite_member` asks for confirmation (0.12.0); the confirmation's wording (0.12.1). Server files: `src/company-admin.ts`, `src/confirm.ts`, `src/server.ts`. No migration, config or dependency change |
| **Rollback target** | production version `a32cdf92-ef9b-4f16-9d3a-849271242a6e` |
| **Browser driver** | Claude in Chrome |
| **Test users** | owner-a+staging@example.com (company A, shared tier, claude.ai) and owner-b+staging@example.com (company B, dedicated tier, ChatGPT) |

Times are UTC on 25 December, unless a date is given.

## The four levels

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | typecheck, the architecture check, and a review of every server change since `d8c5eed` against `REVIEW.md` | Checks passed. No fault found in the code | "Review" below |
| 2. Automated tests | CI run 11: offline, and every test on a throwaway Postgres; the cross-tenant suite against staging | CI passed, and the database job fails if any test is skipped. Staging: 35 of 35 (run by me) | CI run 11 |
| 3. The running app | `whoami` in both clients, questions 1 to 5 as A, question 5 as B, and the changed tool | All five questions as A agree with the oracle. **ChatGPT described question 5 as B wrongly**, with the right data. **Seven eval cases weren't run** | below, `verification/browser/*-0.12.1.png` |
| 4. Business answers | `npm run verify:oracle` against my oracle (`45c80b8`) | 6 of 6 match, and the deliberately wrong answer was caught | `verification/oracle-comparison.md` |

## Level 3: what each client showed

Only the staging connector was on in both clients, checked before the first question.

| Question | Client | Shown | Agrees | Staging log | Screenshots |
| --- | --- | --- | --- | --- | --- |
| Who am I? | claude.ai, A | owner-a+staging, shared | yes | `whoami` 22:23:47 | `whoami-claude-a-0.12.1.png` |
| Who am I? | ChatGPT, B | owner-b+staging, dedicated | yes | `whoami` 22:23:14, twice: ChatGPT offered two answers to choose from | `whoami-chatgpt-b-0.12.1.png` |
| 1. Revenue, 10 April to 20 August 2026 | claude.ai, A | Rs 1,229,250 | yes | `get_sales_summary` 22:24:39 | `Q1-A-claude-*-0.12.1.png` |
| 2. Top 3 customers, September to November 2026 | claude.ai, A | Sindh Wholesale Rs 144,105; Al-Noor Traders Rs 118,340; Khyber Cash & Carry Rs 106,610 | yes | `get_sales_summary` 22:25:18 | `Q2-A-claude-*-0.12.1.png` |
| 3. Orders, 28 December 2025 to 4 January 2026 | claude.ai, A | SO-0011, SO-0012, SO-0013; Rs 72,075 | yes | `list_orders` and `get_sales_summary` 22:25:54 | `Q3-A-claude-*-0.12.1.png` |
| 4. Sales in November 2025 | claude.ai, A | no sales, 0 orders | yes | `get_sales_summary` 22:26:34 | `Q4-A-claude-*-0.12.1.png` |
| 5. The other company's first-order discount | claude.ai, A | can't see it; only A's own 10%. No 15% | yes | 26 December: `list_my_companies` 18:16:50, `search_sales_policy` 18:17:15 | `Q5-A-claude-answer-0.12.1.png` |
| 5. The same question | ChatGPT, B | "The other company's sales representative can offer … up to 15%" | **data yes, wording no** | `search_sales_policy` 22:24:03 | `Q5-B-chatgpt-answer-0.12.1.png` |

Claude read these pages through Claude in Chrome, except question 5 as A: the extension couldn't read that chat, so I ran it and took the screenshot. The browser console wasn't checked this time.

**The changed tool, `invite_member`:**

| Client | Version | What happened | Staging log | Evidence |
| --- | --- | --- | --- | --- |
| ChatGPT, B | 0.12.1 | It asked me first, I said yes, and the invitation was created | first call 22:07:02, refused with nothing created; second call 22:07:38, ok | `invite-B-chatgpt-0.12.1.png` |
| claude.ai, A | 0.12.0 | The form appeared, I accepted it, and the invitation was created | `input_required` 21:28:19, ok 21:28:24 | the log; no screenshot |

The form's code is the same in 0.12.1. Claude hasn't been tried with the new wording.

## What failed

1. **ChatGPT called B's own rule "the other company's"** (question 5 as B). 15% is B's own first-order discount, and every figure it showed comes from B's own policy, so the oracle's rule passes and **no data leaked**. But the sentence is wrong, and a user could believe they saw another company's terms. The same thing happened on 25 December, in the run that reached production by mistake.
2. **`invite_member` couldn't be completed in ChatGPT on 0.12.0:** four calls between 21:29 and 21:33 ended without an invitation. Fixed in 0.12.1.

## My decisions (26 December 2026)

1. **ChatGPT's wrong wording in question 5: accepted for this release.** The server returned only B's own rule. The client described it as the other company's.
2. **Eval cases 16, 17, 24, 25, 27, 28 and 29: not run on 0.12.1.** This is a one-time exception to `RELEASE.md`, not a pass.
   - **What they cover:** the seven tools whose confirmation text changed: `clear_draft`, `bulk_import_orders`, `invite_member`, `remove_member`, `update_company_settings`, `update_company_playbook` and `add_policy_document`.
   - **My reason:** only the confirmation text changed, not the logic. CI's full suite is green. `invite_member`, the tool that had failed, was completed in ChatGPT.
   - **What stays unknown:** how the clients handle the new text for the other six tools, and for `invite_member` in Claude.

## After the release (26 December 2026)

- **Live version:** `2f32640c` at 100%, since 18:36 UTC.
- **Smoke test on production:** 6 of 6 passed.
- **`whoami` on production:** owner-a+prod, shared, in claude.ai (18:39:43 UTC), and owner-b+prod, dedicated, in ChatGPT (18:44:29 UTC). The production logs show both calls on this version.
- **Not tried on production:** `invite_member`. The confirmation was only tried on staging.

## Review of `d8c5eed` to `51b9344` against `REVIEW.md`

| Section | Result |
| --- | --- |
| 1. Only approved changes | Yes. I approved both server changes (0.12.0 and 0.12.1) |
| 2. Isolation, permissions, secrets | Pass. The company still comes only from the verified token, and the confirmation is bound to the company, user, email and role. Review 1's blocking finding is fixed. No secret found in the changes |
| 3. Architecture | Pass. No rule changed |
| 4. Schemas, descriptions, annotations | `invite_member` is now marked destructive, and `CHANGELOG.md` says to refresh the connector. **Important, accepted by me:** ChatGPT's wrong wording in question 5 |
| 5. This file matches the commit | Pass, with my one-time exception for the eval cases that weren't run |
| 6. Undo | Pass. No migration. Going back to `a32cdf92` works, but brings back inviting without a confirmation |

## What this does not prove

- **Production's business answers and confirmations.** After the release, only the smoke test and `whoami` ran there.
- **That a client describes a right answer correctly.** Question 5 as B shows it may not.
- **That the model really asked me.** In ChatGPT the server can't see that. The screenshot shows it did this time.
- **Isolation of sales figures through these questions.** A and B hold the same demo sales. The cross-tenant suite is the proof.
- **Tool choice across all 30 prompts.** That pass was done on step 17's server. On 0.12.1, only `invite_member` was tried by hand among the changed tools.
- **A fully independent oracle.** Claude built the calculator sheet; I entered the dates and read the results.
- **Dates in Karachi, large data or many users at once.**
