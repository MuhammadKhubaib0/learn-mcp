# Changelog: Stockroom step 18

Newest first. Each production release lists its Worker version ID. How releases work: `RELEASE.md`.

## Unreleased

- The release checklist (`RELEASE.md`), this changelog, and a rollback helper (`scripts/rollback.ts`, `npm run rollback:staging` / `rollback:production`, `versions:staging` / `versions:production`). Tooling only: no server change.
- A practice rollback on staging (see `NOTES.md`).

## 0.11.0: production live (24 December 2026)

- **Production version:** `a32cdf92-ef9b-4f16-9d3a-849271242a6e`, deployed by CI from commit `d8c5eed` after approval.
- **Server code:** the same as 0.11.0 below. This release added notes and screenshots only.
- **Earlier production versions** (same server code): `7d22a3b7` (CI, `4e42c7a`) and `fdff5baa` (the first deploy, local, with the two secrets).
- **Since then:** runs 2 and 5 were rejected on purpose, because their commits had no server changes. Production stays on `a32cdf92`.

## 0.11.0: first production deploy (23 December 2026)

- **Commit:** `4e42c7a`.
- **What's new for users,** compared with step 17:
  - separate staging and production servers, each with its own sign-in, data and secrets;
  - scopes enforced;
  - all 30 tools from step 17, unchanged.
- **CI/CD:** tests, a staging deploy, the eval gate (skipped without an API key), then production after approval.
- **Migrations:** none new since step 17. Production's D1 and both Neon branches were migrated before the first deploy.
- **Rollback limits:** none. The Durable Object classes are the same as step 17, and there were no secret changes after the first deploy.
