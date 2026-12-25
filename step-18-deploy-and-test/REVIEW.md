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
| ⬜ not done yet | `d8c5eed`, `a32cdf92` | review after release, not a gate | | | | |
