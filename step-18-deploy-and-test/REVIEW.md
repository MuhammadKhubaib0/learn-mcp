# Review rules: every step 18 release

> **Written on 25 December 2026, after production version `a32cdf92` was released** (22 December 2026, 22:39 UTC, from commit `d8c5eed`). No release so far was gated by this file. The first review that uses it is a **review after release, not a gate**. It becomes a gate from the next production release on.

- **Rules:** approved
- **Approved by me on:** 25 December 2026

I review every release against these rules before I click **Approve** on the `deploy-production` job. Claude can gather the evidence and list findings. I decide each one, and only I approve production.

## How findings are marked

| Mark | Meaning | What happens |
| --- | --- | --- |
| **Blocking** | It could expose a company's data or a secret, break a tool, lose data, or make a rollback impossible. A required check that failed or wasn't run is also blocking. | No production deploy until it's fixed and the affected checks are rerun |
| **Important** | A real fault that a user or the next developer would meet, with no risk to data | Fixed before the release, or accepted by me in writing with a reason in `NOTES.md` |
| **Minor** | Wording, style or tidiness | Noted, and fixed when convenient |

When it isn't clear which mark fits, use the higher one.

## 1. It does what the approved plan says, and nothing else

- Every change since the last production commit traces back to `plan.md`, or to a later change I approved.
- **How:** `git diff --stat <last production commit> <this commit> -- step-18-deploy-and-test`, read file by file.
- **Blocking:** a server change nobody approved.
- **Important:** an approved item left out without a note saying so.
- If the work has to leave the plan, I approve the revised plan first.

## 2. Tenant isolation, permissions and secrets

- **Isolation:** the cross-tenant suite passes in CI and against staging (`npm run test:staging`), with nothing skipped.
- **Identity:** the company and user come only from the verified token. No tool input names one.
- **Background work:** it re-checks the person's membership and role before each consequential action.
- **Permissions:** every tool needs the right scope and role, and enforce mode is on. Tools that delete, or that change access, ask for confirmation.
- **Secrets:** none in the code, the commit, logs, screenshots or tool results. No Worker and no CI job holds a database owner string.
- **Blocking:** any failure in this section.

## 3. The rules in `ARCHITECTURE.md`

- `npm run check:architecture` passes, and so do the tests that rules 6 and 10 rely on (`tool-contract.test.ts`, tests 7 and 8).
- I read the changed files for what the script can't see, using each rule's "Its limit".
- A changed rule is in a different commit from the code it governs.
- **Blocking:** a boundary crossed, or a rule loosened to let a change through.
- **Important:** a rule and its code changed in the same commit.

## 4. Tool schemas, descriptions and annotations

- **Schemas:** every input is strict, with limits and clear error messages. Outputs match what the tool returns.
- **Descriptions:** they say what the tool does, when to use it and when not to. They match the server instructions.
- **Annotations:** `readOnlyHint` and `destructiveHint` are true to what the tool does.
- **Older clients:** a removed or renamed tool or field is called out in `CHANGELOG.md`.
- **Blocking:** a tool that writes but is marked read-only, or a change that breaks connected clients without warning.
- **Important:** a description that leads the model to the wrong tool.

## 5. `VERIFICATION.md` matches the commit being released

- It names this commit, and the staging version it was tested on.
- The oracle comparison and the browser check were rerun on staging for this commit. If the commit differs from the tested one, the diff shows no server file changed.
- Every mismatch has a decision from me: the oracle was wrong, or the server was.
- It says what it does **not** prove.
- **Blocking:** it's missing, covers different server code, or has an undecided mismatch.

## 6. It can be undone

- Migrations only add. Production's current version ID is written down as the rollback target (`RELEASE.md`, sections 3 and 6).
- **Blocking:** a migration the running version can't work with, or no known version to go back to.

## After a fix

Rerun the checks the fix affects, update `VERIFICATION.md`, and review the changed part again.

## Reviews

| Date | Commit and version | Kind | Blocking | Important | Minor | My decision |
| --- | --- | --- | --- | --- | --- | --- |
| 25 December 2026 | `d8c5eed`, `a32cdf92` | review after release, not a gate | 1 | 3 | 4 | **Blocking:** fix before the next release (25 December). **Important:** reasons approved in `NOTES.md` (26 December) |
| 26 December 2026 | `51b9344`, staging `3dc1a370` | gate, before the release | 0 open | 1 | 0 | **Important:** accepted for this release. **Eval cases:** one-time exception, not run |

