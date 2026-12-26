# Changelog: Stockroom step 18

Newest first. Each production release lists its Worker version ID. How releases work: `RELEASE.md`.

## 0.12.1: production live (26 December 2026)

- **Production version:** `2f32640c-4dc6-4f3c-9fa3-05a101b87bab`, deployed by CI run 12 from commit `95ab61a` after approval. The server code is the same as `51b9344`, the commit tested on staging.
- **It includes everything in 0.12.0 below,** which never went to production on its own.
- **After the release:** the smoke test and `whoami` in both clients passed. `invite_member` was not tried on production.
- **Clearer wording for clients without a confirmation form (ChatGPT).** The confirmation now says that the user of the chat must agree, not the person named in the request. In 0.12.0, ChatGPT waited for the invited person's agreement. This covers all seven tools that ask for a confirmation.
- **Wording only:** the token, what it's tied to, its expiry and the form in Claude are unchanged.
- **Refresh the connector** in ChatGPT after this release, and after any release that changes a tool's inputs.

## 0.12.0: staging only (26 December 2026)

- **`invite_member` now asks the person to confirm** before it creates, renews or changes an invitation. The question names the email and the role, and says when it gives admin access or raises a pending invitation.
  - **In claude.ai and Claude Desktop** it's a form. **In ChatGPT** it takes two calls: the first changes nothing and returns a `confirmation_token`.
  - **For anything that calls it directly:** one call no longer invites. The tool has two new optional inputs, `confirmation_token` and `confirm_text`, as the other confirmed tools do, and it's now marked destructive.
  - **Reconnect or refresh the connector** to read the new description.
- **Migrations:** none. **Rollback:** nothing blocks going back to `a32cdf92`, but that brings back inviting without a confirmation.
- **Versions now agree:** `package.json` said 0.1.0 while the server said 0.11.0. Both say 0.12.0.
- **Verification tooling** (no server change): `npm run verify:oracle` and its test.
- **Release tooling** (no server change): the release checklist (`RELEASE.md`), this changelog, and a rollback helper (`scripts/rollback.ts`, `npm run rollback:staging` / `rollback:production`, `versions:staging` / `versions:production`).
- A practice rollback on staging (see `NOTES.md`).

## 0.11.0: production live (24 December 2026)

- **Production version:** `a32cdf92-ef9b-4f16-9d3a-849271242a6e`, deployed by CI from commit `d8c5eed` after approval.
- **Server code:** the same as 0.11.0 below. This release added notes and screenshots only.
- **Earlier production versions** (same server code): `7d22a3b7` (CI, `4e42c7a`) and `fdff5baa` (the first deploy, local, with the two secrets).
- **Since then:** I rejected runs 4, 5 and 6 on purpose, because their commits had no server changes. Production stays on `a32cdf92`.

## 0.11.0: first production deploy (23 December 2026)

- **Commit:** `4e42c7a`.
- **What's new for users,** compared with step 17:
  - separate staging and production servers, each with its own sign-in, data and secrets;
  - scopes enforced;
  - all 30 tools from step 17, unchanged.
- **CI/CD:** tests, a staging deploy, the eval gate (skipped without an API key), then production after approval.
- **Migrations:** none new since step 17. Production's D1 and both Neon branches were migrated before the first deploy.
- **Rollback limits:** none. The Durable Object classes are the same as step 17, and there were no secret changes after the first deploy.