## Review 1: `d8c5eed`, 25 December 2026 (after the release, not a gate)

**Who did it:** Claude gathered the evidence and proposed the marks. I decide each one.

**What was read:** every server difference between step 17 and `d8c5eed` (production's first releases have no earlier step 18 version to compare with), plus the tenant, database, router, scope, confirmation and import-consumer code, the write tools for company administration, the config and the CI workflow. The other tools, the widgets and the sign-in pages are unchanged from step 17, apart from names, and weren't read again line by line.

### Blocking

1. **`invite_member` changes access without a confirmation** (section 2; `src/server.ts`, the `invite_member` handler).
   - **What happens:** it creates or renews an invitation, as member **or admin**, on the first call. It never calls `confirm()`, unlike `remove_member`. A renewal can also raise a pending invitation from member to admin.
   - **Why it's blocking:** the rule says tools that change access ask for confirmation, and any failure in that section blocks. A steered or mistaken model could invite the wrong person, and there's no tool to cancel an invitation.
   - **What limits it today:** only an admin with the admin scope can call it. The link isn't emailed. Accepting needs a verified email, and this server has no way to verify one, so I found no way for an invited person to join at the moment.
   - **Where it came from:** steps 16 and 17. `SECURITY.md` listed which tools need no confirmation, and `invite_member` wasn't mentioned. The live step 17 server has the same gap. That folder stays as submitted.
   - **My decision, 25 December 2026: fix before the next release.** Production keeps the gap until then.

### Important

2. **No 30-prompt manual pass on step 18 before the release** (section 1). The approved plan promised one. The gap was only written down on 25 December, in `plan.md`. Until then, the CI eval gate's message said the release used that pass. The tools and descriptions are the same as step 17's, which did have one.
3. **Orders made between midnight and 05:00 in Karachi get the previous day's date** (UTC days, proposal 8). It's in `NOTES.md` as a known issue, but without a reason for accepting it.
4. **`start_sales_report` and `generate_sales_report` overlap** (section 4). In `TEST-PLAN.md`, ChatGPT chose the second when the first was expected. The outcome was right.

### Minor

5. `package.json` says version 0.1.0, while the server says 0.11.0.
6. Some comments in `src` still mention Wrangler and `wrangler.jsonc` (`auth.ts`, `db.ts`, `embed.ts`, `router.ts`, `user-state.ts`).
7. The tests run with compatibility date 2026-11-24, and the deployed Worker with 2026-12-20, because the test runtime doesn't support the later date yet.
8. No client has been seen getting a 403 `insufficient_scope` on production. `test/scopes.test.ts` covers the rule.

### Checked, with nothing found

- **Changes since step 17:** server names, and queue names for each environment (`src/queue-names.ts`). Nothing unapproved.
- **Isolation and identity:** the company and user come only from the verified token, and membership is read again on every request. The import consumer, report Workflow, tasks and event delivery re-check the person.
- **Scopes:** all 30 tools are mapped, an unmapped one is refused, and enforce mode is on.
- **Secrets:** a search of `d8c5eed` for database passwords and API keys found none. CI holds no owner string.
- **Architecture:** the check passes, and no rule changed in this release.
- **Annotations:** no tool that writes is marked read-only.
- **Undo:** no new migration, and the previous version, `7d22a3b7`, is written down.
- **`VERIFICATION.md`:** it didn't exist at the release. It does now, and covers the same server code.

## Review 2: `51b9344` (version 0.12.1), 26 December 2026, before the release

**Who did it:** Claude read every server change since `d8c5eed` (`company-admin.ts`, `confirm.ts`, `server.ts`) and gathered the evidence in `VERIFICATION.md`. I made the decisions.

- **Blocking: nothing open.** Review 1's blocking finding is fixed: `invite_member` now asks for confirmation before it writes.
- **Important: ChatGPT described B's own discount as the other company's** (section 4). **My decision:** accepted for this release. The server returned only B's own rule, and the client described it wrongly.
- **A required check that wasn't run:** eval cases 16, 17, 24, 25, 27, 28 and 29, for the seven tools whose confirmation text changed. That would normally block. **My decision:** a one-time exception. They are **not run**, not passed. Only the text changed, CI's full suite is green, and `invite_member` was completed in ChatGPT.
- **Rollback target:** `a32cdf92`. No migration.
